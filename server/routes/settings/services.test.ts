import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it, mock } from 'node:test';

import { chaptarrScanner } from '@server/lib/scanners/chaptarr';
import { getSettings } from '@server/lib/settings';
import chaptarrRoutes from '@server/routes/settings/chaptarr';
import lidarrRoutes from '@server/routes/settings/lidarr';
import radarrRoutes from '@server/routes/settings/radarr';
import sonarrRoutes from '@server/routes/settings/sonarr';
import express from 'express';
import request from 'supertest';

/**
 * What adding and removing a server in Settings > Services does. These are
 * the routes the Add Server dialogs call.
 */

type Service = 'radarr' | 'sonarr' | 'lidarr' | 'chaptarr';

interface SavedServer {
  id: number;
  name: string;
  is4k?: boolean;
  isDefault: boolean;
  [key: string]: unknown;
}

const services: Service[] = ['radarr', 'sonarr', 'lidarr', 'chaptarr'];

const app = express();
app.use(express.json());
app.use('/radarr', radarrRoutes);
app.use('/sonarr', sonarrRoutes);
app.use('/lidarr', lidarrRoutes);
app.use('/chaptarr', chaptarrRoutes);
app.use(
  (
    err: { status?: number; message?: string },
    _req: express.Request,
    res: express.Response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next: express.NextFunction
  ) => {
    res.status(Number(err.status ?? 500)).json({ message: err.message });
  }
);

/** What a dialog sends: no id, and every other field as it was filled in */
const dialogBody = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  hostname: '127.0.0.1',
  port: 7878,
  apiKey: `${name}-key`,
  useSsl: false,
  baseUrl: '/base',
  activeProfileId: 4,
  activeProfileName: 'HD-1080p',
  activeDirectory: '/data',
  tags: [1, 2],
  isDefault: false,
  syncEnabled: false,
  preventSearch: true,
  tagRequests: false,
  externalUrl: 'https://example.com',
  ...more,
});

const saved = (service: Service): SavedServer[] =>
  getSettings()[service] as unknown as SavedServer[];

const setSaved = (service: Service, servers: SavedServer[]): void => {
  (getSettings() as unknown as Record<Service, SavedServer[]>)[service] =
    servers;
};

const savedOnDisk = (service: Service): SavedServer[] =>
  JSON.parse(
    readFileSync(
      join(process.env.CONFIG_DIRECTORY as string, 'settings.json'),
      'utf-8'
    )
  )[service];

const names = (servers: SavedServer[], isDefault: boolean): string[] =>
  servers
    .filter((server) => server.isDefault === isDefault)
    .map((server) => server.name);

describe('Settings > Services routes', () => {
  const run = mock.method(chaptarrScanner, 'run', async () => undefined);

  beforeEach(() => {
    services.forEach((service) => setSaved(service, []));
    run.mock.resetCalls();
  });

  for (const service of services) {
    describe(service, () => {
      it('saves the first server as it was sent, with id 0', async () => {
        const body = dialogBody('First', { id: 77, is4k: false });
        const res = await request(app).post(`/${service}`).send(body);

        assert.strictEqual(res.status, 201);
        assert.deepStrictEqual(res.body, { ...body, id: 0 });
        assert.deepStrictEqual(saved(service), [{ ...body, id: 0 }]);
        assert.deepStrictEqual(savedOnDisk(service), [{ ...body, id: 0 }]);
      });

      it('numbers a server after the last one in the list', async () => {
        setSaved(service, [
          { ...dialogBody('Nine'), id: 9 },
          { ...dialogBody('Four'), id: 4 },
        ]);
        const res = await request(app)
          .post(`/${service}`)
          .send(dialogBody('New'));

        assert.strictEqual(res.status, 201);
        assert.strictEqual(res.body.id, 5);
        assert.deepStrictEqual(
          saved(service).map((server) => [server.id, server.name]),
          [
            [9, 'Nine'],
            [4, 'Four'],
            [5, 'New'],
          ]
        );
      });

      it('leaves the default alone when the new server is not one', async () => {
        setSaved(service, [
          { ...dialogBody('Old', { is4k: false, isDefault: true }), id: 0 },
        ]);
        await request(app)
          .post(`/${service}`)
          .send(dialogBody('New', { is4k: false }));

        assert.deepStrictEqual(names(saved(service), true), ['Old']);
        assert.deepStrictEqual(names(saved(service), false), ['New']);
      });

      it('moves the default to a new server that is one', async () => {
        setSaved(service, [
          { ...dialogBody('HD', { is4k: false, isDefault: true }), id: 0 },
          { ...dialogBody('UHD', { is4k: true, isDefault: true }), id: 1 },
        ]);
        await request(app)
          .post(`/${service}`)
          .send(dialogBody('New HD', { is4k: false, isDefault: true }));

        // Movies and series have one default for each of HD and 4K
        const expected =
          service === 'radarr' || service === 'sonarr'
            ? ['UHD', 'New HD']
            : ['New HD'];
        assert.deepStrictEqual(names(saved(service), true), expected);
        assert.deepStrictEqual(names(savedOnDisk(service), true), expected);
      });

      it('removes one server and answers with it', async () => {
        const servers = ['A', 'B', 'C'].map((name, id) => ({
          ...dialogBody(name),
          id,
        }));
        setSaved(service, [...servers]);
        const res = await request(app).delete(`/${service}/1`);

        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(res.body, servers[1]);
        assert.deepStrictEqual(
          saved(service).map((server) => server.name),
          ['A', 'C']
        );
        assert.deepStrictEqual(
          savedOnDisk(service).map((server) => server.name),
          ['A', 'C']
        );
      });

      it('answers 404 for a server that is not there', async () => {
        setSaved(service, [{ ...dialogBody('Only'), id: 0 }]);
        for (const id of ['1', 'x']) {
          const res = await request(app).delete(`/${service}/${id}`);

          assert.strictEqual(res.status, 404);
          assert.strictEqual(res.body.message, 'Settings instance not found');
        }
        assert.deepStrictEqual(names(saved(service), false), ['Only']);
      });
    });
  }

  it('reads the book library in when a book server with scans is added', async () => {
    await request(app)
      .post('/chaptarr')
      .send(dialogBody('Quiet', { syncEnabled: false }));
    assert.strictEqual(run.mock.callCount(), 0);

    await request(app)
      .post('/chaptarr')
      .send(dialogBody('Synced', { syncEnabled: true }));
    assert.strictEqual(run.mock.callCount(), 1);
  });

  it('starts no book scan for the other services', async () => {
    for (const service of ['radarr', 'sonarr', 'lidarr']) {
      await request(app)
        .post(`/${service}`)
        .send(dialogBody('Synced', { syncEnabled: true }));
    }
    assert.strictEqual(run.mock.callCount(), 0);
  });
});
