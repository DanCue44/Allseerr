import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { chaptarrScanner } from '@server/lib/scanners/chaptarr';
import { getSettings } from '@server/lib/settings';
import { clearStackApplyRun } from '@server/lib/stack/apply';
import { STACK_APPS } from '@server/lib/stack/apps';
import type { InstallKind } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';
import { clearStackChanges, listStackChanges } from '@server/lib/stack/changes';
import type { DiscoveredEntry } from '@server/lib/stack/discovery';
import {
  clearDiscoverySessions,
  discoverStack,
} from '@server/lib/stack/discovery';
import type { FirstStartOptions } from '@server/lib/stack/firstStart';
import { setUpNewApps } from '@server/lib/stack/firstStart';
import { planInstall } from '@server/lib/stack/installPlan';
import { parseInstallReport } from '@server/lib/stack/installReport';
import type { InstallRun } from '@server/lib/stack/installRun';
import { undoStackChange } from '@server/lib/stack/undo';
import type {
  FakeArr,
  FakeArrOptions,
  FakeNzbget,
  FakeNzbgetOptions,
} from '@server/test/fakeStack';
import {
  emptyArr,
  emptyNzbget,
  startFakeArr,
  startFakeNzbget,
} from '@server/test/fakeStack';
import { settleBackgroundTasks } from '@server/utils/backgroundTasks';

/**
 * From "the containers run" to "everything is connected", against stand-ins
 * that are as empty as the real apps are after their first start.
 */

type ArrKind = Exclude<InstallKind, 'nzbget'>;

const LOGIN = { username: 'owner', password: 'correct "horse" $1 & co' };
const KEYS: Record<ArrKind, string> = {
  prowlarr: 'd4'.repeat(16),
  radarr: 'b2'.repeat(16),
  sonarr: 'a1'.repeat(16),
  lidarr: 'c3'.repeat(16),
  talearr: 'e5'.repeat(16),
};
const ALL = INSTALLABLE_APPS.map(({ kind }) => kind);
const FAKE_DETECTOR = {
  name: 'FakeDetector',
  version: '3.4',
  url: 'https://example.com/FakeDetector.zip',
  minVersion: '23.0',
};

const quick: FirstStartOptions = {
  answer: 3000,
  pause: 20,
  nzbgetTiming: { restart: 3000, pause: 10 },
  extensionList: async () => [FAKE_DETECTOR],
  // Only this machine, whatever the names would mean elsewhere
  lookup: async (host) => (host === '127.0.0.1' ? ['127.0.0.1'] : []),
};

mock.method(chaptarrScanner, 'run', async (): Promise<void> => undefined);

const closers: (() => Promise<void>)[] = [];

const arrs = {} as Record<ArrKind, FakeArr>;
let nzbget: FakeNzbget;
const urls = {} as Record<InstallKind, string>;

const startArr = async (
  kind: ArrKind,
  options: Partial<FakeArrOptions> = {}
) => {
  arrs[kind] = await startFakeArr({
    ...emptyArr(kind, KEYS[kind]),
    ...options,
  });
  const { close, url } = arrs[kind];
  urls[kind] = url;
  closers.push(close);
};
const startNzbget = async (options: Partial<FakeNzbgetOptions> = {}) => {
  nzbget = await startFakeNzbget({ ...emptyNzbget(), ...options });
  const { close } = nzbget;
  urls.nzbget = nzbget.url;
  closers.push(close);
};

const portOf = (url: string) => Number(new URL(url).port);

/** A run whose installer has just ended with all of these apps running */
const runOf = (
  kinds: InstallKind[],
  changed: Partial<InstallRun> = {}
): InstallRun => {
  const choices = {
    platform: 'unraid' as const,
    apps: kinds,
    changes: Object.fromEntries(
      kinds.map((kind) => [kind, { port: portOf(urls[kind]) }])
    ),
  };
  const { plan, problems } = planInstall(choices, { timezone: 'Etc/UTC' });
  assert.deepEqual(problems, []);
  return {
    id: 'run-1',
    by: { id: 1, name: 'Admin' },
    createdAt: Date.now(),
    expiresAt: Date.now() + 1000,
    target: { platform: 'unraid', container: 'Allseerr' },
    choices,
    plan,
    keys: KEYS,
    login: LOGIN,
    state: 'setting_up',
    report: parseInstallReport('running 1\nlooking 127.0.0.1\nfolders\ndone\n'),
    apps: plan.apps.map(({ kind }) => ({ kind, state: 'started' })),
    ...changed,
  };
};

const optionOf = (name: string) =>
  nzbget.options.config?.find((option) => option.Name === name)?.Value;
const fieldOf = (
  item: { fields?: { name: string; value: unknown }[] } | undefined,
  name: string
) => item?.fields?.find((field) => field.name === name)?.value;
const summary = (run: InstallRun) =>
  run.apps.map(({ kind, state, notes }) => [
    kind,
    state,
    ...(notes ?? []).map(({ code }) => code),
  ]);

const reset = async () => {
  const settings = getSettings();
  settings.radarr = [];
  settings.sonarr = [];
  settings.lidarr = [];
  settings.chaptarr = [];
  settings.main.bookService = undefined;
  await settings.save();
  await clearStackChanges();
  clearStackApplyRun();
  clearDiscoverySessions();
};

beforeEach(reset);
afterEach(async () => {
  await settleBackgroundTasks();
  await Promise.all(closers.splice(0).map((close) => close()));
});

const startAll = () =>
  Promise.all([
    startNzbget(),
    ...(Object.keys(KEYS) as ArrKind[]).map((kind) => startArr(kind)),
  ]);

describe('after the installer', () => {
  it('connects six empty apps with nothing but the login', async () => {
    await startAll();
    const run = runOf(ALL);
    await setUpNewApps(run, quick);

    assert.deepEqual(
      summary(run),
      ALL.map((kind) => [kind, 'ready'])
    );

    // Every one asks for the owner's login
    for (const { options } of Object.values(arrs)) {
      assert.deepEqual(options.host, {
        ...LOGIN,
        authenticationMethod: 'forms',
        authenticationRequired: 'enabled',
      });
    }
    assert.equal(nzbget.options.username, LOGIN.username);
    assert.equal(nzbget.options.password, LOGIN.password);

    // NZBGet: its own files with its settings, the downloads with the media
    assert.equal(optionOf('MainDir'), '/config');
    assert.equal(optionOf('InterDir'), '/data/usenet/incomplete');
    assert.equal(optionOf('DestDir'), '/data/usenet/complete');
    assert.deepEqual(
      nzbget.options.config
        ?.filter(({ Name }) => /^Category\d+\.Name$/.test(Name))
        .map(({ Value }) => Value),
      ['movies', 'Series', 'music', 'Software', 'tv', 'books']
    );
    // Everything else is as it was
    assert.equal(optionOf('KeepHistory'), '30');
    assert.match(optionOf('Extensions') ?? '', /FakeDetector/);
    assert.equal(optionOf('DirectRename'), 'yes');

    const folders = (kind: ArrKind) =>
      arrs[kind].options.rootFolders?.map(({ path }) => path);
    assert.deepEqual(folders('radarr'), ['/data/media/movies']);
    assert.deepEqual(folders('sonarr'), ['/data/media/tv']);
    assert.deepEqual(folders('lidarr'), ['/data/media/music']);
    assert.deepEqual(
      arrs.talearr.options.rootFolders?.map(({ path, folderType }) => [
        path,
        folderType,
      ]),
      [
        ['/data/media/books', 2],
        ['/data/media/audiobooks', 1],
      ]
    );

    for (const [kind, field, category] of [
      ['radarr', 'movieCategory', 'movies'],
      ['sonarr', 'tvCategory', 'tv'],
      ['lidarr', 'musicCategory', 'music'],
      ['talearr', 'ebookCategory', 'books'],
      ['talearr', 'audiobookCategory', 'books'],
    ] as const) {
      const clients = arrs[kind].options.downloadClients ?? [];
      assert.equal(clients.length, 1, kind);
      assert.equal(fieldOf(clients[0], field), category);
      assert.equal(fieldOf(clients[0], 'host'), '127.0.0.1');
      assert.equal(fieldOf(clients[0], 'port'), portOf(nzbget.url));
      assert.equal(fieldOf(clients[0], 'username'), LOGIN.username);
      assert.equal(fieldOf(clients[0], 'password'), LOGIN.password);
    }

    assert.deepEqual(
      arrs.prowlarr.options.applications
        ?.map(({ implementation, syncLevel }) => [implementation, syncLevel])
        .sort(),
      [
        ['Lidarr', 'fullSync'],
        ['Radarr', 'fullSync'],
        ['Readarr', 'fullSync'],
        ['Sonarr', 'fullSync'],
      ]
    );

    const { radarr, sonarr, lidarr, chaptarr, bookService } = getSettings();
    assert.equal(radarr[0].activeDirectory, '/data/media/movies');
    assert.equal(sonarr[0].activeDirectory, '/data/media/tv');
    assert.equal(lidarr[0].activeDirectory, '/data/media/music');
    assert.equal(chaptarr[0].activeDirectory, '/data/media/books');
    assert.equal(
      chaptarr[0].activeAudiobookDirectory,
      '/data/media/audiobooks'
    );
    assert.ok(
      [radarr, sonarr, lidarr, chaptarr].every(
        (servers) => servers.length === 1 && servers[0].isDefault
      )
    );
    assert.equal(bookService, 'talearr');

    // The page knows the new Prowlarr right away, though nobody has its key
    const { apps } = await discoverStack({
      hosts: ['127.0.0.1'],
      docker: null,
      lookup: quick.lookup,
      catalog: STACK_APPS.map((app) =>
        app.kind === 'prowlarr' ? { ...app, port: portOf(urls.prowlarr) } : app
      ).filter(({ kind }) => kind === 'prowlarr'),
    });
    const found = apps.find(({ kind }) => kind === 'prowlarr');
    assert.equal(found?.state, 'ready');
    assert.equal(found?.keySource, 'typed');

    // All of it is on record, without a key or a password
    const changes = await listStackChanges();
    const count = (kind: string) =>
      changes.filter((change) => change.kind === kind).length;
    assert.equal(count('install'), 6);
    assert.equal(count('connect'), 4);
    assert.equal(count('prowlarrLink'), 4);
    assert.ok(changes.every(({ state }) => state === 'applied'));
    const text = JSON.stringify(changes);
    [...Object.values(KEYS), LOGIN.password, 'tegbzn6789'].forEach((secret) =>
      assert.ok(!text.includes(JSON.stringify(secret).slice(1, -1)))
    );
  });

  it('changes nothing more when it is done a second time', async () => {
    await startAll();
    await setUpNewApps(runOf(ALL), quick);
    const before = JSON.stringify(
      Object.values(arrs).map(({ options }) => options)
    );
    const config = JSON.stringify(nzbget.options.config);

    const again = runOf(ALL);
    await setUpNewApps(again, quick);
    assert.ok(
      again.apps.every(({ state, notes }) => state === 'ready' && !notes)
    );
    assert.equal(
      JSON.stringify(Object.values(arrs).map(({ options }) => options)),
      before
    );
    assert.equal(JSON.stringify(nzbget.options.config), config);
    assert.equal(getSettings().radarr.length, 1);
    assert.equal(
      (await listStackChanges()).filter(({ kind }) => kind === 'install')
        .length,
      6
    );
  });

  it('an install stays on record, but cannot be undone from here', async () => {
    await startArr('radarr');
    await setUpNewApps(runOf(['radarr']), quick);
    const install = (await listStackChanges()).find(
      ({ kind }) => kind === 'install'
    );
    assert.deepEqual(
      install?.values
        .filter(({ key }) => ['port', 'folder', 'rootFolder'].includes(key))
        .map(({ after }) => after),
      [
        portOf(urls.radarr),
        '/mnt/user/appdata/binhex-radarr',
        '/data/media/movies',
      ]
    );
    await assert.rejects(undoStackChange(install?.id ?? ''), /on the server/);
  });

  it('waits for an app that is slow, and goes on without one that is dead', async () => {
    await startArr('radarr');
    await startNzbget();
    // Nothing answers there
    urls.sonarr = 'http://127.0.0.1:1025';
    const run = runOf(['nzbget', 'radarr', 'sonarr']);
    let looks = 0;
    await setUpNewApps(run, {
      ...quick,
      answer: 400,
      lookup: async (host) =>
        host === '127.0.0.1' && ++looks > 20 ? ['127.0.0.1'] : [],
    });
    assert.deepEqual(summary(run), [
      ['nzbget', 'ready'],
      ['radarr', 'ready'],
      ['sonarr', 'failed', 'no_answer'],
    ]);
    assert.equal(run.apps[2].reason, 'setup');
    assert.equal(getSettings().radarr.length, 1);
    assert.equal(getSettings().sonarr.length, 0);
  });

  it('says what an app turned down, and never the password', async () => {
    await startNzbget();
    await startArr('radarr', {
      clientProblem: `Unable to connect with ${LOGIN.password}`,
    });
    await startArr('sonarr', { folders: [] });
    await startArr('lidarr', {
      onWrite: (_method, path) =>
        path.startsWith('config/host')
          ? { status: 400, body: [{ errorMessage: 'Password is too short' }] }
          : undefined,
    });
    const run = runOf(['nzbget', 'radarr', 'sonarr', 'lidarr']);
    await setUpNewApps(run, quick);
    assert.deepEqual(summary(run), [
      ['nzbget', 'ready'],
      ['radarr', 'ready', 'download_app'],
      ['sonarr', 'failed', 'root_folder', 'connect'],
      ['lidarr', 'failed', 'login'],
    ]);
    assert.deepEqual(run.apps[1].notes, [
      { code: 'download_app', detail: 'Unable to connect with [password]' },
    ]);
    assert.equal(run.apps[3].notes?.[0].detail, 'Password is too short');
    // Without a login of its own nothing else is set up in it
    assert.deepEqual(arrs.lidarr.options.rootFolders, []);
  });

  it('tries the published NZBGet login only on the one it installed', async () => {
    await startNzbget({ password: 'somebody else' });
    await startArr('radarr');
    const run = runOf(['nzbget', 'radarr']);
    await setUpNewApps(run, quick);
    assert.deepEqual(summary(run), [
      ['nzbget', 'failed', 'login'],
      ['radarr', 'ready', 'no_download_app'],
    ]);
    assert.equal(nzbget.options.password, 'somebody else');
    assert.equal(optionOf('MainDir'), '/downloads');

    // Not started by this run: it is not even looked at
    await startNzbget();
    const other = runOf(['nzbget', 'radarr'], {
      apps: [
        { kind: 'nzbget', state: 'failed', reason: 'create' },
        { kind: 'radarr', state: 'started' },
      ],
    });
    await setUpNewApps(other, quick);
    assert.equal(nzbget.calls.length, 0);
    assert.equal(other.apps[0].reason, 'create');
  });
});

describe('beside a stack that was there', () => {
  const entry = (
    kind: InstallKind,
    label: string,
    extra: Partial<DiscoveredEntry['app']>
  ): DiscoveredEntry => ({
    id: `old-${kind}`,
    name: label,
    ownName: label,
    app: {
      kind,
      family: kind === 'nzbget' ? 'nzbget' : 'servarr',
      label,
      url: urls[kind],
      urlBase: '',
      access: 'key_found',
      addresses: ['127.0.0.1'],
      ...extra,
    },
  });
  const oldNzbget = (folder: string): Partial<FakeNzbgetOptions> => ({
    username: 'me',
    password: 'mine',
    config: [
      { Name: 'MainDir', Value: '/data/usenet' },
      { Name: 'DestDir', Value: folder },
      { Name: 'Category1.Name', Value: 'Movies' },
    ],
  });

  it('links the new app to the old Prowlarr and NZBGet', async () => {
    await startNzbget(oldNzbget('${MainDir}/complete'));
    await startArr('prowlarr');
    await startArr('radarr', { otherFolders: ['/data/usenet/complete'] });
    const before = JSON.stringify(nzbget.options);
    const run = runOf(['radarr'], {
      existing: {
        entries: [
          entry('prowlarr', 'Prowlarr', {
            apiKey: KEYS.prowlarr,
            apiVersion: 'v1',
          }),
          entry('nzbget', 'NZBGet', {
            login: { username: 'me', password: 'mine' },
          }),
        ],
        items: [],
      },
    });
    await setUpNewApps(run, quick);

    assert.deepEqual(summary(run), [['radarr', 'ready']]);
    assert.equal(arrs.prowlarr.options.applications?.length, 1);
    const [client] = arrs.radarr.options.downloadClients ?? [];
    assert.equal(fieldOf(client, 'movieCategory'), 'Movies');
    assert.equal(fieldOf(client, 'username'), 'me');
    // What was there is not set up again
    assert.equal(arrs.prowlarr.options.host, undefined);
    assert.equal(JSON.stringify(nzbget.options), before);
  });

  it('leaves the download app to the owner when the folders may differ', async () => {
    await startNzbget(oldNzbget('/data/usenet/complete'));
    await startArr('radarr');
    const run = runOf(['radarr'], {
      existing: {
        entries: [
          entry('nzbget', 'NZBGet', {
            login: { username: 'me', password: 'mine' },
          }),
        ],
        items: [],
      },
    });
    await setUpNewApps(run, quick);
    assert.deepEqual(summary(run), [['radarr', 'ready', 'no_download_app']]);
    assert.deepEqual(arrs.radarr.options.downloadClients, []);
  });

  it('links an old app to the new Prowlarr, and does what was ticked', async () => {
    await startNzbget();
    await startArr('prowlarr');
    await startArr('sonarr', {
      rootFolders: [{ id: 1, path: '/tv' }],
      host: undefined,
    });
    const sonarr = entry('sonarr', 'Sonarr', {
      apiKey: KEYS.sonarr,
      apiVersion: 'v3',
    });
    const run = runOf(['prowlarr', 'nzbget'], {
      existing: {
        entries: [sonarr],
        items: [{ kind: 'connect', appId: sonarr.id }],
      },
    });
    await setUpNewApps(run, quick);
    assert.deepEqual(summary(run), [
      ['prowlarr', 'ready'],
      ['nzbget', 'ready', 'other_apps'],
    ]);
    assert.equal(run.apps[1].notes?.[0].detail, 'Sonarr');
    assert.equal(arrs.prowlarr.options.applications?.length, 1);
    assert.equal(getSettings().sonarr[0].activeDirectory, '/tv');
    assert.deepEqual(arrs.sonarr.options.downloadClients, []);
    assert.equal(arrs.sonarr.options.host, undefined);
  });
});
