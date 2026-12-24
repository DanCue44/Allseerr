import assert from 'node:assert/strict';
import { isIP } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { MediaServerType } from '@server/constants/server';
import type { SonarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import type {
  StackAppDefinition,
  StackAppFamily,
  StackAppKind,
} from '@server/lib/stack/apps';
import type { DiscoveryResult } from '@server/lib/stack/discovery';
import { clearDiscoverySessions } from '@server/lib/stack/discovery';
import { createStackRoutes } from '@server/routes/settings/stack';
import {
  startFakeArr,
  startFakeCleanuparr,
  startFakeNzbget,
} from '@server/test/fakeStack';
import express from 'express';
import request from 'supertest';

const portOf = (url: string): number => Number(new URL(url).port);

const definition = (
  kind: StackAppKind,
  family: StackAppFamily,
  port: number
): StackAppDefinition => ({
  kind,
  label: kind.charAt(0).toUpperCase() + kind.slice(1),
  family,
  port,
  names: [kind],
  apiVersion:
    family !== 'servarr'
      ? undefined
      : kind === 'sonarr' || kind === 'radarr'
        ? 'v3'
        : 'v1',
});

/** The routes, looking only at this machine and at the given catalog */
const appWith = (
  catalog: StackAppDefinition[],
  docker: 'ok' | 'no_permission' | null = null
) => {
  const app = express();
  app.use(express.json());
  app.use(
    '/stack',
    createStackRoutes({
      discovery: {
        catalog,
        // No container name resolves here
        lookup: async (host) => (isIP(host) ? [host] : []),
        hosts: ['127.0.0.1'],
        docker: docker && {
          socketState: async () => ({ state: docker }),
          listContainers: async () => [],
        },
      },
    })
  );
  app.use(
    (
      err: { status?: number; message?: string },
      _req: express.Request,
      res: express.Response,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next: express.NextFunction
    ) => {
      res.status(err.status ?? 500).json({ message: err.message });
    }
  );
  return app;
};

const savedSonarr = (url: string, apiKey: string): SonarrSettings => ({
  id: 0,
  name: 'Series',
  hostname: '127.0.0.1',
  port: portOf(url),
  apiKey,
  useSsl: false,
  activeProfileId: 1,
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

const closers: (() => Promise<void>)[] = [];
/** Starts a stand-in that is closed after the test */
const started = async <T extends { close(): Promise<void> }>(
  starting: Promise<T>
): Promise<T> => {
  const app = await starting;
  closers.push(() => app.close());
  return app;
};

describe('stack routes', () => {
  beforeEach(() => {
    const settings = getSettings();
    settings.radarr = [];
    settings.sonarr = [];
    settings.lidarr = [];
    settings.chaptarr = [];
    settings.main.mediaServerType = MediaServerType.NOT_CONFIGURED;
    clearDiscoverySessions();
  });

  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });

  describe('GET /environment', () => {
    it('says what discovery can use, without any key', async () => {
      getSettings().sonarr = [
        savedSonarr('http://127.0.0.1:8989', 'saved-sonarr-key'),
      ];

      const res = await request(
        appWith([definition('sonarr', 'servarr', 8989)])
      ).get('/stack/environment');

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.body.docker, 'not_mounted');
      assert.strictEqual(typeof res.body.inContainer, 'boolean');
      assert.deepStrictEqual(res.body.connected, [
        { kind: 'sonarr', name: 'Series', url: 'http://127.0.0.1:8989' },
      ]);
      assert.deepStrictEqual(res.body.looksFor, [
        {
          kind: 'sonarr',
          label: 'Sonarr',
          port: 8989,
          names: ['sonarr', 'Sonarr'],
        },
      ]);
      assert.ok(!JSON.stringify(res.body).includes('saved-sonarr-key'));
    });

    it('says when the Docker socket is mounted or not readable', async () => {
      const mounted = await request(appWith([], 'ok')).get(
        '/stack/environment'
      );
      assert.strictEqual(mounted.body.docker, 'available');

      const refused = await request(appWith([], 'no_permission')).get(
        '/stack/environment'
      );
      assert.strictEqual(refused.body.docker, 'no_permission');
    });
  });

  describe('POST /discover', () => {
    it('finds the apps and never sends a key to the browser', async () => {
      const sonarr = await started(
        startFakeArr({
          app: 'Sonarr',
          apiVersion: 'v3',
          apiKey: 'sonarr-secret-key-4321',
        })
      );
      const nzbget = await started(
        startFakeNzbget({ username: 'nzbget', password: 'nzb-password' })
      );

      const res = await request(
        appWith([
          definition('sonarr', 'servarr', portOf(sonarr.url)),
          definition('nzbget', 'nzbget', portOf(nzbget.url)),
        ])
      )
        .post('/stack/discover')
        .send({});
      const body = res.body as DiscoveryResult;

      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        body.apps.map((app) => [app.kind, app.state, app.keyHint]).sort(),
        [
          ['nzbget', 'needs_login', undefined],
          ['sonarr', 'ready', '4321'],
        ]
      );
      assert.ok(!res.text.includes('sonarr-secret-key-4321'));
      assert.strictEqual(body.searched.docker, 'not_mounted');
    });

    it('adds typed addresses and reports the unreadable ones', async () => {
      const radarr = await started(
        startFakeArr({ app: 'Radarr', apiVersion: 'v3', apiKey: 'typed-key' })
      );

      const res = await request(appWith([]))
        .post('/stack/discover')
        .send({ addresses: [radarr.url, 'ftp://nas', 42] });
      const body = res.body as DiscoveryResult;

      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        body.apps.map((app) => [app.kind, app.url, app.foundBy]),
        [['radarr', radarr.url, ['typed']]]
      );
      assert.deepStrictEqual(body.rejected, ['ftp://nas']);
    });
  });

  describe('POST /probe', () => {
    it('checks one typed address and nothing else', async () => {
      const sonarr = await started(
        startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'a-key' })
      );
      const lidarr = await started(
        startFakeArr({ app: 'Lidarr', apiVersion: 'v1', apiKey: 'b-key' })
      );

      const res = await request(
        appWith([definition('sonarr', 'servarr', portOf(sonarr.url))])
      )
        .post('/stack/probe')
        .send({ address: lidarr.url });
      const body = res.body as DiscoveryResult;

      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        body.apps.map((app) => app.kind),
        ['lidarr']
      );
      // The Sonarr the catalog would find was not looked for
      assert.strictEqual(sonarr.calls.length, 0);
    });

    it('answers with no apps when nothing is there', async () => {
      const gone = await startFakeNzbget({ username: 'a', password: 'b' });
      await gone.close();

      const res = await request(appWith([]))
        .post('/stack/probe')
        .send({ address: gone.url });

      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(res.body.apps, []);
    });

    it('refuses what is not an http address', async () => {
      for (const address of [undefined, '', 'ftp://nas', 'a b', 7]) {
        const res = await request(appWith([]))
          .post('/stack/probe')
          .send({ address });

        assert.strictEqual(res.status, 400, String(address));
      }
    });
  });

  describe('POST /inspect', () => {
    const discover = async (app: express.Express): Promise<DiscoveryResult> =>
      (await request(app).post('/stack/discover').send({})).body;

    it('reads an app whose key discovery found', async () => {
      const sonarr = await started(
        startFakeArr({
          app: 'Sonarr',
          apiVersion: 'v3',
          apiKey: 'found-key',
          rootFolders: [{ id: 1, path: '/tv', freeSpace: 500 }],
          qualityProfiles: [
            { id: 4, name: 'HD-1080p' },
            { id: 6, name: 'Ultra-HD' },
          ],
        })
      );
      const app = appWith([
        definition('sonarr', 'servarr', portOf(sonarr.url)),
      ]);
      const found = await discover(app);

      const res = await request(app)
        .post('/stack/inspect')
        .send({ discoveryId: found.id, appId: found.apps[0].id });

      assert.strictEqual(res.status, 200, res.body.message);
      assert.strictEqual(res.body.kind, 'sonarr');
      assert.deepStrictEqual(res.body.rootFolders, [
        { id: 1, path: '/tv', accessible: true, freeSpace: 500 },
      ]);
      assert.strictEqual(res.body.suggested.rootFolder, '/tv');
      assert.strictEqual(res.body.suggested.profileName, 'HD-1080p');
      assert.ok(!res.text.includes('found-key'));
    });

    it('asks for the key of an app that wants a login', async () => {
      const radarr = await started(
        startFakeArr({
          app: 'Radarr',
          apiVersion: 'v3',
          apiKey: 'pasted-radarr-key',
          auth: 'required',
        })
      );
      const app = appWith([
        definition('radarr', 'servarr', portOf(radarr.url)),
      ]);
      const found = await discover(app);
      const ids = { discoveryId: found.id, appId: found.apps[0].id };
      assert.strictEqual(found.apps[0].state, 'needs_key');

      const without = await request(app).post('/stack/inspect').send(ids);
      assert.strictEqual(without.status, 400);
      assert.strictEqual(without.body.message, 'Radarr needs its API key.');

      const wrong = await request(app)
        .post('/stack/inspect')
        .send({ ...ids, apiKey: 'not-the-key' });
      assert.strictEqual(wrong.status, 400);
      assert.strictEqual(
        wrong.body.message,
        'Radarr did not accept that API key.'
      );

      const right = await request(app)
        .post('/stack/inspect')
        .send({ ...ids, apiKey: ' pasted-radarr-key ' });
      assert.strictEqual(right.status, 200, right.body.message);
      assert.strictEqual(right.body.kind, 'radarr');

      // The key is kept with the discovery, so it is not asked for again
      const again = await request(app).post('/stack/inspect').send(ids);
      assert.strictEqual(again.status, 200, again.body.message);
    });

    it('reads Prowlarr as Prowlarr', async () => {
      const prowlarr = await started(
        startFakeArr({
          app: 'Prowlarr',
          apiVersion: 'v1',
          apiKey: 'prowlarr-key',
          applications: [],
          indexers: [
            { id: 1, name: 'One', enable: true },
            { id: 2, name: 'Two', enable: false },
          ],
        })
      );
      const app = appWith([
        definition('prowlarr', 'servarr', portOf(prowlarr.url)),
      ]);
      const found = await discover(app);

      const res = await request(app)
        .post('/stack/inspect')
        .send({ discoveryId: found.id, appId: found.apps[0].id });

      assert.strictEqual(res.status, 200, res.body.message);
      assert.strictEqual(res.body.kind, 'prowlarr');
      assert.deepStrictEqual(res.body.indexers, { total: 2, enabled: 1 });
    });

    it('answers 404 for a search that is gone', async () => {
      const res = await request(appWith([]))
        .post('/stack/inspect')
        .send({ discoveryId: 'gone', appId: 'sonarr-1' });

      assert.strictEqual(res.status, 404);
    });

    it('does not read apps of another kind', async () => {
      const nzbget = await started(
        startFakeNzbget({ username: 'nzbget', password: 'secret' })
      );
      const app = appWith([definition('nzbget', 'nzbget', portOf(nzbget.url))]);
      const found = await discover(app);

      const res = await request(app)
        .post('/stack/inspect')
        .send({ discoveryId: found.id, appId: found.apps[0].id });

      assert.strictEqual(res.status, 400);
    });

    it('answers 502 when the app has stopped answering', async () => {
      const sonarr = await startFakeArr({
        app: 'Sonarr',
        apiVersion: 'v3',
        apiKey: 'stopped-key',
      });
      const app = appWith([
        definition('sonarr', 'servarr', portOf(sonarr.url)),
      ]);
      let found;
      try {
        found = await discover(app);
      } finally {
        await sonarr.close();
      }

      const res = await request(app)
        .post('/stack/inspect')
        .send({ discoveryId: found.id, appId: found.apps[0].id });

      assert.strictEqual(res.status, 502);
      assert.strictEqual(res.body.message, 'Sonarr did not answer.');
    });
  });

  describe('POST /checks', () => {
    it('checks the saved arrs with no body at all', async () => {
      const sonarr = await started(
        startFakeArr({
          app: 'Sonarr',
          apiVersion: 'v3',
          apiKey: 'saved-sonarr-key',
          downloadConfig: {
            enableCompletedDownloadHandling: true,
            autoRedownloadFailed: false,
          },
        })
      );
      getSettings().sonarr = [savedSonarr(sonarr.url, 'saved-sonarr-key')];

      const res = await request(appWith([])).post('/stack/checks');

      assert.strictEqual(res.status, 200, res.body.message);
      assert.deepStrictEqual(res.body.arrs, [
        { kind: 'sonarr', name: 'Series', url: sonarr.url },
      ]);
      assert.deepStrictEqual(
        res.body.checks.map(
          (check: { kind: string; state: string; reason?: string }) => [
            check.kind,
            check.state,
            check.reason,
          ]
        ),
        [
          ['failedDownloadHandling', 'off', undefined],
          ['cleanuparr', 'unknown', 'address_needed'],
          ['prowlarrSync', 'unknown', 'address_needed'],
          ['nobookendsDirectory', 'not_applicable', 'plex_only'],
        ]
      );
      assert.ok(!res.text.includes('saved-sonarr-key'));
    });

    it('uses the logins of the body for one run, and sends none back', async () => {
      const nzbget = await started(
        startFakeNzbget({
          username: 'nzbget',
          password: 'nzb-password-1',
          config: [
            { Name: 'Extensions', Value: 'FakeDetector' },
            { Name: 'ParRename', Value: 'yes' },
            { Name: 'RarRename', Value: 'yes' },
            { Name: 'DirectRename', Value: 'no' },
          ],
          extensions: [
            { Name: 'FakeDetector', Entry: 'main.py', Version: '3.4' },
          ],
        })
      );
      const cleanuparr = await started(
        startFakeCleanuparr({
          apiKey: 'cleanuparr-key-1',
          queueCleaner: { enabled: true },
        })
      );

      const res = await request(appWith([]))
        .post('/stack/checks')
        .send({
          nzbget: {
            url: `${nzbget.url}/`,
            username: 'nzbget',
            password: 'nzb-password-1',
          },
          cleanuparr: { url: cleanuparr.url, apiKey: 'cleanuparr-key-1' },
        });
      const states = Object.fromEntries(
        res.body.checks.map((check: { kind: string; state: string }) => [
          check.kind,
          check.state,
        ])
      );

      assert.strictEqual(res.status, 200, res.body.message);
      assert.strictEqual(states.nzbgetFakeDetector, 'on');
      assert.strictEqual(states.nzbgetFileNames, 'partial');
      assert.strictEqual(states.cleanuparr, 'on');
      assert.ok(!res.text.includes('nzb-password-1'));
      assert.ok(!res.text.includes('cleanuparr-key-1'));
    });

    it('takes Prowlarr from a discovery, key included', async () => {
      const sonarr = await started(
        startFakeArr({ app: 'Sonarr', apiVersion: 'v3', apiKey: 'tv-key' })
      );
      getSettings().sonarr = [savedSonarr(sonarr.url, 'tv-key')];
      const prowlarr = await started(
        startFakeArr({
          app: 'Prowlarr',
          apiVersion: 'v1',
          apiKey: 'prowlarr-key',
          applications: [
            {
              id: 1,
              name: 'Sonarr',
              implementation: 'Sonarr',
              syncLevel: 'addOnly',
              fields: [{ name: 'baseUrl', value: sonarr.url }],
            },
          ],
          indexers: [{ id: 1, name: 'One', enable: true }],
        })
      );
      const app = appWith([
        definition('prowlarr', 'servarr', portOf(prowlarr.url)),
      ]);
      const found: DiscoveryResult = (
        await request(app).post('/stack/discover').send({})
      ).body;
      const appId = found.apps.find((entry) => entry.kind === 'prowlarr')?.id;

      const res = await request(app)
        .post('/stack/checks')
        .send({ prowlarr: { discoveryId: found.id, appId } });
      const check = res.body.checks.find(
        (entry: { kind: string }) => entry.kind === 'prowlarrSync'
      );

      assert.strictEqual(res.status, 200, res.body.message);
      assert.strictEqual(check.state, 'off');
      assert.deepStrictEqual(check.items, [
        {
          key: `arr:${sonarr.url}`,
          label: 'Series',
          ok: false,
          value: 'addOnly',
        },
      ]);
    });

    it('refuses logins it cannot use', async () => {
      const app = appWith([]);
      for (const body of [
        { nzbget: { url: 'ftp://nzbget', password: 'x' } },
        { nzbget: { url: 'http://127.0.0.1:6789' } },
        { cleanuparr: { url: 'not an address' } },
        { prowlarr: { url: 'http://127.0.0.1:9696' } },
        { prowlarr: { discoveryId: 'gone', appId: 'prowlarr-1' } },
      ]) {
        const res = await request(app).post('/stack/checks').send(body);

        assert.strictEqual(res.status, 400, JSON.stringify(body));
      }
    });
  });
});
