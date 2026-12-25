import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { chaptarrScanner } from '@server/lib/scanners/chaptarr';
import type { SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import type {
  StackApplyItem,
  StackApplyOptions,
  StackApplyStep,
} from '@server/lib/stack/apply';
import {
  StackRequestError,
  clearStackApplyRun,
  getStackApplyRun,
  startStackApply,
} from '@server/lib/stack/apply';
import type { StackAppDefinition, StackAppKind } from '@server/lib/stack/apps';
import {
  STACK_CHANGES_PATH,
  clearStackChanges,
  getStackChange,
  listStackChanges,
  reloadStackChanges,
} from '@server/lib/stack/changes';
import type { StackConnectChoices } from '@server/lib/stack/connect';
import {
  clearDiscoverySessions,
  discoverStack,
  getDiscoveredApp,
} from '@server/lib/stack/discovery';
import type { StackUndoOptions, UndoLogin } from '@server/lib/stack/undo';
import { undoStackChange } from '@server/lib/stack/undo';
import type {
  FakeArr,
  FakeArrOptions,
  FakeNzbget,
  FakeNzbgetOptions,
} from '@server/test/fakeStack';
import { startFakeArr, startFakeNzbget } from '@server/test/fakeStack';
import { settleBackgroundTasks } from '@server/utils/backgroundTasks';

/**
 * Doing what was ticked and undoing it again, against the stand-ins. Every
 * undo is held against the state the app was in before.
 */

const KEYS = {
  sonarr: 'a1'.repeat(16),
  radarr: 'b2'.repeat(16),
  lidarr: 'c3'.repeat(16),
  prowlarr: 'd4'.repeat(16),
  talearr: 'e5'.repeat(16),
};
const PASSWORD = 'nzb-pass-word-1';

const closers: (() => Promise<void>)[] = [];
/** Starts a stand-in that is closed after the test */
const started = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>
): Promise<T> => {
  const app = await starting;
  closers.push(() => app.close());
  return app;
};

const profiles = [
  { id: 1, name: 'Any' },
  { id: 4, name: 'HD-1080p' },
  { id: 5, name: 'Ultra-HD' },
];

const sonarr = (options: Partial<FakeArrOptions> = {}): Promise<FakeArr> =>
  started(
    startFakeArr({
      app: 'Sonarr',
      apiVersion: 'v3',
      apiKey: KEYS.sonarr,
      version: '4.0.17.2952',
      rootFolders: [{ id: 1, path: '/tv' }],
      qualityProfiles: profiles,
      ...options,
    })
  );

const radarr = (options: Partial<FakeArrOptions> = {}): Promise<FakeArr> =>
  started(
    startFakeArr({
      app: 'Radarr',
      apiVersion: 'v3',
      apiKey: KEYS.radarr,
      version: '6.0.4.10291',
      rootFolders: [{ id: 1, path: '/movies' }],
      qualityProfiles: profiles,
      ...options,
    })
  );

const lidarr = (options: Partial<FakeArrOptions> = {}): Promise<FakeArr> =>
  started(
    startFakeArr({
      app: 'Lidarr',
      apiVersion: 'v1',
      apiKey: KEYS.lidarr,
      rootFolders: [{ id: 1, path: '/music' }],
      qualityProfiles: [{ id: 2, name: 'Lossless' }],
      metadataProfiles: [
        { id: 1, name: 'None' },
        { id: 3, name: 'Standard' },
      ],
      ...options,
    })
  );

const talearr = (options: Partial<FakeArrOptions> = {}): Promise<FakeArr> =>
  started(
    startFakeArr({
      app: 'Talearr',
      apiVersion: 'v1',
      apiKey: KEYS.talearr,
      rootFolders: [
        { id: 1, path: '/ebooks', folderType: 2 },
        { id: 2, path: '/audiobooks', folderType: 1 },
      ],
      qualityProfiles: [
        { id: 1, name: 'eBook', profileType: 'ebook' },
        { id: 2, name: 'Spoken', profileType: 'audiobook' },
      ],
      metadataProfiles: [{ id: 6, name: 'Standard' }],
      ...options,
    })
  );

const prowlarr = (options: Partial<FakeArrOptions> = {}): Promise<FakeArr> =>
  started(
    startFakeArr({
      app: 'Prowlarr',
      apiVersion: 'v1',
      apiKey: KEYS.prowlarr,
      applications: [],
      indexers: [{ id: 1, name: 'One', enable: true }],
      ...options,
    })
  );

const nzbConfig = (values: Record<string, string> = {}) =>
  Object.entries({
    MainDir: '/downloads',
    ControlUsername: 'nzbget',
    Extensions: '',
    ParRename: 'yes',
    RarRename: 'yes',
    DirectRename: 'no',
    'Category1.Name': 'movies',
    'Category1.Extensions': '',
    ...values,
  }).map(([Name, Value]) => ({ Name, Value }));

const nzbget = (
  options: Partial<FakeNzbgetOptions> = {}
): Promise<FakeNzbget> =>
  started(
    startFakeNzbget({
      username: 'nzbget',
      password: PASSWORD,
      config: nzbConfig(),
      extensions: [],
      ...options,
    })
  );

const LABELS: Partial<Record<StackAppKind, string>> = {
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  lidarr: 'Lidarr',
  talearr: 'Talearr',
  prowlarr: 'Prowlarr',
  nzbget: 'NZBGet',
};
const portOf = (url: string): number => Number(new URL(url).port);

/** Looks for the given stand-ins, the way the page does when it opens */
const find = async (apps: Partial<Record<StackAppKind, { url: string }>>) => {
  const catalog = Object.entries(apps).map(
    ([kind, { url }]): StackAppDefinition => ({
      kind: kind as StackAppKind,
      label: LABELS[kind as StackAppKind] ?? kind,
      family: kind === 'nzbget' ? 'nzbget' : 'servarr',
      port: portOf(url),
      names: [],
      apiVersion: kind === 'sonarr' || kind === 'radarr' ? 'v3' : 'v1',
    })
  );
  const result = await discoverStack({
    catalog,
    // No container name resolves here
    lookup: async (host) => (isIP(host) ? [host] : []),
    hosts: ['127.0.0.1'],
    docker: null,
  });
  const idOf = (kind: StackAppKind): string => {
    const app = result.apps.find((entry) => entry.kind === kind);
    assert.ok(app, `${kind} was not found`);
    return app.id;
  };
  if (apps.nzbget) {
    // What checking the password does
    const app = getDiscoveredApp(result.id, idOf('nzbget'));
    assert.ok(app);
    app.login = { username: 'nzbget', password: PASSWORD };
  }
  return { id: result.id, idOf };
};

const release = {
  name: 'FakeDetector',
  version: '3.4',
  url: 'https://github.com/nzbgetcom/Extension-FakeDetector/releases/download/v3.4/fakedetector-3.4-dist.zip',
  minVersion: '23.0',
};
const applyOptions: StackApplyOptions = {
  extensionList: async () => [release],
  nzbgetTiming: { restart: 1000, pause: 5 },
};
const undoOptions: StackUndoOptions = {
  nzbgetTiming: { restart: 1000, pause: 5 },
  pause: 1,
  lookup: async (host) => (isIP(host) ? [host] : []),
};

/** Works through the list and answers with how each step went */
const apply = async (
  discoveryId: string,
  items: StackApplyItem[],
  options: StackApplyOptions = {}
): Promise<StackApplyStep[]> => {
  startStackApply(
    discoveryId,
    items,
    { id: 1, name: 'admin' },
    { ...applyOptions, ...options }
  );
  await settleBackgroundTasks();
  const run = getStackApplyRun();
  assert.strictEqual(run?.running, false);
  assert.ok(run.finishedAt);
  return run.steps;
};

const undo = (step: StackApplyStep, login?: UndoLogin) => {
  assert.ok(step.change, `${step.kind} has nothing to undo`);
  return undoStackChange(step.change.id, login, undoOptions);
};

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const stateOf = (step: StackApplyStep) => [step.kind, step.state, step.reason];
/** What was sent to an arr or Prowlarr that could change it */
const writes = (app: FakeArr) =>
  app.calls
    .filter((call) => call.method !== 'GET')
    .map((call) => `${call.method} ${call.path}`);
const NZB_READS = [
  'version',
  'config',
  'loadconfig',
  'loadextensions',
  'testextension',
];
const nzbWrites = (app: FakeNzbget) =>
  app.calls
    .filter((call) => call.method === 'POST')
    .map((call) => String((call.body as { method?: string })?.method))
    .filter((method) => !NZB_READS.includes(method));

const savedSonarr = (url: string): SonarrSettings => ({
  id: 0,
  name: 'Series',
  hostname: '127.0.0.1',
  port: portOf(url),
  apiKey: KEYS.sonarr,
  useSsl: false,
  activeProfileId: 4,
  activeProfileName: 'HD-1080p',
  activeDirectory: '/tv',
  tags: [],
  is4k: false,
  isDefault: true,
  syncEnabled: false,
  preventSearch: false,
  tagRequests: false,
  overrideRule: [],
  enableSeasonFolders: true,
  seriesType: 'standard',
  animeSeriesType: 'standard',
  monitorNewItems: 'all',
});

const scan = mock.method(
  chaptarrScanner,
  'run',
  async (): Promise<void> => undefined
);

describe('stack apply and undo', () => {
  beforeEach(async () => {
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
    settings.main.bookService = undefined;
    clearDiscoverySessions();
    clearStackApplyRun();
    await clearStackChanges();
    scan.mock.resetCalls();
  });

  afterEach(async () => {
    await settleBackgroundTasks();
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  describe('connecting an app', () => {
    it('saves what the Add Server dialog would, and takes it out again', async () => {
      const app = await sonarr();
      const { id, idOf } = await find({ sonarr: app });

      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);

      assert.deepStrictEqual(stateOf(step), ['connect', 'done', undefined]);
      assert.strictEqual(step.notes, undefined);
      assert.deepStrictEqual(copy(getSettings().sonarr), [
        {
          id: 0,
          name: 'Sonarr',
          hostname: '127.0.0.1',
          port: portOf(app.url),
          useSsl: false,
          apiKey: KEYS.sonarr,
          activeProfileId: 4,
          activeProfileName: 'HD-1080p',
          activeDirectory: '/tv',
          tags: [],
          is4k: false,
          isDefault: true,
          syncEnabled: true,
          preventSearch: false,
          tagRequests: false,
          overrideRule: [],
          seriesType: 'standard',
          animeSeriesType: 'anime',
          animeTags: [],
          enableSeasonFolders: false,
          monitorNewItems: 'all',
        },
      ]);
      assert.deepStrictEqual(step.change?.values, [
        { key: 'name', after: 'Sonarr' },
        { key: 'rootFolder', after: '/tv' },
        { key: 'profile', after: 'HD-1080p' },
        { key: 'is4k', after: false },
        { key: 'isDefault', after: true },
      ]);
      assert.deepStrictEqual(step.change?.by, { id: 1, name: 'admin' });
      assert.deepStrictEqual(writes(app), []);

      const undone = await undo(step);

      assert.strictEqual(undone.state, 'undone');
      assert.strictEqual(undone.notes, undefined);
      assert.strictEqual(undone.change.state, 'undone');
      assert.ok(undone.change.undoneAt);
      assert.deepStrictEqual(getSettings().sonarr, []);
    });

    it('uses what was picked, and never takes over a default', async () => {
      const first = await radarr();
      const second = await radarr({
        apiKey: 'f6'.repeat(16),
        rootFolders: [
          { id: 1, path: '/movies' },
          { id: 2, path: '/more' },
        ],
      });
      const one = await find({ radarr: first });
      await apply(one.id, [{ kind: 'connect', appId: one.idOf('radarr') }]);
      const two = await find({ radarr: second });
      const found = getSettings().radarr;

      const [step] = await apply(two.id, [
        {
          kind: 'connect',
          // The saved one is in the search as well
          appId: 'radarr-2',
          choices: { rootFolder: '/more', profileId: 1 },
        },
      ]);

      assert.deepStrictEqual(stateOf(step), ['connect', 'done', undefined]);
      assert.deepStrictEqual(step.notes, ['not_default']);
      assert.strictEqual(getSettings().radarr.length, found.length + 1);
      const [kept, added] = getSettings().radarr;
      assert.strictEqual(kept.isDefault, true);
      assert.strictEqual(added.isDefault, false);
      assert.strictEqual(added.activeDirectory, '/more');
      assert.strictEqual(added.activeProfileName, 'Any');
      assert.strictEqual(added.name, 'Radarr 2');

      await undo(step);
      assert.deepStrictEqual(
        getSettings().radarr.map((server) => server.name),
        ['Radarr']
      );
    });

    it('makes a 4K server the default for 4K only', async () => {
      const app = await radarr({ instanceName: 'Radarr 4K' });
      const { id, idOf } = await find({ radarr: app });

      await apply(id, [{ kind: 'connect', appId: idOf('radarr') }]);

      const [server] = getSettings().radarr;
      assert.strictEqual(server.name, 'Radarr 4K');
      assert.strictEqual(server.is4k, true);
      assert.strictEqual(server.isDefault, true);
      assert.strictEqual(server.activeProfileName, 'Ultra-HD');
    });

    it('picks the profile again when 4K is turned off for it', async () => {
      const app = await radarr({ instanceName: 'Radarr 4K' });
      const { id, idOf } = await find({ radarr: app });

      await apply(id, [
        { kind: 'connect', appId: idOf('radarr'), choices: { is4k: false } },
      ]);

      const [server] = getSettings().radarr;
      assert.strictEqual(server.is4k, false);
      assert.strictEqual(server.activeProfileName, 'HD-1080p');
    });

    describe('a Radarr that can keep several copies', () => {
      const takes = (...resolutions: number[]) =>
        resolutions.map((resolution) => ({
          allowed: true,
          quality: { resolution },
        }));
      const severalCopies = (qualityProfileId: number) =>
        radarr({
          // Its own key, as two apps never share one
          apiKey: `${qualityProfileId}f`.repeat(16),
          fourK: { qualityProfileId },
          qualityProfiles: [
            { id: 1, name: 'Any', items: takes(1080, 2160) },
            { id: 4, name: 'HD-1080p', items: takes(1080) },
            { id: 5, name: 'Ultra-HD', items: takes(2160) },
          ],
        });
      const connect = async (
        app: FakeArr,
        choices?: StackConnectChoices
      ): Promise<StackApplyStep> => {
        const { id } = await find({ radarr: app });
        // The saved ones are in the search as well, and come first
        const appId = `radarr-${getSettings().radarr.length + 1}`;
        const [step] = await apply(id, [{ kind: 'connect', appId, choices }]);
        return step;
      };

      it('takes the 4K requests too when it is set up for 4K', async () => {
        const step = await connect(await severalCopies(5));

        const [server] = getSettings().radarr;
        assert.strictEqual(server.is4k, false);
        assert.strictEqual(server.activeProfileName, 'HD-1080p');
        assert.strictEqual(server.serves4k, true);
        assert.strictEqual(server.active4kProfileId, 5);
        assert.strictEqual(server.active4kProfileName, 'Ultra-HD');
        assert.deepStrictEqual(
          step.change?.values.find(({ key }) => key === 'profile4k'),
          { key: 'profile4k', after: 'Ultra-HD' }
        );
      });

      it('takes HD only when it is not, or when that is turned off', async () => {
        await connect(await severalCopies(0));
        await connect(await severalCopies(5), { fourKProfileId: null });

        for (const server of getSettings().radarr) {
          assert.strictEqual('serves4k' in server, false);
          assert.strictEqual('active4kProfileId' in server, false);
        }
        assert.strictEqual(getSettings().radarr.length, 2);
      });

      it('leaves the 4K requests to a 4K server that is there', async () => {
        await connect(await radarr({ instanceName: 'Radarr 4K' }));
        await connect(await severalCopies(5));

        const [uhd, hd] = getSettings().radarr;
        assert.strictEqual(uhd.is4k, true);
        assert.strictEqual('serves4k' in hd, false);
      });

      it('never gives HD requests a profile that takes 4K', async () => {
        const app = await severalCopies(5);
        const refused = await connect(app, { profileId: 1, fourKProfileId: 5 });
        assert.deepStrictEqual(stateOf(refused), [
          'connect',
          'failed',
          'choice_gone',
        ]);
        assert.deepStrictEqual(getSettings().radarr, []);

        // Only suggested, so what was picked wins
        await connect(app, { profileId: 1 });
        const [server] = getSettings().radarr;
        assert.strictEqual(server.activeProfileName, 'Any');
        assert.strictEqual('serves4k' in server, false);
      });
    });

    it('saves the metadata profile of a Lidarr', async () => {
      const app = await lidarr();
      const { id, idOf } = await find({ lidarr: app });

      await apply(id, [{ kind: 'connect', appId: idOf('lidarr') }]);

      const [server] = getSettings().lidarr;
      assert.strictEqual(server.activeDirectory, '/music');
      assert.strictEqual(server.activeProfileName, 'Lossless');
      assert.strictEqual(server.activeMetadataProfileId, 3);
    });

    it('connects a Talearr for both formats and picks it for books', async () => {
      const app = await talearr();
      const { id, idOf } = await find({ talearr: app });

      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('talearr') },
      ]);

      assert.deepStrictEqual(stateOf(step), ['connect', 'done', undefined]);
      const [server] = getSettings().chaptarr;
      assert.strictEqual(server.activeDirectory, '/ebooks');
      assert.strictEqual(server.activeProfileName, 'eBook');
      assert.strictEqual(server.activeAudiobookDirectory, '/audiobooks');
      assert.strictEqual(server.activeAudiobookProfileName, 'Spoken');
      assert.strictEqual(server.isDefault, true);
      assert.strictEqual(getSettings().main.bookService, 'talearr');
      assert.strictEqual(scan.mock.callCount(), 1);

      await undo(step);
      assert.deepStrictEqual(getSettings().chaptarr, []);
      assert.strictEqual(getSettings().main.bookService, undefined);
    });

    it('leaves a book format out when asked to', async () => {
      const app = await talearr();
      const { id, idOf } = await find({ talearr: app });

      await apply(id, [
        {
          kind: 'connect',
          appId: idOf('talearr'),
          choices: { audiobookRootFolder: null },
        },
      ]);

      const [server] = getSettings().chaptarr;
      assert.strictEqual(server.activeDirectory, '/ebooks');
      assert.strictEqual(server.activeAudiobookDirectory, undefined);
    });

    it('leaves books with LazyLibrarian when that was picked', async () => {
      const settings = getSettings();
      settings.main.bookService = 'lazylibrarian';
      settings.lazylibrarian = {
        ...settings.lazylibrarian,
        hostname: 'lazylibrarian',
        apiKey: 'lazy-key',
      };
      const app = await talearr();
      const { id, idOf } = await find({ talearr: app });

      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('talearr') },
      ]);

      assert.deepStrictEqual(step.notes, ['book_service_unchanged']);
      assert.strictEqual(settings.main.bookService, 'lazylibrarian');
      await undo(step);
      assert.strictEqual(settings.main.bookService, 'lazylibrarian');
      settings.lazylibrarian = { ...settings.lazylibrarian, hostname: '' };
    });

    it('keeps the book server in use as the default', async () => {
      const app = await talearr();
      const first = await find({ talearr: app });
      await apply(first.id, [
        { kind: 'connect', appId: first.idOf('talearr') },
      ]);
      // The only one is used without being marked
      getSettings().chaptarr[0].isDefault = false;
      const other = await talearr({ apiKey: 'f7'.repeat(16) });
      const { id } = await find({ talearr: other });

      const [step] = await apply(id, [{ kind: 'connect', appId: 'talearr-2' }]);

      assert.deepStrictEqual(step.notes, ['not_default']);
      assert.deepStrictEqual(
        getSettings().chaptarr.map((server) => server.isDefault),
        [true, false]
      );
    });

    it('does nothing for an app that is connected already', async () => {
      const app = await sonarr();
      const { id, idOf } = await find({ sonarr: app });
      const connect: StackApplyItem = {
        kind: 'connect',
        appId: idOf('sonarr'),
      };

      await apply(id, [connect]);
      const [step] = await apply(id, [connect]);

      assert.deepStrictEqual(stateOf(step), ['connect', 'already', undefined]);
      assert.strictEqual(getSettings().sonarr.length, 1);
      assert.strictEqual((await listStackChanges()).length, 1);
    });

    it('saves nothing when the app has no folder, or lost the picked one', async () => {
      const app = await sonarr({ rootFolders: [] });
      const { id, idOf } = await find({ sonarr: app });

      const [none] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);
      app.options.rootFolders = [{ id: 1, path: '/tv' }];
      const [gone] = await apply(id, [
        {
          kind: 'connect',
          appId: idOf('sonarr'),
          choices: { rootFolder: '/old' },
        },
      ]);

      assert.deepStrictEqual(stateOf(none), [
        'connect',
        'failed',
        'no_root_folder',
      ]);
      assert.deepStrictEqual(stateOf(gone), [
        'connect',
        'failed',
        'choice_gone',
      ]);
      assert.strictEqual(gone.detail, '/old');
      assert.deepStrictEqual(getSettings().sonarr, []);
      assert.deepStrictEqual(await listStackChanges(), []);
    });

    it('only takes out its own server', async () => {
      const app = await sonarr();
      const { id, idOf } = await find({ sonarr: app });
      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);

      // Somebody gave it another address in Settings > Services
      getSettings().sonarr[0].hostname = 'another-sonarr';
      const moved = await undo(step);

      assert.strictEqual(moved.state, 'undone');
      assert.deepStrictEqual(moved.notes, ['changed_since']);
      assert.strictEqual(getSettings().sonarr.length, 1);
    });

    it('says so when somebody took the server out already', async () => {
      const app = await sonarr();
      const { id, idOf } = await find({ sonarr: app });
      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);

      getSettings().sonarr = [];

      assert.deepStrictEqual((await undo(step)).notes, ['already_gone']);
    });
  });

  describe('linking to Prowlarr', () => {
    /** Prowlarr adding its indexers to an arr, once a link is made */
    const fills = (arr: FakeArr) => (link: { fields: FakeFields }) => {
      const address = link.fields.find((field) => field.name === 'prowlarrUrl');
      arr.options.indexers = [
        ...(arr.options.indexers ?? []),
        {
          id: 11,
          name: 'One (Prowlarr)',
          enable: true,
          fields: [{ name: 'baseUrl', value: `${address?.value}/1/` }],
        },
      ];
    };
    type FakeFields = { name: string; value: unknown }[];

    const own = {
      id: 7,
      name: 'My own',
      enable: true,
      fields: [{ name: 'baseUrl', value: 'https://indexer.example.com' }],
    };

    it('adds the link, and takes it and its indexers out again', async () => {
      const arr = await lidarr({ indexers: [own] });
      const app = await prowlarr({ onLinked: fills(arr) });
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });
      const before = copy(arr.options);

      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'prowlarrLink',
        'done',
        undefined,
      ]);
      assert.deepStrictEqual(app.options.applications, [
        {
          id: 1,
          name: 'Lidarr',
          implementation: 'Lidarr',
          syncLevel: 'fullSync',
          fields: [
            { name: 'prowlarrUrl', value: app.url },
            { name: 'baseUrl', value: arr.url },
            { name: 'apiKey', value: KEYS.lidarr },
            { name: 'syncCategories', value: [2000, 2010] },
          ],
        },
      ]);
      assert.deepStrictEqual(step.change?.values, [
        { key: 'application', after: 'Lidarr' },
        { key: 'syncLevel', after: 'fullSync' },
        { key: 'appUrl', after: arr.url },
        { key: 'prowlarrUrl', after: app.url },
      ]);
      assert.deepStrictEqual(writes(app), ['POST /api/v1/applications']);
      assert.deepStrictEqual(writes(arr), []);
      assert.strictEqual(arr.options.indexers?.length, 2);

      const undone = await undo(step);

      assert.strictEqual(undone.state, 'undone');
      assert.strictEqual(undone.notes, undefined);
      assert.deepStrictEqual(app.options.applications, []);
      assert.deepStrictEqual(copy(arr.options), before);
    });

    it('gives a Talearr the link type it answers to', async () => {
      const arr = await talearr();
      const app = await prowlarr({
        applications: [
          {
            id: 3,
            name: 'Talearr',
            implementation: 'Sonarr',
            syncLevel: 'addOnly',
            fields: [
              { name: 'baseUrl', value: 'http://127.0.0.1:1' },
              { name: 'prowlarrUrl', value: 'http://prowlarr:9696' },
            ],
          },
        ],
      });
      const { id, idOf } = await find({ talearr: arr, prowlarr: app });

      await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('talearr'),
        },
      ]);

      const added = app.options.applications?.[1];
      assert.strictEqual(added?.implementation, 'Readarr');
      // The name was taken, and the other link knows Prowlarr's address
      assert.strictEqual(added?.name, 'Talearr 2');
      assert.strictEqual(
        added?.fields.find((field) => field.name === 'prowlarrUrl')?.value,
        'http://prowlarr:9696'
      );
    });

    it('uses the addresses it is given instead', async () => {
      const arr = await lidarr();
      const app = await prowlarr();
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });

      await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
          appUrl: 'http://lidarr:8686',
          prowlarrUrl: 'http://prowlarr:9696',
        },
      ]);

      const fields = app.options.applications?.[0].fields;
      assert.deepStrictEqual(fields?.slice(0, 2), [
        { name: 'prowlarrUrl', value: 'http://prowlarr:9696' },
        { name: 'baseUrl', value: 'http://lidarr:8686' },
      ]);
    });

    it('passes on why Prowlarr turned it down, without a key in it', async () => {
      const arr = await lidarr();
      const app = await prowlarr({
        linkProblem: `Unable to connect to http://lidarr?apikey=${KEYS.lidarr}`,
      });
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });

      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'prowlarrLink',
        'failed',
        'refused',
      ]);
      assert.strictEqual(
        step.detail,
        'Unable to connect to http://lidarr?apikey=[key]'
      );
      assert.strictEqual(step.change, undefined);
      assert.deepStrictEqual(await listStackChanges(), []);
    });

    it('leaves a link that is there already alone', async () => {
      const arr = await sonarr();
      const link = {
        id: 1,
        name: 'Sonarr',
        implementation: 'Sonarr',
        syncLevel: 'addOnly' as const,
        fields: [{ name: 'baseUrl', value: arr.url }],
      };
      const app = await prowlarr({ applications: [link] });
      const { id, idOf } = await find({ sonarr: arr, prowlarr: app });

      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('sonarr'),
        },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'prowlarrLink',
        'already',
        undefined,
      ]);
      assert.deepStrictEqual(step.notes, ['not_full_sync']);
      assert.deepStrictEqual(writes(app), []);
    });

    it('keeps the record when Prowlarr never answered', async () => {
      const arr = await lidarr();
      const app = await prowlarr();
      // It adds the link, and the connection breaks before it says so
      app.options.onWrite = (method, path) => {
        if (method !== 'POST' || path !== 'applications') {
          return undefined;
        }
        app.options.applications?.push({
          id: 5,
          name: 'Lidarr',
          implementation: 'Lidarr',
          syncLevel: 'fullSync',
          fields: [],
        });
        return { status: 0, drop: true };
      };
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });

      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'prowlarrLink',
        'failed',
        'unreachable',
      ]);
      assert.strictEqual(step.change?.state, 'pending');

      // Found by its name, since Prowlarr never gave its number
      assert.strictEqual((await undo(step)).state, 'undone');
      assert.deepStrictEqual(app.options.applications, []);
    });

    it('says when the added indexers had to stay', async () => {
      const arr = await lidarr();
      const app = await prowlarr({ onLinked: fills(arr) });
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });
      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
      ]);

      arr.options.apiKey = 'a-new-key';
      const undone = await undo(step);

      assert.strictEqual(undone.state, 'undone');
      assert.deepStrictEqual(undone.notes, ['indexers_left']);
      assert.deepStrictEqual(app.options.applications, []);
    });

    it('keeps the indexers when somebody linked it again by hand', async () => {
      const arr = await lidarr();
      const app = await prowlarr({ onLinked: fills(arr) });
      const { id, idOf } = await find({ lidarr: arr, prowlarr: app });
      const [step] = await apply(id, [
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
      ]);

      app.options.applications?.forEach((link) => (link.id = 9));
      const before = copy([app.options, arr.options]);
      const undone = await undo(step);

      assert.deepStrictEqual(undone.notes, ['already_gone', 'indexers_left']);
      assert.deepStrictEqual(copy([app.options, arr.options]), before);
    });
  });

  describe('keeping a Prowlarr link in sync', () => {
    const linked = async (syncLevel: 'addOnly' | 'fullSync' = 'addOnly') => {
      const arr = await sonarr();
      const app = await prowlarr({
        applications: [
          {
            id: 1,
            name: 'Sonarr',
            implementation: 'Sonarr',
            syncLevel,
            fields: [
              { name: 'baseUrl', value: arr.url },
              { name: 'apiKey', value: KEYS.sonarr },
            ],
          },
        ],
      });
      return { app, ...(await find({ sonarr: arr, prowlarr: app })) };
    };
    const item = (idOf: (kind: StackAppKind) => string): StackApplyItem => ({
      kind: 'prowlarrFullSync',
      appId: idOf('prowlarr'),
      targetId: idOf('sonarr'),
    });

    it('changes the sync level only, and puts it back', async () => {
      const { app, id, idOf } = await linked();
      const before = copy(app.options);

      const [step] = await apply(id, [item(idOf)]);

      assert.deepStrictEqual(step.change?.values, [
        { key: 'syncLevel', before: 'addOnly', after: 'fullSync' },
      ]);
      const expected = copy(before);
      assert.ok(expected.applications);
      expected.applications[0].syncLevel = 'fullSync';
      assert.deepStrictEqual(copy(app.options), expected);

      const undone = await undo(step);
      assert.strictEqual(undone.notes, undefined);
      assert.deepStrictEqual(copy(app.options), before);
    });

    it('leaves a level somebody picked since', async () => {
      const { app, id, idOf } = await linked();
      const [step] = await apply(id, [item(idOf)]);
      assert.ok(app.options.applications);
      app.options.applications[0].syncLevel = 'disabled';

      const undone = await undo(step);

      assert.deepStrictEqual(undone.notes, ['changed_since']);
      assert.strictEqual(app.options.applications[0].syncLevel, 'disabled');
    });

    it('has nothing to do when it is in sync, or not linked', async () => {
      const synced = await linked('fullSync');
      const [already] = await apply(synced.id, [item(synced.idOf)]);
      assert.strictEqual(already.state, 'already');

      synced.app.options.applications = [];
      const [gone] = await apply(synced.id, [item(synced.idOf)]);
      assert.deepStrictEqual(stateOf(gone), [
        'prowlarrFullSync',
        'failed',
        'not_linked',
      ]);
      assert.deepStrictEqual(writes(synced.app), []);
    });

    it('keeps the record when the change cannot be read back', async () => {
      const { app, id, idOf } = await linked();
      app.options.onWrite = (_method, path) => {
        // It takes the change, and is locked right after
        assert.strictEqual(path, 'applications/1');
        assert.ok(app.options.applications);
        app.options.applications[0].syncLevel = 'fullSync';
        app.options.apiKey = 'a-new-key';
        return { status: 202, body: {} };
      };

      const [step] = await apply(id, [item(idOf)]);

      assert.deepStrictEqual(stateOf(step), [
        'prowlarrFullSync',
        'failed',
        'not_confirmed',
      ]);
      assert.strictEqual(step.change?.state, 'applied');

      // The key it was done with is no good any more
      app.options.onWrite = undefined;
      const refused = await undo(step);
      assert.strictEqual(refused.state, 'failed');
      assert.strictEqual(refused.reason, 'unauthorized');
      const undone = await undo(step, { apiKey: 'a-new-key' });
      assert.strictEqual(undone.state, 'undone');
      assert.strictEqual(app.options.applications?.[0].syncLevel, 'addOnly');
    });
  });

  describe('failed download handling', () => {
    const client = {
      id: 1,
      name: 'NZBGet',
      enable: true,
      protocol: 'usenet' as const,
      implementation: 'Nzbget',
      removeFailedDownloads: false,
      removeCompletedDownloads: false,
      fields: [
        { name: 'host', value: 'nzbget' },
        { name: 'password', value: 'client-password' },
      ],
    };
    const clients = [
      client,
      { ...client, id: 2, name: 'Second' },
      { ...client, id: 3, name: 'Switched off', enable: false },
      { ...client, id: 4, name: 'On already', removeFailedDownloads: true },
    ];
    const downloadConfig = {
      enableCompletedDownloadHandling: true,
      autoRedownloadFailed: false,
      autoRedownloadFailedFromInteractiveSearch: false,
    };
    const item = (idOf: (kind: StackAppKind) => string): StackApplyItem => ({
      kind: 'failedDownloadHandling',
      appId: idOf('sonarr'),
    });

    for (const noBulkEdit of [false, true]) {
      it(`turns on what is off and puts it back${noBulkEdit ? ', on an older app' : ''}`, async () => {
        const app = await sonarr({
          downloadConfig,
          downloadClients: copy(clients),
          noBulkEdit,
        });
        const { id, idOf } = await find({ sonarr: app });
        const before = copy(app.options);

        const [step] = await apply(id, [item(idOf)]);

        assert.deepStrictEqual(stateOf(step), [
          'failedDownloadHandling',
          'done',
          undefined,
        ]);
        const expected = copy(before);
        expected.downloadConfig = {
          enableCompletedDownloadHandling: true,
          autoRedownloadFailed: true,
          autoRedownloadFailedFromInteractiveSearch: true,
        };
        expected.downloadClients?.slice(0, 2).forEach((entry) => {
          entry.removeFailedDownloads = true;
        });
        assert.deepStrictEqual(copy(app.options), expected);
        assert.deepStrictEqual(
          step.change?.values.map(({ key, label }) => [key, label]),
          [
            ['autoRedownloadFailed', undefined],
            ['autoRedownloadFailedFromInteractiveSearch', undefined],
            ['removeFailedDownloads', 'NZBGet'],
            ['removeFailedDownloads', 'Second'],
          ]
        );

        const undone = await undo(step);
        assert.strictEqual(undone.notes, undefined);
        assert.deepStrictEqual(copy(app.options), before);
      });
    }

    it('has nothing to do when everything is on', async () => {
      const app = await sonarr({
        downloadConfig: {
          enableCompletedDownloadHandling: true,
          autoRedownloadFailed: true,
          autoRedownloadFailedFromInteractiveSearch: true,
        },
        downloadClients: [clients[2], clients[3]],
      });
      const { id, idOf } = await find({ sonarr: app });

      const [step] = await apply(id, [item(idOf)]);

      assert.strictEqual(step.state, 'already');
      assert.deepStrictEqual(writes(app), []);
    });

    it('records only the clients it got to', async () => {
      const app = await sonarr({
        downloadConfig: {
          enableCompletedDownloadHandling: true,
          autoRedownloadFailed: true,
          autoRedownloadFailedFromInteractiveSearch: true,
        },
        downloadClients: copy(clients),
        noBulkEdit: true,
        onWrite: (_method, path) =>
          path === 'downloadclient/2'
            ? { status: 400, body: { message: 'Not this one' } }
            : undefined,
      });
      const { id, idOf } = await find({ sonarr: app });
      const before = copy(app.options);

      const [step] = await apply(id, [item(idOf)]);

      assert.deepStrictEqual(stateOf(step), [
        'failedDownloadHandling',
        'failed',
        'refused',
      ]);
      assert.strictEqual(step.detail, 'Not this one');
      assert.deepStrictEqual(
        step.change?.values.map((value) => value.label),
        ['NZBGet']
      );

      assert.strictEqual((await undo(step)).notes, undefined);
      assert.deepStrictEqual(copy(app.options), before);
    });

    it('leaves what somebody turned off again since', async () => {
      const app = await sonarr({
        downloadConfig,
        downloadClients: copy(clients),
      });
      const { id, idOf } = await find({ sonarr: app });
      const [step] = await apply(id, [item(idOf)]);
      assert.ok(app.options.downloadConfig);
      app.options.downloadConfig.autoRedownloadFailed = false;

      const undone = await undo(step);

      assert.deepStrictEqual(undone.notes, ['changed_since']);
      assert.deepStrictEqual(app.options.downloadConfig, downloadConfig);
    });
  });

  describe('the NZBGet extras', () => {
    const both = (idOf: (kind: StackAppKind) => string): StackApplyItem[] => [
      { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
      { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
    ];

    it('does both with one restart, and undoes each by itself', async () => {
      const app = await nzbget({
        config: nzbConfig({
          Extensions: 'Unzip',
          'Category1.Extensions': 'Clean; Unzip',
          'Category2.Name': 'tv',
        }),
      });
      const { id, idOf } = await find({ nzbget: app });
      const before = copy(app.options.config);

      const steps = await apply(id, both(idOf));

      assert.deepStrictEqual(steps.map(stateOf), [
        ['nzbgetFakeDetector', 'done', undefined],
        ['nzbgetFileNames', 'done', undefined],
      ]);
      assert.deepStrictEqual(nzbWrites(app), [
        'downloadextension',
        'saveconfig',
        'saveconfig',
        'reload',
      ]);
      const [download] = app.calls.filter(
        (call) =>
          (call.body as { method?: string })?.method === 'downloadextension'
      );
      assert.deepStrictEqual((download.body as { params: unknown }).params, [
        release.url,
        'FakeDetector',
      ]);
      const changed = (values: Record<string, string>) =>
        before?.map(({ Name, Value }) => ({
          Name,
          Value: values[Name] ?? Value,
        }));
      const withDetector = {
        Extensions: 'Unzip, FakeDetector',
        'Category1.Extensions': 'Clean; Unzip, FakeDetector',
      };
      assert.deepStrictEqual(
        app.options.config,
        changed({ ...withDetector, DirectRename: 'yes' })
      );
      assert.deepStrictEqual(copy(steps[0].change?.values), [
        { key: 'installed', before: null, after: '3.4' },
        {
          key: 'Extensions',
          before: 'Unzip',
          after: 'Unzip, FakeDetector',
        },
        {
          key: 'Category1.Extensions',
          label: 'movies',
          before: 'Clean; Unzip',
          after: 'Clean; Unzip, FakeDetector',
        },
      ]);

      // File names back first: the extension stays on
      assert.strictEqual((await undo(steps[1])).notes, undefined);
      assert.deepStrictEqual(app.options.config, changed(withDetector));
      assert.strictEqual(app.options.extensions?.length, 1);

      assert.strictEqual((await undo(steps[0])).notes, undefined);
      assert.deepStrictEqual(app.options.config, before);
      assert.deepStrictEqual(app.options.extensions, []);
    });

    it('turns on a FakeDetector that is installed, and leaves it installed', async () => {
      const extension = { Entry: 'main.py', Name: 'FakeDetector' };
      const app = await nzbget({ extensions: [extension] });
      const { id, idOf } = await find({ nzbget: app });
      const before = copy(app.options.config);

      const [step] = await apply(id, [
        { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
      ]);

      assert.strictEqual(step.state, 'done');
      assert.deepStrictEqual(nzbWrites(app), ['saveconfig', 'reload']);

      await undo(step);
      assert.deepStrictEqual(app.options.config, before);
      assert.deepStrictEqual(app.options.extensions, [extension]);
    });

    it('keeps extensions that were added since', async () => {
      const app = await nzbget();
      const { id, idOf } = await find({ nzbget: app });
      const [step] = await apply(id, [
        { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
      ]);
      app.options.file = nzbConfig({
        Extensions: 'FakeDetector, Unzip',
        // Somebody put it here themselves
        'Category1.Extensions': 'FakeDetector',
      });
      app.options.config = app.options.file;

      const undone = await undo(step);

      assert.deepStrictEqual(undone.notes, ['extension_left']);
      assert.deepStrictEqual(
        app.options.config,
        nzbConfig({
          Extensions: 'Unzip',
          'Category1.Extensions': 'FakeDetector',
        })
      );
      assert.strictEqual(app.options.extensions?.length, 1);
    });

    describe('in a container that loses its extensions with an update', () => {
      const folder = '${AppDir}/scripts';
      const builtIn = [
        { Name: 'AppDir', Value: '/usr/local/share/nzbget' },
        { Name: 'ConfigFile', Value: '/config/nzbget.conf' },
      ];
      const inContainer = (options: Partial<FakeNzbgetOptions> = {}) =>
        nzbget({
          config: nzbConfig({ ScriptDir: folder }),
          builtIn,
          ...options,
        });
      const scriptDir = (app: FakeNzbget) =>
        app.options.config?.find(({ Name }) => Name === 'ScriptDir')?.Value;
      const turnOn = async (app: FakeNzbget) => {
        const { id, idOf } = await find({ nzbget: app });
        const [step] = await apply(id, [
          { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
        ]);
        return step;
      };

      it('installs into the folder that stays, and moves it back', async () => {
        const app = await inContainer();

        const step = await turnOn(app);

        assert.strictEqual(step.state, 'done');
        assert.strictEqual(scriptDir(app), '/config/scripts');
        assert.strictEqual(app.options.extensions?.length, 1);
        assert.deepStrictEqual(nzbWrites(app), [
          'saveconfig',
          'reload',
          'downloadextension',
          'saveconfig',
          'reload',
        ]);

        const undone = await undo(step);

        assert.deepStrictEqual(undone.notes, undefined);
        assert.deepStrictEqual(
          app.options.config,
          nzbConfig({ ScriptDir: folder })
        );
        assert.deepStrictEqual(app.options.extensions, []);
      });

      it('moves it back when the install is refused', async () => {
        const app = await inContainer({ installProblem: 'Failed to unpack' });

        const step = await turnOn(app);

        assert.deepStrictEqual(
          [step.state, step.reason, step.change],
          ['failed', 'install_failed', undefined]
        );
        assert.strictEqual(scriptDir(app), folder);
      });

      it('leaves the folder alone when other extensions are in it', async () => {
        const app = await inContainer({
          extensions: [{ Entry: 'main.py', Name: 'Unzip' }],
        });

        const step = await turnOn(app);

        assert.strictEqual(step.state, 'done');
        assert.strictEqual(scriptDir(app), folder);
      });

      it('leaves the folder alone outside a container', async () => {
        const app = await inContainer({
          builtIn: [
            { Name: 'AppDir', Value: '/opt/nzbget' },
            { Name: 'ConfigFile', Value: '/opt/nzbget/nzbget.conf' },
          ],
        });

        const step = await turnOn(app);

        assert.strictEqual(step.state, 'done');
        assert.strictEqual(scriptDir(app), folder);
      });

      it('keeps the folder when another extension was added since', async () => {
        const app = await inContainer();
        const step = await turnOn(app);
        app.options.extensions?.push({ Entry: 'main.py', Name: 'Unzip' });

        const undone = await undo(step);

        assert.deepStrictEqual(undone.notes, ['changed_since']);
        assert.strictEqual(scriptDir(app), '/config/scripts');
        assert.deepStrictEqual(
          app.options.extensions?.map(({ Name }) => Name),
          ['Unzip']
        );
      });
    });

    it('has nothing to do when both are on', async () => {
      const app = await nzbget({
        config: nzbConfig({ Extensions: 'FakeDetector', DirectRename: 'yes' }),
        extensions: [{ Entry: 'main.py', Name: 'FakeDetector' }],
      });
      const { id, idOf } = await find({ nzbget: app });

      const steps = await apply(id, both(idOf));

      assert.deepStrictEqual(
        steps.map((step) => step.state),
        ['already', 'already']
      );
      assert.deepStrictEqual(nzbWrites(app), []);
    });

    it('does the other one when the install is refused', async () => {
      const app = await nzbget({ installProblem: 'Failed to unpack' });
      const { id, idOf } = await find({ nzbget: app });

      const steps = await apply(id, both(idOf));

      assert.deepStrictEqual(steps.map(stateOf), [
        ['nzbgetFakeDetector', 'failed', 'install_failed'],
        ['nzbgetFileNames', 'done', undefined],
      ]);
      assert.strictEqual(steps[0].detail, 'Failed to unpack');
      assert.deepStrictEqual(
        app.options.config,
        nzbConfig({ DirectRename: 'yes' })
      );
      assert.strictEqual((await listStackChanges()).length, 1);
    });

    it('takes the extension out again when the settings cannot be saved', async () => {
      const app = await nzbget({ readOnly: true });
      const { id, idOf } = await find({ nzbget: app });

      const steps = await apply(id, both(idOf));

      assert.deepStrictEqual(steps.map(stateOf), [
        ['nzbgetFakeDetector', 'failed', 'save_failed'],
        ['nzbgetFileNames', 'failed', 'save_failed'],
      ]);
      assert.deepStrictEqual(app.options.extensions, []);
      assert.ok(!nzbWrites(app).includes('reload'));
      assert.deepStrictEqual(await listStackChanges(), []);
    });

    it('changes nothing on a NZBGet that is too old, or without the list', async () => {
      const app = await nzbget({ version: '21.1' });
      const { id, idOf } = await find({ nzbget: app });
      const item: StackApplyItem = {
        kind: 'nzbgetFakeDetector',
        appId: idOf('nzbget'),
      };

      const [old] = await apply(id, [item]);
      app.options.version = '24.0';
      const [offline] = await apply(id, [item], {
        extensionList: async () => undefined,
      });
      const [newer] = await apply(id, [item], {
        extensionList: async () => [{ ...release, minVersion: '25.0' }],
      });

      assert.deepStrictEqual(
        [old, offline, newer].map((step) => step.reason),
        ['nzbget_too_old', 'list_unreachable', 'nzbget_too_old']
      );
      assert.deepStrictEqual(nzbWrites(app), []);
    });

    it('never writes back a settings list that is not whole', async () => {
      const app = await nzbget();
      const { id, idOf } = await find({ nzbget: app });
      app.options.file = [{ Name: 'DirectRename', Value: 'no' }];

      const [step] = await apply(id, [
        { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'nzbgetFileNames',
        'failed',
        'unexpected',
      ]);
      assert.deepStrictEqual(nzbWrites(app), []);
    });

    it('never writes back passwords that NZBGet has masked', async () => {
      const app = await nzbget();
      const { id, idOf } = await find({ nzbget: app });
      app.options.file = nzbConfig({ 'Server1.Password': '***' });

      const [step] = await apply(id, [
        { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
      ]);

      assert.deepStrictEqual(stateOf(step), [
        'nzbgetFileNames',
        'failed',
        'unexpected',
      ]);
      assert.deepStrictEqual(nzbWrites(app), []);
    });

    it('can be undone when NZBGet did not come back in time', async () => {
      const app = await nzbget({ restart: Infinity });
      const { id, idOf } = await find({ nzbget: app });
      const before = copy(app.options.config);

      const [step] = await apply(
        id,
        [{ kind: 'nzbgetFileNames', appId: idOf('nzbget') }],
        { nzbgetTiming: { restart: 30, pause: 5 } }
      );

      assert.deepStrictEqual(stateOf(step), [
        'nzbgetFileNames',
        'failed',
        'no_answer_after_restart',
      ]);
      assert.strictEqual(step.change?.state, 'applied');
      const failed = await undo(step);
      assert.strictEqual(failed.state, 'failed');
      assert.strictEqual(failed.reason, 'unreachable');
      assert.strictEqual(failed.change.state, 'applied');
      assert.ok(before);
    });

    it('says when NZBGet has nothing to run the extension with', async () => {
      const app = await nzbget({ runnableEntries: [] });
      const { id, idOf } = await find({ nzbget: app });

      const [step] = await apply(id, [
        { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
      ]);

      assert.strictEqual(step.state, 'done');
      assert.deepStrictEqual(step.notes, ['not_runnable']);
    });

    it('asks for the password again when it is not in memory', async () => {
      const app = await nzbget();
      const { id, idOf } = await find({ nzbget: app });
      const [step] = await apply(id, [
        { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
      ]);
      assert.ok(step.change);
      // Allseerr was restarted: only what is on disk is left
      const { forgetLogins } = await import('@server/lib/stack/changes');
      forgetLogins(step.change.id);
      reloadStackChanges();

      const asked = await undo(step);
      assert.deepStrictEqual(
        [asked.state, asked.reason],
        ['failed', 'login_needed']
      );
      const wrong = await undo(step, { password: 'wrong' });
      assert.deepStrictEqual(
        [wrong.state, wrong.reason],
        ['failed', 'unauthorized']
      );
      const undone = await undo(step, { password: PASSWORD });
      assert.strictEqual(undone.state, 'undone');
      assert.deepStrictEqual(app.options.config, nzbConfig());
    });
  });

  describe('the list as a whole', () => {
    it('does everything in its own order, one failure or not', async () => {
      const tv = await sonarr({ downloadClients: [] });
      const music = await lidarr({ rootFolders: [] });
      const app = await prowlarr();
      const nzb = await nzbget();
      const { id, idOf } = await find({
        sonarr: tv,
        lidarr: music,
        prowlarr: app,
        nzbget: nzb,
      });

      const steps = await apply(id, [
        { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
        { kind: 'failedDownloadHandling', appId: idOf('sonarr') },
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
        { kind: 'connect', appId: idOf('lidarr') },
        { kind: 'connect', appId: idOf('sonarr') },
        { kind: 'connect', appId: idOf('sonarr') },
      ]);

      assert.deepStrictEqual(steps.map(stateOf), [
        ['connect', 'failed', 'no_root_folder'],
        ['connect', 'done', undefined],
        ['prowlarrLink', 'done', undefined],
        ['failedDownloadHandling', 'done', undefined],
        ['nzbgetFileNames', 'done', undefined],
      ]);
      assert.deepStrictEqual(
        (await listStackChanges()).map((change) => change.kind),
        ['nzbgetFileNames', 'failedDownloadHandling', 'prowlarrLink', 'connect']
      );
    });

    it('changes nothing at all when one entry is wrong', async () => {
      const tv = await sonarr();
      const nzb = await nzbget();
      const { id, idOf } = await find({ sonarr: tv, nzbget: nzb });
      const good: StackApplyItem = { kind: 'connect', appId: idOf('sonarr') };

      for (const bad of [
        { kind: 'connect', appId: 'sonarr-9' },
        { kind: 'connect', appId: idOf('nzbget') },
        { kind: 'prowlarrLink', appId: idOf('sonarr') },
        { kind: 'nzbgetFileNames', appId: idOf('sonarr') },
        { kind: 'deleteEverything' },
      ] as StackApplyItem[]) {
        assert.throws(
          () => startStackApply(id, [good, bad]),
          (e) => e instanceof StackRequestError && e.status === 400,
          bad.kind
        );
      }
      assert.throws(
        () => startStackApply(id, []),
        (e) => e instanceof StackRequestError && e.status === 400
      );
      assert.throws(
        () => startStackApply('gone', [good]),
        (e) => e instanceof StackRequestError && e.status === 404
      );
      assert.deepStrictEqual(getSettings().sonarr, []);
      assert.strictEqual(getStackApplyRun(), undefined);
    });

    it('needs the key or password of an app first', async () => {
      const tv = await sonarr({ auth: 'required' });
      const nzb = await nzbget();
      const { id, idOf } = await find({ sonarr: tv, nzbget: nzb });
      const app = getDiscoveredApp(id, idOf('nzbget'));
      assert.ok(app);
      app.login = undefined;

      assert.throws(
        () => startStackApply(id, [{ kind: 'connect', appId: idOf('sonarr') }]),
        /Sonarr needs its API key/
      );
      assert.throws(
        () =>
          startStackApply(id, [
            { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
          ]),
        /NZBGet needs its password/
      );
    });

    it('does one list at a time, and no undo in between', async () => {
      const tv = await sonarr();
      const { id, idOf } = await find({ sonarr: tv });
      const [first] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);
      const item: StackApplyItem = {
        kind: 'failedDownloadHandling',
        appId: idOf('sonarr'),
      };

      const run = startStackApply(id, [item], undefined, applyOptions);
      assert.strictEqual(run.running, true);
      assert.strictEqual(run.steps[0].state, 'running');
      assert.throws(
        () => startStackApply(id, [item]),
        (e) => e instanceof StackRequestError && e.status === 409
      );
      await assert.rejects(
        undo(first),
        (e) => e instanceof StackRequestError && e.status === 409
      );
      await settleBackgroundTasks();

      assert.strictEqual(getStackApplyRun()?.steps[0].state, 'done');
      assert.strictEqual((await undo(first)).state, 'undone');
    });

    it('undoes a change once', async () => {
      const tv = await sonarr();
      const { id, idOf } = await find({ sonarr: tv });
      const [step] = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
      ]);
      await undo(step);
      getSettings().sonarr = [savedSonarr(tv.url)];

      assert.strictEqual((await undo(step)).state, 'undone');
      assert.strictEqual(getSettings().sonarr.length, 1);
      await assert.rejects(
        undoStackChange('no-such-change'),
        (e) => e instanceof StackRequestError && e.status === 404
      );
    });

    it('never writes down or passes on a key or password', async () => {
      const tv = await sonarr({ downloadClients: [] });
      const music = await lidarr();
      const app = await prowlarr();
      const nzb = await nzbget();
      const { id, idOf } = await find({
        sonarr: tv,
        lidarr: music,
        prowlarr: app,
        nzbget: nzb,
      });

      const steps = await apply(id, [
        { kind: 'connect', appId: idOf('sonarr') },
        {
          kind: 'prowlarrLink',
          appId: idOf('prowlarr'),
          targetId: idOf('lidarr'),
        },
        { kind: 'failedDownloadHandling', appId: idOf('sonarr') },
        { kind: 'nzbgetFakeDetector', appId: idOf('nzbget') },
        { kind: 'nzbgetFileNames', appId: idOf('nzbget') },
      ]);

      assert.ok(steps.every((step) => step.state === 'done'));
      const file = readFileSync(STACK_CHANGES_PATH, 'utf-8');
      const shown = JSON.stringify(getStackApplyRun());
      for (const secret of [...Object.values(KEYS), PASSWORD]) {
        assert.ok(!file.includes(secret), 'a secret is in the record');
        assert.ok(!shown.includes(secret), 'a secret is in the answer');
      }
      // How to undo it is on disk, and not in the answer
      assert.ok(file.includes('"undo"'));
      assert.ok(!shown.includes('"undo"'));

      reloadStackChanges();
      const change = await getStackChange(steps[0].change?.id ?? '');
      assert.strictEqual(change?.undo.type, 'removeServer');
    });
  });
});
