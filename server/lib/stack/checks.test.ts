import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { MediaServerType } from '@server/constants/server';
import { getSettings } from '@server/lib/settings';
import {
  checkCleanuparr,
  checkFailedDownloadHandling,
  checkNobookendsDirectory,
  checkNzbgetFakeDetector,
  checkNzbgetFileNames,
  checkProwlarrSync,
  runStackChecks,
} from '@server/lib/stack/checks';
import { startFakeNzbget } from '@server/test/fakeStack';

const app = { kind: 'nzbget' as const, name: 'NZBGet' };
const extension = { Name: 'FakeDetector', Entry: 'main.py', Version: '1.0' };
const options = (values: Record<string, string>) =>
  Object.entries(values).map(([Name, Value]) => ({ Name, Value }));
const closers: (() => Promise<void>)[] = [];
const started = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>
): Promise<T> => {
  const instance = await starting;
  closers.push(() => instance.close());
  return instance;
};

const arr = (
  kind: 'radarr' | 'sonarr' | 'talearr',
  url = `http://${kind}:7878`
) => ({ kind, name: kind, url });
const client = (enabled = true, removeFailedDownloads = true) => ({
  id: 1,
  name: 'Client',
  enabled,
  protocol: 'usenet',
  implementation: 'test',
  removeFailedDownloads,
  removeCompletedDownloads: true,
});
const config = (
  autoRedownloadFailed = true,
  completedDownloadHandling = true
) => ({ autoRedownloadFailed, completedDownloadHandling });
const failed = (
  downloadConfig: ReturnType<typeof config> & {
    autoRedownloadFailedFromInteractiveSearch?: boolean;
  } = config(),
  downloadClients = [client()]
) =>
  checkFailedDownloadHandling(arr('radarr'), {
    downloadConfig,
    downloadClients,
  });
const instance = (url: string, enabled = true) => ({
  id: url,
  name: url,
  url,
  enabled,
});
const facts = (arrs: Parameters<typeof checkCleanuparr>[1]['arrs'] = {}) => ({
  arrs,
  queueCleaner: { enabled: true },
  downloadClients: [
    { id: '1', name: 'Client', typeName: 'test', enabled: true },
  ],
});
const cleanApp = { kind: 'cleanuparr' as const, name: 'Cleanuparr' };
const prowApp = { kind: 'prowlarr' as const, name: 'Prowlarr' };
const application = (
  implementation = 'Radarr',
  baseUrl = 'http://radarr:7878',
  syncLevel = 'fullSync'
) => ({ id: 1, name: implementation, implementation, baseUrl, syncLevel });
const prow = (applications = [application()], total = 1) => ({
  applications,
  indexers: { total, enabled: total },
});

describe('stack checks', () => {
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

  it('reports failed handling on', () => {
    assert.equal(failed().state, 'on');
  });
  it('reports automatic redownload off', () => {
    assert.equal(failed(config(false)).state, 'partial');
  });
  it('reports failed handling off', () => {
    assert.equal(failed(config(false), [client(true, false)]).state, 'off');
  });
  it('ignores disabled download clients', () => {
    const result = failed(config(), [
      client(),
      { ...client(false, false), id: 2 },
    ]);
    assert.equal(result.state, 'on');
    assert.equal(
      result.items.some((item) => item.key === 'removeFailedDownloads:2'),
      false
    );
  });
  it('uses download handling item keys and labels', () => {
    const result = failed();
    assert.deepEqual(
      result.items.map((item) => item.key),
      ['autoRedownloadFailed', 'removeFailedDownloads:1']
    );
    assert.equal(result.items[1].label, 'Client');
  });
  it('includes interactive search only when present', () => {
    assert.equal(
      failed().items.some(
        (item) => item.key === 'autoRedownloadFailedFromInteractiveSearch'
      ),
      false
    );
    assert.equal(
      failed({
        ...config(),
        autoRedownloadFailedFromInteractiveSearch: true,
      }).items.some(
        (item) => item.key === 'autoRedownloadFailedFromInteractiveSearch'
      ),
      true
    );
  });
  it('notes completed handling without changing state', () => {
    const result = failed(config(true, false));
    assert.equal(result.state, 'on');
    assert.ok(result.notes.includes('completed_download_handling_off'));
  });
  it('notes no enabled download client', () => {
    assert.ok(
      failed(config(), [client(false)]).notes.includes('no_download_client')
    );
  });
  it('reports unreadable download config', () => {
    const result = checkFailedDownloadHandling(arr('radarr'), {
      downloadConfig: undefined,
      downloadClients: [],
    });
    assert.equal(result.state, 'unknown');
    assert.equal(result.reason, 'not_readable');
    assert.deepEqual(result.items, []);
  });
  it('reports watched arrs and enabled cleaner', () => {
    const result = checkCleanuparr(
      cleanApp,
      facts({
        radarr: [instance(arr('radarr').url)],
        sonarr: [instance(arr('sonarr').url)],
      }),
      [arr('radarr'), arr('sonarr')]
    );
    assert.equal(result.state, 'on');
    assert.deepEqual(result.notes, []);
  });
  it('matches normalized service addresses', () => {
    const result = checkCleanuparr(
      cleanApp,
      facts({ radarr: [instance('http://Radarr:7878/')] }),
      [arr('radarr'), arr('radarr', 'http://other:7878')]
    );
    assert.equal(result.items[0].value, 'watched');
  });
  it('matches single arrs at different addresses', () => {
    const result = checkCleanuparr(
      cleanApp,
      facts({ radarr: [instance('http://other:7878')] }),
      [arr('radarr')]
    );
    assert.equal(result.items[0].value, 'watched');
  });
  it('reports one of two arrs missing', () => {
    const result = checkCleanuparr(
      cleanApp,
      facts({ radarr: [instance(arr('radarr').url)] }),
      [arr('radarr'), arr('radarr', 'http://other:7878')]
    );
    assert.deepEqual(
      result.items.slice(0, 2).map((item) => item.value),
      ['watched', 'missing']
    );
    assert.equal(result.state, 'partial');
  });
  it('reports disabled arr instances', () => {
    const result = checkCleanuparr(
      cleanApp,
      facts({ radarr: [instance(arr('radarr').url, false)] }),
      [arr('radarr')]
    );
    assert.equal(result.items[0].value, 'disabled');
    assert.equal(result.items[0].ok, false);
  });
  it('matches Talearr as Readarr or Chaptarr', () => {
    for (const type of ['readarr', 'chaptarr'] as const) {
      const result = checkCleanuparr(
        cleanApp,
        facts({ [type]: [instance(arr('talearr').url)] }),
        [arr('talearr')]
      );
      assert.equal(result.items[0].value, 'watched');
    }
  });
  it('reports a disabled queue cleaner', () => {
    const result = checkCleanuparr(
      cleanApp,
      {
        ...facts({ radarr: [instance(arr('radarr').url)] }),
        queueCleaner: { enabled: false },
      },
      [arr('radarr')]
    );
    assert.equal(result.state, 'partial');
    assert.equal(
      result.items.find((item) => item.key === 'queueCleaner')?.ok,
      false
    );
  });
  it('notes NZBGet only when present', () => {
    assert.ok(
      checkCleanuparr(cleanApp, facts(), [], true).notes.includes(
        'nzbget_not_watched'
      )
    );
    assert.equal(
      checkCleanuparr(cleanApp, facts(), [], false).notes.includes(
        'nzbget_not_watched'
      ),
      false
    );
  });
  it('notes no Cleanuparr download client', () => {
    assert.ok(
      checkCleanuparr(
        cleanApp,
        { ...facts(), downloadClients: [] },
        []
      ).notes.includes('no_download_client')
    );
  });
  it('reports full Prowlarr sync', () => {
    const result = checkProwlarrSync(prowApp, prow(), [arr('radarr')]);
    assert.equal(result.items[0].ok, true);
    assert.equal(result.items[0].value, 'fullSync');
    assert.equal(result.state, 'on');
  });
  it('reports limited Prowlarr sync levels', () => {
    for (const level of ['addOnly', 'disabled']) {
      const item = checkProwlarrSync(
        prowApp,
        prow([application('Radarr', arr('radarr').url, level)]),
        [arr('radarr')]
      ).items[0];
      assert.equal(item.ok, false);
      assert.equal(item.value, level);
    }
  });
  it('reports an unlinked arr', () => {
    const result = checkProwlarrSync(prowApp, prow([]), [arr('radarr')]);
    assert.equal(result.items[0].value, 'not_linked');
    assert.equal(result.state, 'off');
  });
  it('matches Talearr to Readarr in Prowlarr', () => {
    const result = checkProwlarrSync(
      prowApp,
      prow([application('Readarr', arr('talearr').url)]),
      [arr('talearr')]
    );
    assert.equal(result.items[0].ok, true);
  });
  it('reports one of two Sonarrs linked', () => {
    const result = checkProwlarrSync(
      prowApp,
      prow([application('Sonarr', arr('sonarr').url)]),
      [arr('sonarr'), arr('sonarr', 'http://other:7878')]
    );
    assert.equal(result.state, 'partial');
  });
  it('notes when Prowlarr has no indexers', () => {
    assert.deepEqual(
      checkProwlarrSync(prowApp, prow([], 0), [arr('radarr')]).notes,
      ['no_indexers']
    );
    assert.deepEqual(
      checkProwlarrSync(prowApp, prow([], 1), [arr('radarr')]).notes,
      []
    );
  });
  it('reports an old NZBGet version', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '21.1',
      config: [],
    });
    assert.equal(result.state, 'unknown');
    assert.equal(result.reason, 'nzbget_too_old');
  });
  it('reports a missing extension', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [],
      config: [],
    });
    assert.equal(result.state, 'off');
    assert.equal(result.reason, 'not_installed');
  });
  it('reports an installed but disabled extension', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [extension],
      config: [],
    });
    assert.equal(result.state, 'off');
    assert.equal(result.reason, 'not_enabled');
    assert.equal(result.items[0].value, '1.0');
  });
  it('recognizes the extension regardless of case', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [extension],
      config: options({ Extensions: 'fakedetector' }),
    });
    assert.equal(result.state, 'on');
  });
  it('reports a category that overrides the global list', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [extension],
      config: options({
        Extensions: 'FakeDetector',
        'Category1.Name': 'Movies',
        'Category1.Extensions': 'Other',
      }),
    });
    assert.equal(result.state, 'partial');
    assert.deepEqual(
      result.items.find((item) => item.key === 'category:Category1'),
      {
        key: 'category:Category1',
        label: 'Movies',
        ok: false,
      }
    );
  });
  it('ignores an empty category list', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [extension],
      config: options({
        Extensions: 'FakeDetector',
        'Category1.Name': 'Movies',
        'Category1.Extensions': '',
      }),
    });
    assert.equal(
      result.items.some((item) => item.key === 'category:Category1'),
      false
    );
  });
  it('reports an extension that cannot run', () => {
    const result = checkNzbgetFakeDetector(app, {
      version: '26.3',
      extensions: [extension],
      runnable: false,
      config: options({ Extensions: 'FakeDetector' }),
    });
    assert.equal(result.state, 'off');
    assert.equal(result.reason, 'not_runnable');
  });
  for (const [direct, state] of [
    ['yes', 'on'],
    ['no', 'partial'],
  ] as const) {
    it(`reports rename options with DirectRename ${direct}`, () => {
      const result = checkNzbgetFileNames(
        app,
        options({ ParRename: 'yes', RarRename: 'yes', DirectRename: direct })
      );
      assert.equal(result.state, state);
      assert.equal(result.items[2].value, direct);
    });
  }
  it('reports all rename options off', () => {
    assert.equal(
      checkNzbgetFileNames(
        app,
        options({ ParRename: 'no', RarRename: 'no', DirectRename: 'no' })
      ).state,
      'off'
    );
  });
  it('reports no arrs for Prowlarr', () => {
    const result = checkProwlarrSync(
      { kind: 'prowlarr', name: 'Prowlarr' },
      { applications: [], indexers: { total: 0, enabled: 0 } },
      []
    );
    assert.equal(result.state, 'unknown');
    assert.equal(result.reason, 'no_arrs');
    assert.deepEqual(result.notes, ['no_indexers']);
  });
  it('only applies the directory check to Plex', () => {
    const status = {
      enabled: true,
      applicationUrlMissing: false,
      plexMissing: false,
      lastResult: null,
    };
    assert.equal(
      checkNobookendsDirectory(MediaServerType.NOT_CONFIGURED, status).reason,
      'plex_only'
    );
    assert.equal(
      checkNobookendsDirectory(MediaServerType.PLEX, status).state,
      'on'
    );
  });
  it('reports missing directory settings', () => {
    const result = checkNobookendsDirectory(MediaServerType.PLEX, {
      enabled: false,
      applicationUrlMissing: true,
      plexMissing: true,
      lastResult: null,
    });
    assert.equal(result.state, 'off');
    assert.deepEqual(result.notes, [
      'application_url_missing',
      'plex_token_missing',
    ]);
  });
  it('returns the default checks in order', async () => {
    const result = await runStackChecks();
    assert.deepEqual(result.arrs, []);
    assert.deepEqual(
      result.checks.map(({ kind, state, reason }) => [kind, state, reason]),
      [
        ['cleanuparr', 'unknown', 'address_needed'],
        ['prowlarrSync', 'unknown', 'address_needed'],
        ['nobookendsDirectory', 'not_applicable', 'plex_only'],
      ]
    );
  });
  it('checks NZBGet using its login', async () => {
    const server = await started(
      startFakeNzbget({
        username: 'user',
        password: 'secret',
        extensions: [extension],
        config: options({
          Extensions: 'FakeDetector',
          ParRename: 'yes',
          RarRename: 'yes',
          DirectRename: 'yes',
        }),
      })
    );
    const result = await runStackChecks({
      nzbgets: [
        {
          url: server.url,
          login: { username: 'user', password: 'secret' },
        },
      ],
    });
    assert.deepEqual(
      result.checks.slice(0, 2).map((check) => check.state),
      ['on', 'on']
    );
  });
});
