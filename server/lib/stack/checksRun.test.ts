import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { MediaServerType } from '@server/constants/server';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { runStackChecks } from '@server/lib/stack/checks';
import type { FakeArrOptions } from '@server/test/fakeStack';
import {
  startFakeArr,
  startFakeCleanuparr,
  startFakeNzbget,
  startFakeSabnzbd,
} from '@server/test/fakeStack';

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
const closedPort = async (): Promise<number> => {
  const app = await startFakeSabnzbd();
  await app.close();
  return portOf(app.url);
};
const client = {
  id: 1,
  name: 'Downloads',
  enable: true,
  protocol: 'usenet' as const,
  implementation: 'Nzbget',
  removeFailedDownloads: true,
  removeCompletedDownloads: true,
  fields: [
    { name: 'host', value: '127.0.0.1' },
    { name: 'port', value: 6789 },
    { name: 'useSsl', value: false },
    { name: 'username', value: 'nzbuser' },
    { name: 'password', value: 'nzb-secret-password' },
  ],
};
const save = async (options: Partial<FakeArrOptions> = {}) => {
  const app = await started(
    startFakeArr({
      app: 'Radarr',
      apiVersion: 'v3',
      apiKey: 'radarr-key',
      ...options,
    })
  );
  getSettings().radarr = [savedRadarr(app.url, 'radarr-key')];
  return app;
};
const clean = async (url: string, unsupportedTypes: string[] = []) =>
  started(
    startFakeCleanuparr({
      apiKey: 'clean-key',
      arrs: { radarr: [{ id: '1', name: 'Movies', enabled: true, url }] },
      queueCleaner: { enabled: true },
      downloadClients: [
        { id: '1', name: 'Client', enabled: true, typeName: 'Sabnzbd' },
      ],
      unsupportedTypes,
    })
  );

describe('runStackChecks', () => {
  beforeEach(() => {
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
    settings.main.mediaServerType = MediaServerType.NOT_CONFIGURED;
  });
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('reports saved Radarr and NZBGet without secrets', async () => {
    const radarr = await save({
      downloadConfig: {
        enableCompletedDownloadHandling: true,
        autoRedownloadFailed: true,
        autoRedownloadFailedFromInteractiveSearch: true,
      },
      downloadClients: [client],
    });
    const result = await runStackChecks();
    assert.deepStrictEqual(result.arrs, [
      { kind: 'radarr', name: 'Movies', url: radarr.url },
    ]);
    assert.equal(result.checks[0].kind, 'failedDownloadHandling');
    assert.equal(result.checks[0].state, 'on');
    for (const [index, kind] of [
      'nzbgetFakeDetector',
      'nzbgetFileNames',
    ].entries()) {
      const check = result.checks[index + 1];
      assert.equal(check.kind, kind);
      assert.equal(check.state, 'unknown');
      assert.equal(check.reason, 'login_needed');
      assert.deepStrictEqual(check.app, {
        kind: 'nzbget',
        name: 'Downloads',
        url: 'http://127.0.0.1:6789',
        username: 'nzbuser',
        knownBy: 'Movies',
      });
    }
    assert.ok(!JSON.stringify(result).includes('nzb-secret-password'));
    assert.ok(!JSON.stringify(result).includes('radarr-key'));
  });
  it('builds the NZBGet address from a URL base with or without slashes', async () => {
    await save({
      downloadClients: [
        {
          ...client,
          fields: [
            { name: 'host', value: '127.0.0.1' },
            { name: 'port', value: 6789 },
            { name: 'useSsl', value: true },
            { name: 'urlBase', value: 'nzbget/' },
            { name: 'username', value: 'nzbuser' },
          ],
        },
      ],
    });
    const result = await runStackChecks();
    assert.equal(result.checks[1].app?.url, 'https://127.0.0.1:6789/nzbget');
  });
  it('reports an unauthorized saved Radarr', async () => {
    const radarr = await save();
    getSettings().radarr = [savedRadarr(radarr.url, 'wrong')];
    const result = await runStackChecks();
    assert.deepStrictEqual(result.arrs, [
      { kind: 'radarr', name: 'Movies', url: radarr.url },
    ]);
    assert.equal(result.checks[0].state, 'unknown');
    assert.equal(result.checks[0].reason, 'unauthorized');
  });
  it('reports an unreachable saved Radarr', async () => {
    const url = `http://127.0.0.1:${await closedPort()}`;
    getSettings().radarr = [savedRadarr(url, 'key')];
    const result = await runStackChecks();
    assert.equal(result.checks[0].state, 'unknown');
    assert.equal(result.checks[0].reason, 'unreachable');
  });
  it('reports an unauthorized NZBGet login', async () => {
    const app = await started(
      startFakeNzbget({ username: 'user', password: 'secret' })
    );
    const result = await runStackChecks({
      nzbgets: [
        {
          url: app.url,
          login: { username: 'user', password: 'wrong' },
        },
      ],
    });
    for (const check of result.checks.slice(0, 2)) {
      assert.ok(['nzbgetFakeDetector', 'nzbgetFileNames'].includes(check.kind));
      assert.equal(check.state, 'unknown');
      assert.equal(check.reason, 'unauthorized');
    }
  });
  it('checks file names on an old NZBGet', async () => {
    const app = await started(
      startFakeNzbget({ username: 'user', password: 'secret', version: '21.1' })
    );
    const result = await runStackChecks({
      nzbgets: [
        {
          url: app.url,
          login: { username: 'user', password: 'secret' },
        },
      ],
    });
    assert.equal(result.checks[0].kind, 'nzbgetFakeDetector');
    assert.equal(result.checks[0].state, 'unknown');
    assert.equal(result.checks[0].reason, 'nzbget_too_old');
    assert.equal(result.checks[1].kind, 'nzbgetFileNames');
    assert.equal(result.checks[1].items.length, 3);
  });
  it('reports an extension that cannot run', async () => {
    const app = await started(
      startFakeNzbget({
        username: 'user',
        password: 'secret',
        config: [{ Name: 'Extensions', Value: 'FakeDetector' }],
        extensions: [{ Name: 'FakeDetector', Entry: 'main.py' }],
        runnableEntries: [],
      })
    );
    const result = await runStackChecks({
      nzbgets: [
        {
          url: app.url,
          login: { username: 'user', password: 'secret' },
        },
      ],
    });
    assert.equal(result.checks[0].kind, 'nzbgetFakeDetector');
    assert.equal(result.checks[0].state, 'off');
    assert.equal(result.checks[0].reason, 'not_runnable');
  });
  it('reports Cleanuparr watching Radarr', async () => {
    const radarr = await save();
    const app = await clean(radarr.url);
    const result = await runStackChecks({
      cleanuparr: { url: app.url, apiKey: 'clean-key' },
    });
    const check = result.checks.find((entry) => entry.kind === 'cleanuparr');
    assert.equal(check?.state, 'on');
  });
  it('asks for a Cleanuparr key', async () => {
    const radarr = await save();
    const app = await clean(radarr.url);
    const result = await runStackChecks({ cleanuparr: { url: app.url } });
    const check = result.checks.find((entry) => entry.kind === 'cleanuparr');
    assert.equal(check?.state, 'unknown');
    assert.equal(check?.reason, 'key_needed');
  });
  it('reports an unreachable Cleanuparr', async () => {
    const result = await runStackChecks({
      cleanuparr: { url: `http://127.0.0.1:${await closedPort()}` },
    });
    const check = result.checks.find((entry) => entry.kind === 'cleanuparr');
    assert.equal(check?.state, 'unknown');
    assert.equal(check?.reason, 'unreachable');
  });
  it('accepts Cleanuparr without Chaptarr support', async () => {
    const radarr = await save();
    const app = await clean(radarr.url, ['chaptarr']);
    const result = await runStackChecks({
      cleanuparr: { url: app.url, apiKey: 'clean-key' },
    });
    assert.equal(
      result.checks.find((entry) => entry.kind === 'cleanuparr')?.state,
      'on'
    );
  });
  it('notes that Cleanuparr does not watch NZBGet', async () => {
    const radarr = await save({ downloadClients: [client] });
    const app = await clean(radarr.url);
    const result = await runStackChecks({
      cleanuparr: { url: app.url, apiKey: 'clean-key' },
    });
    assert.ok(
      result.checks
        .find((entry) => entry.kind === 'cleanuparr')
        ?.notes.includes('nzbget_not_watched')
    );
  });
  it('reports Prowlarr full sync', async () => {
    const radarr = await save();
    const app = await started(
      startFakeArr({
        app: 'Prowlarr',
        apiVersion: 'v1',
        apiKey: 'prowlarr-key',
        applications: [
          {
            id: 1,
            name: 'Radarr',
            implementation: 'Radarr',
            syncLevel: 'fullSync',
            fields: [
              { name: 'baseUrl', value: radarr.url },
              { name: 'prowlarrUrl', value: 'http://127.0.0.1:9696' },
              { name: 'apiKey', value: 'radarr-key' },
            ],
          },
        ],
        indexers: [{ id: 1, name: 'Indexer', enable: true }],
      })
    );
    const result = await runStackChecks({
      prowlarr: { url: app.url, apiKey: 'prowlarr-key' },
    });
    assert.equal(
      result.checks.find((entry) => entry.kind === 'prowlarrSync')?.state,
      'on'
    );
  });
  it('reports an unauthorized Prowlarr', async () => {
    const app = await started(
      startFakeArr({
        app: 'Prowlarr',
        apiVersion: 'v1',
        apiKey: 'prowlarr-key',
      })
    );
    const result = await runStackChecks({
      prowlarr: { url: app.url, apiKey: 'wrong' },
    });
    const check = result.checks.find((entry) => entry.kind === 'prowlarrSync');
    assert.equal(check?.state, 'unknown');
    assert.equal(check?.reason, 'unauthorized');
  });
  it('returns checks in order', async () => {
    await save({ downloadClients: [client] });
    const result = await runStackChecks();
    assert.deepStrictEqual(
      result.checks.map((check) => check.kind),
      [
        'failedDownloadHandling',
        'nzbgetFakeDetector',
        'nzbgetFileNames',
        'cleanuparr',
        'prowlarrSync',
        'nobookendsDirectory',
      ]
    );
  });
});
