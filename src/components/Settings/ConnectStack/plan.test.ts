import type { StackApplyStep } from '@server/lib/stack/apply';
import type { StackAppKind } from '@server/lib/stack/apps';
import type { CheckItem, StackCheck } from '@server/lib/stack/checks';
import type { DiscoveredApp } from '@server/lib/stack/discovery';
import type { ArrInspection } from '@server/lib/stack/inspect';
import { profileInUse, suggestDefaults } from '@server/lib/stack/suggest';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppChoice, StackExtra } from './plan';
import {
  againOf,
  browserUrl,
  canTake4kToo,
  destinationsOf,
  extrasOf,
  inOrder,
  isTicked,
  itemsOf,
  missingOf,
  statusOf,
  undoneExtras,
  with4kToo,
} from './plan';

const app = (
  kind: StackAppKind,
  state: DiscoveredApp['state'] = 'ready',
  more: Partial<DiscoveredApp> = {}
): DiscoveredApp => ({
  id: `${kind}-1`,
  kind,
  label: kind,
  name: kind,
  family: 'servarr',
  url: `http://${kind}:1234`,
  state,
  foundBy: ['name'],
  reachable: true,
  ...more,
});

const inspection = (
  kind: StackAppKind,
  {
    rootFolders = [{ id: 1, path: '/data', accessible: true, freeSpace: 1 }],
    qualityProfiles = [
      { id: 1, name: 'Any' },
      { id: 4, name: 'HD-1080p' },
      { id: 5, name: 'Ultra-HD' },
    ],
    metadataProfiles = [{ id: 7, name: 'Standard' }],
    instanceName = undefined,
    fourK = undefined,
  }: Partial<ArrInspection> = {}
): ArrInspection => ({
  kind,
  appName: kind,
  urlBase: '',
  rootFolders,
  qualityProfiles,
  metadataProfiles,
  tags: [],
  downloadClients: [],
  health: [],
  ...(fourK && { fourK }),
  suggested: suggestDefaults(
    kind,
    instanceName,
    rootFolders,
    qualityProfiles,
    metadataProfiles,
    fourK
  ),
});

const books = () =>
  inspection('talearr', {
    rootFolders: [
      {
        id: 1,
        path: '/books',
        accessible: true,
        freeSpace: 1,
        folderType: 2,
      },
      {
        id: 2,
        path: '/audiobooks',
        accessible: true,
        freeSpace: 1,
        folderType: 1,
      },
    ],
    qualityProfiles: [
      { id: 1, name: 'eBook', profileType: 'ebook' },
      { id: 2, name: 'Spoken', profileType: 'audiobook' },
    ],
  });

const check = (
  kind: StackCheck['kind'],
  state: StackCheck['state'],
  more: Partial<StackCheck> = {}
): StackCheck => ({ id: kind, kind, state, items: [], notes: [], ...more });

const about = (kind: StackAppKind) => ({
  kind,
  name: kind,
  appId: `${kind}-1`,
});

const link = (kind: StackAppKind, value: string): CheckItem => ({
  key: `arr:${kind}`,
  label: kind,
  ok: value === 'fullSync',
  value,
  appId: `${kind}-1`,
});

const byKind = (extras: StackExtra[], kind: StackExtra['kind']) => {
  const extra = extras.find((entry) => entry.kind === kind);
  assert.ok(extra, `no extra ${kind}`);
  return extra;
};

describe('destinationsOf', () => {
  it('uses the suggestion until something else is picked', () => {
    const sonarr = inspection('sonarr');

    assert.deepEqual(destinationsOf(sonarr), [
      { what: 'series', folder: '/data', profile: 'HD-1080p' },
    ]);
    assert.deepEqual(
      destinationsOf(sonarr, { rootFolder: '/other', profileId: 1 }),
      [{ what: 'series', folder: '/other', profile: 'Any' }]
    );
  });

  it('changes the suggested quality with the 4K switch', () => {
    const radarr = inspection('radarr');

    assert.equal(profileInUse(radarr), 4);
    assert.equal(profileInUse(radarr, { is4k: true }), 5);
    assert.equal(profileInUse(radarr, { is4k: true, profileId: 1 }), 1);
    assert.deepEqual(destinationsOf(radarr, { is4k: true }), [
      { what: 'movies4k', folder: '/data', profile: 'Ultra-HD' },
    ]);
  });

  it('sends 4K to the same server when that is set up for it', () => {
    const profiles = [
      { id: 1, name: 'Any' },
      { id: 5, name: 'Ultra-HD' },
    ];
    const both = (profileId: number, folder?: string) =>
      inspection('radarr', {
        fourK: { profileId, folder, profiles, hdProfileIds: [4] },
      });
    const hd = { what: 'movies', folder: '/data', profile: 'HD-1080p' };
    const uhd = { what: 'movies4k', folder: '/data', profile: 'Ultra-HD' };

    assert.deepEqual(destinationsOf(both(5)), [hd, uhd]);
    assert.deepEqual(destinationsOf(both(5, '/4k')), [
      hd,
      { ...uhd, folder: '/4k' },
    ]);
    // Turned off, or a 4K server after all
    assert.deepEqual(destinationsOf(both(5), { fourKProfileId: null }), [hd]);
    assert.deepEqual(destinationsOf(both(5), { is4k: true }), [uhd]);
    // Not set up in the app: off until somebody turns it on
    assert.deepEqual(destinationsOf(both(0)), [hd]);
    assert.deepEqual(destinationsOf(both(0), with4kToo(both(0), {}, true)), [
      hd,
      uhd,
    ]);
    // An HD profile that takes 4K too rules it out
    assert.deepEqual(destinationsOf(both(5), { profileId: 1 }), [
      { ...hd, profile: 'Any' },
    ]);
    assert.deepEqual(with4kToo(both(5), { profileId: 1 }, true), {
      profileId: 4,
      fourKProfileId: 5,
    });
    assert.equal(canTake4kToo(both(5)), true);
    assert.equal(canTake4kToo(inspection('radarr')), false);
  });

  it('has one for each format of a book server, without the ones turned off', () => {
    assert.deepEqual(destinationsOf(books()), [
      { what: 'ebooks', folder: '/books', profile: 'eBook' },
      { what: 'audiobooks', folder: '/audiobooks', profile: 'Spoken' },
    ]);
    assert.deepEqual(
      destinationsOf(books(), { rootFolder: null }).map(({ what }) => what),
      ['audiobooks']
    );
  });

  it('is empty for an app with no folder', () => {
    assert.deepEqual(
      destinationsOf(inspection('lidarr', { rootFolders: [] })),
      []
    );
  });
});

describe('statusOf', () => {
  it('says what happens to an app', () => {
    const arr = inspection('sonarr');

    assert.equal(statusOf(app('sonarr', 'connected')), 'connected');
    assert.equal(
      statusOf(app('sonarr', 'connected', { reachable: false })),
      'silent'
    );
    assert.equal(statusOf(app('sonarr', 'needs_key')), 'needs_key');
    assert.equal(statusOf(app('sonarr')), 'reading');
    assert.equal(statusOf(app('sonarr'), { arr }), 'will_connect');
    assert.equal(
      statusOf(app('sonarr'), { arr }, { leaveOut: true }),
      'left_out'
    );
    assert.equal(
      statusOf(app('sonarr'), {
        arr: inspection('sonarr', { rootFolders: [] }),
      }),
      'no_folder'
    );
    assert.equal(statusOf(app('sonarr'), { problem: 'No answer.' }), 'problem');
  });

  it('counts a book server with both formats off as left out', () => {
    assert.equal(
      statusOf(
        app('talearr'),
        { arr: books() },
        { rootFolder: null, audiobookRootFolder: null }
      ),
      'left_out'
    );
  });

  it('has a state for the apps that take no requests', () => {
    assert.equal(statusOf(app('prowlarr')), 'ready');
    assert.equal(statusOf(app('nzbget', 'needs_login')), 'needs_password');
    assert.equal(statusOf(app('nzbget')), 'ready');
    assert.equal(statusOf(app('sabnzbd', 'open')), 'found');
    assert.equal(statusOf(app('cleanuparr', 'needs_key')), 'found');
  });
});

describe('extrasOf', () => {
  const apps = [app('sonarr'), app('lidarr'), app('prowlarr'), app('nzbget')];
  const nzbget = { app: about('nzbget') };

  it('ticks what is missing, and not what somebody turned off', () => {
    const extras = extrasOf(
      apps,
      [
        check('failedDownloadHandling', 'off', { app: about('sonarr') }),
        check('failedDownloadHandling', 'on', { app: about('lidarr') }),
        check('nzbgetFakeDetector', 'off', {
          ...nzbget,
          reason: 'not_installed',
          items: [{ key: 'installed', ok: false, value: '3.4' }],
        }),
        check('nzbgetFileNames', 'partial', {
          ...nzbget,
          items: [
            { key: 'ParRename', ok: true },
            { key: 'DirectRename', ok: false },
          ],
        }),
        check('cleanuparr', 'unknown'),
        check('prowlarrSync', 'partial', {
          app: about('prowlarr'),
          items: [link('sonarr', 'addOnly'), link('lidarr', 'not_linked')],
        }),
        check('nobookendsDirectory', 'off'),
      ],
      { 'prowlarr-1': { indexers: { total: 12, enabled: 12 } } }
    );

    assert.deepEqual(
      extras.map((extra) => [extra.kind, extra.apps, isTicked(extra, {})]),
      [
        ['prowlarrLink', ['lidarr'], true],
        ['nzbgetFakeDetector', ['nzbget'], true],
        ['nzbgetFileNames', ['nzbget'], true],
        ['failedDownloadHandling', ['sonarr'], false],
        ['prowlarrFullSync', ['sonarr'], false],
        ['nobookendsDirectory', [], false],
      ]
    );
    assert.equal(byKind(extras, 'prowlarrLink').indexers, 12);
    assert.equal(byKind(extras, 'nzbgetFakeDetector').version, '3.4');
    assert.deepEqual(byKind(extras, 'nzbgetFileNames').options, [
      'DirectRename',
    ]);
    assert.deepEqual(byKind(extras, 'prowlarrFullSync').items, [
      { kind: 'prowlarrFullSync', appId: 'prowlarr-1', targetId: 'sonarr-1' },
    ]);
  });

  it('does not tick NZBGet settings somebody turned off', () => {
    const extras = extrasOf(apps, [
      check('nzbgetFakeDetector', 'off', { ...nzbget, reason: 'not_enabled' }),
      check('nzbgetFileNames', 'partial', {
        ...nzbget,
        items: [
          { key: 'ParRename', ok: false },
          { key: 'DirectRename', ok: false },
        ],
      }),
    ]);

    assert.deepEqual(
      extras.map((extra) => isTicked(extra, {})),
      [false, false]
    );
    assert.equal(byKind(extras, 'nzbgetFakeDetector').installed, true);
  });

  it('says how the apps without full sync are linked today', () => {
    const syncOf = (...items: CheckItem[]) =>
      byKind(
        extrasOf(apps, [
          check('prowlarrSync', 'partial', { app: about('prowlarr'), items }),
        ]),
        'prowlarrFullSync'
      ).sync;

    assert.equal(syncOf(link('sonarr', 'addOnly')), 'addOnly');
    assert.equal(syncOf(link('sonarr', 'disabled')), 'disabled');
    assert.equal(
      syncOf(link('sonarr', 'addOnly'), link('lidarr', 'disabled')),
      'mixed'
    );
  });

  it('offers nothing that is on already', () => {
    assert.deepEqual(
      extrasOf(apps, [
        check('failedDownloadHandling', 'on', { app: about('sonarr') }),
        check('nzbgetFakeDetector', 'on', nzbget),
        check('nzbgetFileNames', 'on', nzbget),
        check('prowlarrSync', 'on', {
          app: about('prowlarr'),
          items: [link('sonarr', 'fullSync')],
        }),
        check('nobookendsDirectory', 'not_applicable'),
      ]),
      []
    );
  });

  it('says what an extra waits for, and does not let it be ticked', () => {
    const extras = extrasOf(apps, [
      check('nzbgetFakeDetector', 'unknown', {
        ...nzbget,
        reason: 'login_needed',
      }),
      check('nzbgetFileNames', 'unknown', {
        ...nzbget,
        reason: 'login_needed',
      }),
      check('prowlarrSync', 'unknown', {
        app: about('prowlarr'),
        reason: 'key_needed',
      }),
      check('nobookendsDirectory', 'off', {
        notes: ['application_url_missing'],
      }),
    ]);

    assert.deepEqual(
      extras.map((extra) => [extra.kind, extra.blocked]),
      [
        ['prowlarrLink', 'prowlarr_key'],
        ['nzbgetFakeDetector', 'nzbget_password'],
        ['nzbgetFileNames', 'nzbget_password'],
        ['nobookendsDirectory', 'application_url'],
      ]
    );
    for (const extra of extras) {
      assert.equal(isTicked(extra, { [extra.kind]: true }), false);
    }
  });

  it('does not ask for a password to do again what was done here', () => {
    const url = 'http://nzbget:6789';
    const nzbget = { app: { ...about('nzbget'), url } };
    const locked = [
      check('nzbgetFakeDetector', 'unknown', {
        ...nzbget,
        reason: 'login_needed',
      }),
      check('nzbgetFileNames', 'unknown', {
        ...nzbget,
        reason: 'login_needed',
      }),
    ];
    const kinds = (...changes: ReturnType<typeof change>[]) =>
      extrasOf(apps, locked, {}, {}, changes).map(({ kind }) => kind);
    const change = (state: 'applied' | 'undone' | 'pending', at = url) => ({
      kind: 'nzbgetFakeDetector' as const,
      state,
      app: { kind: 'nzbget' as const, name: 'NZBGet', url: at },
    });

    assert.deepEqual(kinds(change('applied')), ['nzbgetFileNames']);
    // Only the newest one counts, and only for the same NZBGet
    const both = ['nzbgetFakeDetector', 'nzbgetFileNames'];
    assert.deepEqual(kinds(change('undone'), change('applied')), both);
    assert.deepEqual(kinds(change('pending')), both);
    assert.deepEqual(kinds(change('applied', 'http://other:1')), both);
    // What NZBGet itself says goes first
    assert.deepEqual(
      extrasOf(apps, [check('nzbgetFakeDetector', 'off', nzbget)], {}, {}, [
        change('applied'),
      ]).length,
      1
    );
  });

  it('says why FakeDetector cannot be turned on', () => {
    const blocked = (reason: string, state: StackCheck['state']) =>
      extrasOf(apps, [
        check('nzbgetFakeDetector', state, { ...nzbget, reason }),
      ])[0]?.blocked;

    assert.equal(blocked('not_runnable', 'off'), 'not_runnable');
    assert.equal(blocked('nzbget_too_old', 'unknown'), 'nzbget_too_old');
    // Its row says that it does not answer
    assert.equal(blocked('unreachable', 'unknown'), undefined);
  });

  it('leaves an app that was left out alone', () => {
    const extras = extrasOf(
      apps,
      [
        check('failedDownloadHandling', 'off', { app: about('sonarr') }),
        check('prowlarrSync', 'off', {
          app: about('prowlarr'),
          items: [link('sonarr', 'not_linked'), link('lidarr', 'not_linked')],
        }),
      ],
      {},
      { 'sonarr-1': { leaveOut: true } }
    );

    assert.deepEqual(
      extras.map((extra) => [extra.kind, extra.apps]),
      [['prowlarrLink', ['lidarr']]]
    );
  });
});

describe('itemsOf', () => {
  it('sends the apps to connect with what was picked, then the extras', () => {
    const apps = [
      app('sonarr'),
      app('radarr'),
      app('lidarr'),
      app('talearr', 'needs_key'),
      app('prowlarr'),
    ];
    const details = {
      'sonarr-1': { arr: inspection('sonarr') },
      'radarr-1': { arr: inspection('radarr') },
      'lidarr-1': { arr: inspection('lidarr') },
    };
    const choices: Record<string, AppChoice> = {
      'radarr-1': { is4k: true, leaveOut: false },
      'lidarr-1': { leaveOut: true },
    };
    const extras = extrasOf(
      apps,
      [
        check('prowlarrSync', 'off', {
          app: about('prowlarr'),
          items: [link('sonarr', 'not_linked')],
        }),
      ],
      details,
      choices
    );

    assert.deepEqual(itemsOf(apps, details, choices, extras), [
      { kind: 'connect', appId: 'sonarr-1' },
      { kind: 'connect', appId: 'radarr-1', choices: { is4k: true } },
      { kind: 'prowlarrLink', appId: 'prowlarr-1', targetId: 'sonarr-1' },
    ]);
    assert.deepEqual(itemsOf([], {}, {}, []), []);
  });
});

describe('missingOf', () => {
  it('asks for one book server and one download client', () => {
    assert.deepEqual(
      missingOf([app('sonarr'), app('chaptarr'), app('sabnzbd')]),
      ['radarr', 'lidarr', 'prowlarr', 'cleanuparr']
    );
    assert.deepEqual(missingOf([app('sonarr'), app('radarr')]), [
      'lidarr',
      'prowlarr',
      'talearr',
      'nzbget',
      'sabnzbd',
      'cleanuparr',
    ]);
  });
});

describe('undoneExtras', () => {
  it('takes the tick off what was undone last', () => {
    assert.deepEqual(
      undoneExtras([
        { kind: 'nzbgetFakeDetector', state: 'undone' },
        { kind: 'nzbgetFileNames', state: 'applied' },
        { kind: 'nzbgetFileNames', state: 'undone' },
        { kind: 'nzbgetFakeDetector', state: 'applied' },
        { kind: 'connect', state: 'undone' },
      ]),
      { nzbgetFakeDetector: false }
    );
  });
});

describe('againOf', () => {
  const about = (kind: StackAppKind) => ({
    kind,
    name: kind,
    url: `http://${kind}:1234`,
  });
  const failed = (
    kind: StackApplyStep['kind'],
    of?: StackAppKind,
    target?: StackAppKind
  ): StackApplyStep => ({
    kind,
    state: 'failed',
    // Ids of the search the run was made from
    appId: of && `${of}-7`,
    targetId: target && `${target}-8`,
    app: of && about(of),
    target: target && about(target),
  });

  it('finds the apps again by their address', () => {
    assert.deepEqual(
      againOf(
        [
          failed('prowlarrLink', 'prowlarr', 'lidarr'),
          failed('nobookendsDirectory'),
        ],
        [app('prowlarr'), app('lidarr', 'connected')],
        { 'lidarr-1': { rootFolder: '/music' } }
      ),
      [
        { kind: 'prowlarrLink', appId: 'prowlarr-1', targetId: 'lidarr-1' },
        { kind: 'nobookendsDirectory' },
      ]
    );
  });

  it('keeps what was picked for an app that could not be connected', () => {
    assert.deepEqual(
      againOf([failed('connect', 'sonarr')], [app('sonarr')], {
        'sonarr-1': { rootFolder: '/anime', leaveOut: false },
      }),
      [
        {
          kind: 'connect',
          appId: 'sonarr-1',
          choices: { rootFolder: '/anime' },
        },
      ]
    );
  });

  it('has nothing to send when an app is gone or needs its key first', () => {
    const steps = [failed('prowlarrLink', 'prowlarr', 'lidarr')];

    assert.equal(againOf(steps, [app('prowlarr')], {}), undefined);
    assert.equal(
      againOf(steps, [app('prowlarr'), app('lidarr', 'needs_key')], {}),
      undefined
    );
  });
});

describe('inOrder', () => {
  it('lists what has to be connected first, then what is', () => {
    const list = [
      app('radarr', 'connected'),
      app('nzbget', 'needs_login'),
      app('radarr'),
      app('sonarr'),
      app('prowlarr'),
      app('talearr', 'needs_key'),
    ];
    assert.deepEqual(
      inOrder(list).map(({ kind }) => kind),
      ['sonarr', 'radarr', 'talearr', 'radarr', 'prowlarr', 'nzbget']
    );
  });
});

describe('browserUrl', () => {
  it('leaves an address a browser can use alone', () => {
    assert.equal(
      browserUrl('http://192.168.1.10:8686', 'requests.example.com'),
      'http://192.168.1.10:8686'
    );
    assert.equal(
      browserUrl('https://sonarr.example.com/sonarr', '192.168.1.10'),
      'https://sonarr.example.com/sonarr'
    );
  });

  it('swaps a name only Allseerr knows for the machine it was opened at', () => {
    assert.equal(
      browserUrl('http://talearr:8789/books', '192.168.1.10'),
      'http://192.168.1.10:8789/books'
    );
    assert.equal(
      browserUrl('http://127.0.0.1:8989', 'tower.local'),
      'http://tower.local:8989'
    );
  });

  it('has none when Allseerr was opened by a public address', () => {
    assert.equal(
      browserUrl('http://talearr:8789', 'requests.example.com'),
      undefined
    );
    assert.equal(browserUrl('not an address', 'localhost'), undefined);
  });
});
