import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import {
  arrProblems,
  checkStackHealth,
  clearStackHealth,
  fixStackHealth,
  withoutSecrets,
} from '@server/lib/stack/health';
import type {
  StackHealthMessage,
  StackRootFolder,
} from '@server/lib/stack/inspect';
import { clearUnsentRequests } from '@server/lib/unsentRequests';
import logger from '@server/logger';
import type { FakeArrOptions } from '@server/test/fakeStack';
import {
  emptyArr,
  emptyNzbget,
  startFakeArr,
  startFakeNzbget,
} from '@server/test/fakeStack';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

const portOf = (url: string): number => Number(new URL(url).port);
const savedRadarr = (url: string, apiKey: string): RadarrSettings => ({
  id: 0,
  name: 'Movies',
  hostname: '127.0.0.1',
  port: portOf(url),
  apiKey,
  useSsl: false,
  activeProfileId: 1,
  activeProfileName: 'HD-1080p',
  activeDirectory: '/movies',
  tags: [],
  is4k: false,
  isDefault: true,
  syncEnabled: false,
  preventSearch: false,
  tagRequests: false,
  overrideRule: [],
  minimumAvailability: 'released',
});
const closers: (() => Promise<void>)[] = [];
const started = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>
): Promise<T> => {
  const app = await starting;
  closers.push(() => app.close());
  return app;
};
const folder = {
  id: 1,
  path: '/movies',
  accessible: true,
  freeSpace: 4 * 1000 ** 4,
};
const save = async (options: Partial<FakeArrOptions> = {}) => {
  const app = await started(
    startFakeArr({
      ...emptyArr('radarr', 'right-key'),
      rootFolders: [folder],
      ...options,
    })
  );
  getSettings().radarr = [savedRadarr(app.url, 'right-key')];
  return app;
};
const check = (now = Date.now()) =>
  checkStackHealth({ timeout: 500, now: () => now });
const first = async (now?: number) => (await check(now)).apps[0];

async function listen(server: ReturnType<typeof createServer>, port = 0) {
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve)
  );
  closers.push(
    () => new Promise<void>((resolve) => server.close(() => resolve()))
  );
  return (server.address() as AddressInfo).port;
}

describe('stack health', () => {
  beforeEach(async () => {
    clearStackHealth();
    await clearUnsentRequests();
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
  });
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('reports the version of a healthy Radarr and no problems', async () => {
    const app = await save();
    const result = await first();
    assert.equal(result.state, 'ok');
    assert.equal(result.version, app.options.version);
    assert.deepEqual(result.problems, []);
  });

  it('reports a refused key without giving either key away', async () => {
    await save();
    getSettings().radarr[0].apiKey = 'wrong-key';
    const result = await check();
    assert.equal(result.apps[0].state, 'down');
    assert.equal(result.apps[0].problems[0].kind, 'unauthorized');
    assert.doesNotMatch(JSON.stringify(result), /right-key|wrong-key/);
  });

  it('counts from the first failed check until Radarr answers again', async () => {
    const backend = await save();
    const app = await startFakeArr(emptyArr('radarr', 'right-key'));
    const port = portOf(app.url);
    getSettings().radarr[0].port = port;
    await app.close();
    const now = Date.UTC(2026, 0, 1);
    for (const minutes of [0, 25]) {
      const result = await first(now + minutes * 60000);
      assert.equal(result.state, 'down');
      assert.equal(result.problems[0].kind, 'unreachable');
      assert.equal(result.downSince, new Date(now).toISOString());
    }
    // The stand-in picks its own port. Forward the old address to it.
    await listen(
      createServer((req, res) => {
        req.pipe(
          request(backend.url + req.url, { headers: req.headers }, (reply) => {
            res.writeHead(reply.statusCode ?? 500, reply.headers);
            reply.pipe(res);
          })
        );
      }),
      port
    );
    const back = await first(now + 26 * 60000);
    assert.equal(back.state, 'ok');
    assert.equal(back.downSince, undefined);
  });

  it('recognizes a web page and a Sonarr at the address saved for Radarr', async () => {
    const port = await listen(
      createServer((_, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>Welcome</html>');
      })
    );
    getSettings().radarr = [savedRadarr('http://127.0.0.1:' + port, 'key')];
    assert.equal((await first()).problems[0].kind, 'wrong_address');
    await save(emptyArr('sonarr', 'right-key'));
    const problem = (await first()).problems[0];
    assert.equal(problem.kind, 'wrong_address');
    assert.equal(problem.app, 'Sonarr');
  });

  it('tells a gateway failure from an error in the app', async () => {
    let status = 502;
    const port = await listen(
      createServer((_, res) => {
        res.writeHead(status);
        res.end();
      })
    );
    getSettings().radarr = [savedRadarr('http://127.0.0.1:' + port, 'key')];
    assert.equal((await first()).problems[0].kind, 'unreachable');
    status = 500;
    const problem = (await first()).problems[0];
    assert.equal(problem.kind, 'app_error');
    assert.equal(problem.status, 500);
  });

  it('checks saved folders, accessibility and known free space', () => {
    const problems = (
      rootFolders: StackRootFolder[],
      health: StackHealthMessage[] = []
    ) =>
      arrProblems(
        { rootFolders, health, downloadClients: [] },
        { kind: 'radarr', name: 'Movies' },
        ['/movies/']
      ).map((p) => p.kind);
    assert.deepEqual(problems([]), ['no_root_folder']);
    assert.deepEqual(problems([{ ...folder, path: '/other' }]), [
      'folder_not_in_app',
    ]);
    assert.deepEqual(problems([folder]), []);
    assert.deepEqual(
      problems(
        [{ ...folder, accessible: false }],
        [
          {
            source: 'RootFolderCheck',
            type: 'warning',
            message: 'Missing folder',
          },
        ]
      ),
      ['folder_unreachable']
    );
    for (const freeSpace of [1000 ** 3, 0])
      assert.deepEqual(problems([{ ...folder, freeSpace }]), ['disk_low']);
    assert.deepEqual(
      problems([{ ...folder, freeSpace: 0, freeSpaceUnknown: true }]),
      []
    );
  });

  it('takes secrets out of messages and leaves ordinary words alone', () => {
    assert.equal(
      withoutSecrets(
        'Could not read https://user:pass@host/api?apikey=private for ' +
          'abcdef01'.repeat(4)
      ),
      'Could not read https://host/api?apikey=[hidden] for [hidden]'
    );
  });

  it('lists a shared NZBGet once and remembers whether it ever answered', async () => {
    const live = await startFakeNzbget(emptyNzbget());
    const silent = await startFakeNzbget(emptyNzbget());
    await silent.close();
    const downloadClients = [live, silent].map(({ url }, id) => ({
      id: id + 1,
      name: 'Downloads',
      enable: true,
      implementation: 'Nzbget',
      protocol: 'usenet' as const,
      removeFailedDownloads: true,
      removeCompletedDownloads: true,
      fields: [
        { name: 'host', value: '127.0.0.1' },
        { name: 'port', value: portOf(url) },
      ],
    }));
    await save({ downloadClients });
    const other = await started(
      startFakeArr({ ...emptyArr('radarr', 'other'), downloadClients })
    );
    getSettings().radarr.push({
      ...savedRadarr(other.url, 'other'),
      id: 1,
      name: 'Films',
    });
    const linked = async () =>
      (await check()).apps.filter((app) => app.kind === 'nzbget');
    const apps = await linked().finally(() => live.close());
    assert.equal(apps.length, 2);
    const shared = apps.find((app) => app.url === live.url);
    assert.deepEqual(shared?.usedBy, ['Movies', 'Films']);
    assert.equal(shared?.state, 'ok');
    assert.equal(shared.version, '26.3');
    assert.equal(apps.find((app) => app.url === silent.url)?.state, 'unknown');
    assert.equal(
      (await linked()).find((app) => app.url === live.url)?.state,
      'down'
    );
  });

  it('turns failed download handling on for a known app only', async () => {
    const app = await save({
      downloadConfig: {
        enableCompletedDownloadHandling: true,
        autoRedownloadFailed: false,
        autoRedownloadFailedFromInteractiveSearch: false,
      },
    });
    assert.equal((await first()).problems[0].kind, 'failed_downloads_off');
    await fixStackHealth('radarr:0', 'failedDownloadHandling');
    assert.equal(app.options.downloadConfig?.autoRedownloadFailed, true);
    assert.deepEqual((await first()).problems, []);
    assert.equal(
      await fixStackHealth('radarr:99', 'failedDownloadHandling'),
      undefined
    );
  });

  it('logs neither key when a check fails', async (t) => {
    await save();
    getSettings().radarr[0].apiKey = 'wrong-key';
    const warn = t.mock.method(logger, 'warn', () => undefined);
    await check();
    assert.ok(warn.mock.callCount());
    assert.doesNotMatch(
      JSON.stringify(warn.mock.calls.map((call) => call.arguments)),
      /right-key|wrong-key/
    );
  });
});
