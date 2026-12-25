import assert from 'node:assert/strict';
import { connect, isIP } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { DockerContainerSummary } from '@server/api/docker';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import type {
  StackAppDefinition,
  StackAppFamily,
  StackAppKind,
} from '@server/lib/stack/apps';
import {
  clearStackChanges,
  recordStackChange,
} from '@server/lib/stack/changes';
import {
  clearDiscoverySessions,
  discoverStack,
  getDiscoveredApp,
} from '@server/lib/stack/discovery';
import type { HostLookup } from '@server/lib/stack/network';
import {
  startFakeArr,
  startFakeCleanuparr,
  startFakeNzbget,
  startFakeSabnzbd,
} from '@server/test/fakeStack';

const portOf = (url: string): number => Number(new URL(url).port);

const definition = (
  kind: StackAppKind,
  family: StackAppFamily,
  port: number,
  names: string[] = []
): StackAppDefinition => ({
  kind,
  label: kind.charAt(0).toUpperCase() + kind.slice(1),
  family,
  port,
  names,
  apiVersion:
    family !== 'servarr'
      ? undefined
      : kind === 'sonarr' || kind === 'radarr'
        ? 'v3'
        : 'v1',
});

/** A lookup where only `names` exist, all on this machine */
const localNames =
  (names: string[]): HostLookup =>
  async (host) =>
    isIP(host) ? [host] : names.includes(host) ? ['127.0.0.1'] : [];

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
/** Starts a stand-in that is closed after the test */
const started = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>
): Promise<T> => {
  const app = await starting;
  closers.push(() => app.close());
  return app;
};

/** A port nothing listens on */
const closedPort = async (): Promise<number> => {
  const app = await startFakeSabnzbd();
  await app.close();
  return portOf(app.url);
};

describe('discoverStack', () => {
  beforeEach(() => {
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
    clearDiscoverySessions();
  });

  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  it('keeps the first listed name when a later one answers first', async () => {
    const sonarr = await started(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'sonarr-secret-key-9876',
        version: '4.0.17.2952',
      })
    );
    const port = portOf(sonarr.url);
    // Two spellings of one name, so two candidates for the one app. The
    // first is held back, so the second answers first.
    const names = ['localhost', 'Localhost'];
    let lookups = 0;
    const firstLookupSlow: HostLookup = async (host) => {
      if (lookups++ === 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      return isIP(host) ? [host] : host === 'localhost' ? ['127.0.0.1'] : [];
    };

    const result = await discoverStack({
      catalog: [definition('sonarr', 'servarr', port, names)],
      lookup: firstLookupSlow,
      hosts: [],
      docker: null,
    });

    assert.strictEqual(result.apps.length, 1);
    assert.strictEqual(result.apps[0].url, `http://localhost:${port}`);
    assert.deepStrictEqual(result.searched.names, names);
  });

  it('reaches a name at the address that was checked', async () => {
    const sonarr = await started(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'sonarr-secret-key-9876',
        downloadClients: [],
      })
    );
    const port = portOf(sonarr.url);
    const catalog = [definition('sonarr', 'servarr', port, ['localhost'])];

    // The stand-in listens on 127.0.0.1 only. Told that the name stands for
    // ::1, the search connects there and nowhere else, so it finds nothing,
    // although the system would also have tried 127.0.0.1.
    const elsewhere = await discoverStack({
      catalog,
      lookup: async (host) => (isIP(host) ? [host] : ['::1']),
      hosts: [],
      docker: null,
    });
    assert.deepStrictEqual(elsewhere.apps, []);
    assert.strictEqual(sonarr.calls.length, 0);

    const result = await discoverStack({
      catalog,
      lookup: localNames(['localhost']),
      hosts: [],
      docker: null,
    });
    assert.strictEqual(result.apps.length, 1);
    assert.strictEqual(result.apps[0].state, 'ready');
    // Kept on the server with the app, for the calls that carry its key
    assert.deepStrictEqual(
      getDiscoveredApp(result.id, result.apps[0].id)?.addresses,
      ['127.0.0.1']
    );
    assert.ok(
      sonarr.calls.some((call) => call.path === '/api/v3/downloadclient')
    );
    assert.ok(!JSON.stringify(result).includes('addresses'));
  });

  it('does not probe a name that also stands for a public address', async () => {
    const sonarr = await started(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'sonarr-key' })
    );
    const port = portOf(sonarr.url);

    const result = await discoverStack({
      catalog: [definition('sonarr', 'servarr', port, ['localhost'])],
      // One local address and one public one: refused whole
      lookup: async (host) =>
        isIP(host) ? [host] : ['127.0.0.1', '93.184.216.34'],
      hosts: [],
      docker: null,
    });

    assert.deepStrictEqual(result.apps, []);
    assert.strictEqual(sonarr.calls.length, 0);
  });

  it('finds an app by its container name and keeps the key to itself', async () => {
    const sonarr = await started(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'sonarr-secret-key-9876',
        version: '4.0.17.2952',
      })
    );
    const port = portOf(sonarr.url);

    const result = await discoverStack({
      catalog: [definition('sonarr', 'servarr', port, ['localhost'])],
      lookup: localNames(['localhost']),
      hosts: ['127.0.0.1'],
      docker: null,
    });

    assert.strictEqual(result.apps.length, 1);
    const [app] = result.apps;
    // Found by name and on the host: one app, and the name is kept
    assert.strictEqual(app.url, `http://localhost:${port}`);
    assert.deepStrictEqual([...app.foundBy].sort(), ['host', 'name']);
    assert.strictEqual(app.kind, 'sonarr');
    assert.strictEqual(app.version, '4.0.17.2952');
    assert.strictEqual(app.state, 'ready');
    assert.strictEqual(app.keySource, 'app');
    assert.strictEqual(app.keyHint, '9876');
    assert.strictEqual(app.reachable, true);

    assert.ok(
      !JSON.stringify(result).includes('sonarr-secret-key-9876'),
      'the key is not in the answer'
    );
    assert.strictEqual(
      getDiscoveredApp(result.id, app.id)?.apiKey,
      'sonarr-secret-key-9876'
    );

    assert.deepStrictEqual(result.searched, {
      docker: 'not_mounted',
      names: ['localhost'],
      hosts: ['127.0.0.1'],
      ports: [port],
    });
  });

  it('says which apps need a key or a login', async () => {
    const radarr = await started(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'radarr-key',
        auth: 'required',
      })
    );
    const nzbget = await started(
      startFakeNzbget({ username: 'nzbget', password: 'secret' })
    );
    const sabnzbd = await started(startFakeSabnzbd());
    const cleanuparr = await started(
      startFakeCleanuparr({ apiKey: 'clean-key' })
    );
    const open = await started(
      startFakeCleanuparr({ apiKey: 'other-key', bypass: true })
    );

    const result = await discoverStack({
      catalog: [
        definition('radarr', 'servarr', portOf(radarr.url)),
        definition('nzbget', 'nzbget', portOf(nzbget.url)),
        definition('sabnzbd', 'sabnzbd', portOf(sabnzbd.url)),
        definition('cleanuparr', 'cleanuparr', portOf(cleanuparr.url)),
      ],
      lookup: localNames([]),
      hosts: ['127.0.0.1'],
      addresses: [open.url],
      docker: null,
    });

    const states = Object.fromEntries(
      result.apps.map((app) => [app.url, `${app.kind}:${app.state}`])
    );
    assert.deepStrictEqual(states, {
      [radarr.url]: 'radarr:needs_key',
      [nzbget.url]: 'nzbget:needs_login',
      [sabnzbd.url]: 'sabnzbd:needs_key',
      [cleanuparr.url]: 'cleanuparr:needs_key',
      [open.url]: 'cleanuparr:open',
    });
    assert.ok(result.apps.every((app) => app.keyHint === undefined));
  });

  it('finds an app it installed on a port of its own', async () => {
    const prowlarr = await started(
      startFakeArr({
        app: 'Prowlarr',
        apiVersion: 'v1',
        apiKey: 'prowlarr-key',
        auth: 'required',
      })
    );
    const installed = (url: string) =>
      recordStackChange({
        kind: 'install',
        app: { kind: 'prowlarr', name: 'Prowlarr', url },
        values: [],
        undo: { type: 'none' },
      });
    const search = () =>
      discoverStack({
        catalog: [definition('prowlarr', 'servarr', 9)],
        lookup: localNames([]),
        hosts: ['127.0.0.1'],
        docker: null,
      });

    assert.deepStrictEqual((await search()).apps, []);
    try {
      // One that is gone since, and one outside the local network
      await installed(`http://127.0.0.1:${await closedPort()}`);
      await installed('http://203.0.113.7:9696');
      await installed(prowlarr.url);
      const { apps } = await search();
      assert.deepStrictEqual(
        apps.map(({ url, state }) => [url, state]),
        [[prowlarr.url, 'needs_key']]
      );
    } finally {
      await clearStackChanges();
    }
  });

  it('starts from the apps already saved, reachable or not', async () => {
    // Closed by the test itself, half way through
    const radarr = await startFakeArr({
      app: 'Radarr',
      apiVersion: 'v3',
      apiKey: 'saved-radarr-key',
      auth: 'required',
      version: '5.14.0.9383',
    });
    getSettings().radarr = [savedRadarr(radarr.url, 'saved-radarr-key')];
    const options = {
      catalog: [definition('radarr', 'servarr', portOf(radarr.url))],
      lookup: localNames([]),
      hosts: ['127.0.0.1'],
      docker: null,
    };

    let result;
    try {
      result = await discoverStack(options);
    } finally {
      await radarr.close();
    }

    assert.strictEqual(result.apps.length, 1);
    assert.deepStrictEqual(result.apps[0], {
      id: 'radarr-1',
      kind: 'radarr',
      label: 'Radarr',
      name: 'Radarr',
      family: 'servarr',
      url: radarr.url,
      version: '5.14.0.9383',
      instanceName: 'Radarr',
      state: 'connected',
      keySource: 'saved',
      keyHint: '-key',
      foundBy: ['saved'],
      saved: { service: 'radarr', name: 'Movies' },
      reachable: true,
    });

    const later = await discoverStack(options);

    assert.strictEqual(later.apps.length, 1);
    assert.strictEqual(later.apps[0].state, 'connected');
    assert.strictEqual(later.apps[0].reachable, false);
  });

  it('follows what connected apps know about the others', async () => {
    const elsewhere = await closedPort();
    const lidarr = await started(
      startFakeArr({
        app: 'Lidarr',
        apiVersion: 'v1',
        apiKey: 'lidarr-key',
        auth: 'required',
      })
    );
    const nzbget = await started(
      startFakeNzbget({ username: 'nzbget', password: 'secret' })
    );
    const prowlarr = await started(
      startFakeArr({
        app: 'Prowlarr',
        apiVersion: 'v1',
        apiKey: 'prowlarr-key',
        applications: [
          {
            id: 1,
            name: 'Lidarr',
            implementation: 'Lidarr',
            syncLevel: 'fullSync',
            fields: [
              { name: 'prowlarrUrl', value: 'http://prowlarr:9696' },
              { name: 'baseUrl', value: lidarr.url },
              { name: 'apiKey', value: 'lidarr-key' },
            ],
          },
        ],
      })
    );
    const sonarr = await started(
      startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'sonarr-key',
        downloadClients: [
          {
            id: 1,
            name: 'NZBGet',
            enable: true,
            protocol: 'usenet',
            implementation: 'Nzbget',
            removeFailedDownloads: true,
            removeCompletedDownloads: true,
            fields: [
              { name: 'host', value: '127.0.0.1' },
              { name: 'port', value: portOf(nzbget.url) },
              { name: 'useSsl', value: false },
              { name: 'username', value: 'nzbget' },
              { name: 'password', value: 'secret' },
            ],
          },
        ],
      })
    );

    const result = await discoverStack({
      // Lidarr and NZBGet are not on their usual ports here
      catalog: [
        definition('prowlarr', 'servarr', portOf(prowlarr.url)),
        definition('sonarr', 'servarr', portOf(sonarr.url)),
        definition('lidarr', 'servarr', elsewhere),
        definition('nzbget', 'nzbget', elsewhere),
      ],
      lookup: localNames([]),
      hosts: ['127.0.0.1'],
      docker: null,
    });

    const byKind = Object.fromEntries(
      result.apps.map((app) => [app.kind, app])
    );
    assert.deepStrictEqual(Object.keys(byKind).sort(), [
      'lidarr',
      'nzbget',
      'prowlarr',
      'sonarr',
    ]);
    assert.strictEqual(byKind.lidarr.url, lidarr.url);
    assert.deepStrictEqual(byKind.lidarr.foundBy, ['chain']);
    // Prowlarr knows where Lidarr is, never its key
    assert.strictEqual(byKind.lidarr.state, 'needs_key');
    assert.strictEqual(byKind.nzbget.url, nzbget.url);
    assert.deepStrictEqual(byKind.nzbget.foundBy, ['chain']);
    assert.strictEqual(byKind.nzbget.state, 'needs_login');
  });

  it('checks typed addresses, anywhere, and reports the ones it cannot read', async () => {
    const sonarr = await started(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'typed-key' })
    );
    const radarr = await started(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'second-key',
        urlBase: '/radarr',
      })
    );

    const result = await discoverStack({
      catalog: [definition('sonarr', 'servarr', portOf(sonarr.url))],
      lookup: localNames([]),
      // A bare host is tried on every known port; a full address as typed
      addresses: ['127.0.0.1', `${radarr.url}/radarr/`, 'ftp://nas', 'a b'],
      typedOnly: true,
      docker: null,
    });

    assert.deepStrictEqual(result.rejected, ['ftp://nas', 'a b']);
    assert.deepStrictEqual(
      result.apps.map((app) => [app.kind, app.url, app.foundBy]).sort(),
      [
        ['radarr', `${radarr.url}/radarr`, ['typed']],
        ['sonarr', sonarr.url, ['typed']],
      ]
    );
    // Nothing but the typed addresses was looked at
    assert.deepStrictEqual(result.searched.names, []);
    assert.deepStrictEqual(result.searched.hosts, []);
  });

  it('never probes a name that points outside the local network', async () => {
    const sonarr = await started(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'public-key' })
    );

    const result = await discoverStack({
      catalog: [
        definition('sonarr', 'servarr', portOf(sonarr.url), ['localhost']),
      ],
      // The name stands for a public address, and so does the host
      lookup: async (host) =>
        host === 'localhost' || host === 'public.example'
          ? ['127.0.0.1', '8.8.8.8']
          : [],
      hosts: ['public.example'],
      docker: null,
    });

    assert.deepStrictEqual(result.apps, []);
    assert.deepStrictEqual(result.searched.hosts, []);
    assert.strictEqual(sonarr.calls.length, 0);
  });

  it('keeps two instances of one kind apart', async () => {
    const hd = await started(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'radarr-hd-key',
        instanceName: 'Radarr',
      })
    );
    const uhd = await started(
      startFakeArr({
        app: 'Radarr',
        apiVersion: 'v3',
        apiKey: 'radarr-4k-key',
        instanceName: 'Radarr 4K',
      })
    );

    const result = await discoverStack({
      catalog: [definition('radarr', 'servarr', portOf(hd.url))],
      lookup: localNames([]),
      hosts: ['127.0.0.1'],
      addresses: [uhd.url],
      docker: null,
    });

    assert.deepStrictEqual(result.apps.map((app) => app.instanceName).sort(), [
      'Radarr',
      'Radarr 4K',
    ]);
    assert.deepStrictEqual(result.apps.map((app) => app.id).sort(), [
      'radarr-1',
      'radarr-2',
    ]);
  });

  describe('with Docker', () => {
    const container = (
      privatePort: number,
      publicPort: number
    ): DockerContainerSummary => ({
      Id: 'abc123',
      Names: ['/my-tv'],
      Image: 'lscr.io/linuxserver/sonarr:latest',
      State: 'running',
      Ports: [
        { PrivatePort: privatePort, PublicPort: publicPort, Type: 'tcp' },
      ],
      NetworkSettings: { Networks: { bridge: { IPAddress: '127.0.0.1' } } },
    });

    it('finds a container with its own name and a changed port', async () => {
      const usual = await closedPort();
      const sonarr = await started(
        startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'docker-key' })
      );
      const others: DockerContainerSummary[] = [
        { Id: 'other', Names: ['/postgres'], Image: 'postgres:17' },
      ];

      const result = await discoverStack({
        catalog: [definition('sonarr', 'servarr', usual, ['sonarr'])],
        // Neither "sonarr" nor "my-tv" resolves from here
        lookup: localNames([]),
        hosts: ['127.0.0.1'],
        docker: {
          socketState: async () => ({ state: 'ok' }),
          listContainers: async () => [
            ...others,
            container(usual, portOf(sonarr.url)),
          ],
        },
      });

      assert.strictEqual(result.searched.docker, 'used');
      assert.strictEqual(result.apps.length, 1);
      assert.strictEqual(result.apps[0].url, sonarr.url);
      assert.deepStrictEqual(result.apps[0].foundBy, ['docker']);
      assert.strictEqual(result.apps[0].state, 'ready');
    });

    it('prefers a published port to the address of the container', async () => {
      // One app seen twice: on its own address and on the host's port
      const inside = await started(
        startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'one-app' })
      );
      const published = await started(
        startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'one-app' })
      );

      const result = await discoverStack({
        catalog: [
          definition('sonarr', 'servarr', portOf(inside.url), ['sonarr']),
        ],
        lookup: localNames([]),
        hosts: ['127.0.0.1'],
        docker: {
          socketState: async () => ({ state: 'ok' }),
          listContainers: async () => [
            container(portOf(inside.url), portOf(published.url)),
          ],
        },
      });

      assert.strictEqual(result.apps.length, 1);
      assert.strictEqual(result.apps[0].url, published.url);
    });

    it('says why Docker was not used', async () => {
      const options = {
        catalog: [definition('sonarr', 'servarr', await closedPort())],
        lookup: localNames([]),
        hosts: ['127.0.0.1'],
      };
      let listed = 0;

      const noPermission = await discoverStack({
        ...options,
        docker: {
          socketState: async () => ({ state: 'no_permission' }),
          listContainers: async () => {
            listed++;
            return [];
          },
        },
      });
      assert.strictEqual(noPermission.searched.docker, 'no_permission');
      assert.strictEqual(listed, 0);

      const noAnswer = await discoverStack({
        ...options,
        docker: {
          socketState: async () => ({ state: 'ok' }),
          listContainers: async () => {
            throw new Error('Docker did not answer');
          },
        },
      });
      assert.strictEqual(noAnswer.searched.docker, 'no_answer');
      assert.deepStrictEqual(noAnswer.apps, []);
    });
  });

  describe('an app that is saved already', () => {
    // The name stands for another address than the saved one, as a
    // container name does next to the host's own address. The search
    // connects to the address the lookup gives, so it has to be one that
    // reaches the stand-in: 127.0.0.1 in its IPv6 spelling.
    const MAPPED_LOOPBACK = '::ffff:127.0.0.1';
    const elsewhere: HostLookup = async (host) =>
      isIP(host) ? [host] : host === 'localhost' ? [MAPPED_LOOPBACK] : [];
    /** False on a machine with no IPv6 sockets, where these cannot run */
    const reachesMappedLoopback = (port: number): Promise<boolean> =>
      new Promise((resolve) => {
        const socket = connect({ host: MAPPED_LOOPBACK, port });
        socket.once('connect', () => {
          socket.destroy();
          resolve(true);
        });
        socket.once('error', () => resolve(false));
      });
    const lockedRadarr = () =>
      started(
        startFakeArr({
          app: 'Radarr',
          apiVersion: 'v3',
          apiKey: 'saved-radarr-key',
          auth: 'required',
        })
      );

    it('is listed once when it is found again and wants a login', async (t) => {
      const radarr = await lockedRadarr();
      if (!(await reachesMappedLoopback(portOf(radarr.url)))) {
        return t.skip('this machine has no IPv6 sockets');
      }
      getSettings().radarr = [savedRadarr(radarr.url, 'saved-radarr-key')];

      const result = await discoverStack({
        catalog: [
          definition('radarr', 'servarr', portOf(radarr.url), ['localhost']),
        ],
        lookup: elsewhere,
        hosts: [],
        docker: null,
      });

      assert.strictEqual(result.apps.length, 1);
      assert.strictEqual(result.apps[0].url, radarr.url);
      assert.strictEqual(result.apps[0].state, 'connected');
      assert.deepStrictEqual(result.apps[0].foundBy, ['saved', 'name']);
    });

    it('is listed again when the admin typed the other address', async () => {
      const radarr = await lockedRadarr();
      getSettings().radarr = [savedRadarr(radarr.url, 'saved-radarr-key')];

      const result = await discoverStack({
        catalog: [definition('radarr', 'servarr', portOf(radarr.url))],
        lookup: elsewhere,
        hosts: [],
        addresses: [`localhost:${portOf(radarr.url)}`],
        docker: null,
      });

      assert.deepStrictEqual(
        result.apps.map((app) => [app.state, app.foundBy]),
        [
          ['connected', ['saved']],
          ['needs_key', ['typed']],
        ]
      );
    });

    it('is not mixed up with a find when its saved key stopped working', async (t) => {
      const radarr = await lockedRadarr();
      if (!(await reachesMappedLoopback(portOf(radarr.url)))) {
        return t.skip('this machine has no IPv6 sockets');
      }
      getSettings().radarr = [savedRadarr(radarr.url, 'an-old-key')];

      const result = await discoverStack({
        catalog: [
          definition('radarr', 'servarr', portOf(radarr.url), ['localhost']),
        ],
        lookup: elsewhere,
        hosts: [],
        docker: null,
      });

      assert.deepStrictEqual(
        result.apps.map((app) => [app.state, app.reachable, app.foundBy]),
        [
          ['connected', false, ['saved']],
          ['needs_key', true, ['name']],
        ]
      );
    });

    it('is known as saved when only its address is checked', async () => {
      const radarr = await lockedRadarr();
      getSettings().radarr = [savedRadarr(radarr.url, 'saved-radarr-key')];

      const result = await discoverStack({
        lookup: elsewhere,
        addresses: [radarr.url],
        typedOnly: true,
        docker: null,
      });

      assert.strictEqual(result.apps.length, 1);
      assert.strictEqual(result.apps[0].state, 'connected');
      assert.deepStrictEqual(result.apps[0].saved, {
        service: 'radarr',
        name: 'Movies',
      });
      assert.ok(!JSON.stringify(result).includes('saved-radarr-key'));
    });
  });

  it('keeps the search in use when other addresses are checked', async () => {
    const sonarr = await started(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'kept-key' })
    );
    const search = (typedOnly: boolean, address: string) =>
      discoverStack({
        catalog: [definition('sonarr', 'servarr', portOf(sonarr.url))],
        lookup: localNames([]),
        hosts: ['127.0.0.1'],
        addresses: [address],
        typedOnly,
        docker: null,
      });
    const inUse = await search(false, sonarr.url);
    const isKept = () => !!getDiscoveredApp(inUse.id, inUse.apps[0].id)?.apiKey;

    for (let mistyped = 0; mistyped < 6; mistyped++) {
      const nothing = await search(true, 'http://127.0.0.1:1');
      assert.strictEqual(nothing.apps.length, 0);
    }
    assert.ok(isKept());

    for (let found = 0; found < 6; found++) {
      await search(true, sonarr.url);
      await new Promise((resolve) => setTimeout(resolve, 2));
      assert.ok(isKept());
    }
  });

  it('forgets a discovery when asked to', async () => {
    const sonarr = await started(
      startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'gone-key' })
    );
    const result = await discoverStack({
      catalog: [definition('sonarr', 'servarr', portOf(sonarr.url))],
      lookup: localNames([]),
      hosts: ['127.0.0.1'],
      docker: null,
    });

    assert.ok(getDiscoveredApp(result.id, result.apps[0].id));
    assert.strictEqual(getDiscoveredApp('no-such-id', 'sonarr-1'), undefined);

    clearDiscoverySessions();
    assert.strictEqual(
      getDiscoveredApp(result.id, result.apps[0].id),
      undefined
    );
  });
});
