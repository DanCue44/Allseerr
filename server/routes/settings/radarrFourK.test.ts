import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import radarrRoutes from '@server/routes/settings/radarr';
import express from 'express';
import request from 'supertest';

// What the server answers when it is asked for its 4K settings
let fourK: { status: number; body?: unknown };
let radarr: Server;

const quality = (resolution: number) => ({
  allowed: true,
  items: [],
  quality: { id: resolution, name: `${resolution}p`, resolution },
});

const answers: Record<string, unknown> = {
  '/api/v3/system/status': { urlBase: '' },
  '/api/v3/qualityProfile': [
    { id: 1, name: 'HD', items: [quality(1080)] },
    { id: 2, name: 'UHD', items: [quality(2160)] },
  ],
  '/api/v3/rootfolder': [{ id: 1, path: '/movies' }],
  '/api/v3/tag': [],
};

const app = express();
app.use(express.json());
app.use('/radarr', radarrRoutes);
app.use(
  (
    err: { status: number; message: string },
    _req: express.Request,
    res: express.Response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next: express.NextFunction
  ) => {
    res.status(err.status).json({ message: err.message });
  }
);

const testServer = () =>
  request(app)
    .post('/radarr/test')
    .send({
      hostname: '127.0.0.1',
      port: (radarr.address() as AddressInfo).port,
      apiKey: 'key',
      useSsl: false,
    });

before(async () => {
  radarr = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0].toLowerCase();
    const known = Object.keys(answers).find(
      (key) => key.toLowerCase() === path
    );
    const { status, body } =
      path === '/api/v3/config/fourk'
        ? fourK
        : { status: known ? 200 : 404, body: known && answers[known] };

    res
      .writeHead(status, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(body ?? {}));
  });
  radarr.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => radarr.once('listening', resolve));
});

after(async () => {
  radarr.closeAllConnections();
  await new Promise<void>((resolve) => radarr.close(() => resolve()));
});

describe('testing a Radarr server', () => {
  it('offers 4K on a server that can keep several copies', async () => {
    fourK = { status: 200, body: { qualityProfileId: 2 } };
    const res = await testServer();

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.fourK, {
      profileId: 2,
      profiles: [{ id: 2, name: 'UHD' }],
      hdProfileIds: [1],
    });
  });

  it('works without 4K for a server that does not know the address', async () => {
    for (const status of [404, 400, 405]) {
      fourK = { status };
      const res = await testServer();

      assert.equal(res.status, 200);
      assert.equal(res.body.fourK, undefined);
    }
  });

  // Saying "no 4K here" would take the switch out of the window, and the
  // next save would turn 4K off
  it('fails when the server could not answer', async () => {
    fourK = { status: 503 };

    assert.equal((await testServer()).status, 500);
  });
});
