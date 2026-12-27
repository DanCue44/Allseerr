import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

import { getRepository } from '@server/datasource';
import { NoBookEndsDevice } from '@server/entity/NoBookEndsDevice';
import {
  LINK_LIFETIME_MS,
  MAX_LINKS,
  MAX_WRONG_CODES,
  answerDeviceLink,
  createDeviceLink,
  resetDeviceLinks,
  takeDeviceLink,
} from '@server/lib/deviceLink';
import { getSettings } from '@server/lib/settings';
import { checkUser } from '@server/middleware/auth';
import authRoutes from '@server/routes/auth';
import { setupTestDb } from '@server/test/db';
import type { Express } from 'express';
import express from 'express';
import session from 'express-session';
import request from 'supertest';

let app: Express;

function createApp() {
  const app = express();
  // Each test comes from its own address, so the limits do not add up
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(
    session({ secret: 'test-secret', resave: false, saveUninitialized: false })
  );
  app.use(checkUser);
  app.use('/auth', authRoutes);
  app.use(
    (
      err: { status?: number; message?: string },
      _req: express.Request,
      res: express.Response,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next: express.NextFunction
    ) => {
      res
        .status(err.status ?? 500)
        .json({ status: err.status ?? 500, message: err.message });
    }
  );
  return app;
}

before(() => {
  app = createApp();
});

setupTestDb();

let address = 0;

beforeEach(() => {
  const settings = getSettings();
  settings.main.localLogin = true;
  settings.main.applicationUrl = 'https://allseerr.example.com';
  settings.main.bookService = 'lazylibrarian';
  settings.lazylibrarian = {
    ...settings.lazylibrarian,
    hostname: 'lazylibrarian',
    apiKey: 'key',
  };
  settings.audiobookshelf = {
    url: 'https://books.example.com',
    apiKey: 'abs-key',
    showNoBookEnds: true,
  };
  resetDeviceLinks();
  address += 1;
});

const send = (path: string, body: object) =>
  request(app)
    .post(path)
    .set('X-Forwarded-For', `10.0.0.${address}`)
    .send(body);

const start = (body: object = { app: 'nobookends', device: 'iPhone' }) =>
  send('/auth/link', body);

const poll = (secret: string) => send('/auth/link/poll', { secret });

async function loginAs(email: string) {
  const agent = request.agent(app);
  const res = await agent
    .post('/auth/local')
    .send({ email, password: 'test1234' });

  assert.strictEqual(res.status, 200);
  return { agent, userId: res.body.id as number };
}

describe('Signing an app in with a code', () => {
  it('signs the app in as the person who entered the code', async () => {
    const started = await start();
    assert.strictEqual(started.status, 201);
    assert.match(started.body.code, /^[2-9A-Z]{4}$/);
    assert.strictEqual(
      started.body.linkUrl,
      'https://allseerr.example.com/link'
    );
    assert.strictEqual(started.body.expiresIn, 900);
    const { code, secret } = started.body;

    assert.deepStrictEqual((await poll(secret)).body, { status: 'pending' });

    const { agent, userId } = await loginAs('demo@seerr.dev');
    const shown = await agent.get(`/auth/link/${code.toLowerCase()}`);
    assert.strictEqual(shown.status, 200);
    assert.deepStrictEqual(shown.body, {
      code,
      app: 'NoBookEnds',
      device: 'iPhone',
    });

    const allowed = await agent
      .post(`/auth/link/${code}`)
      .send({ allow: true });
    assert.strictEqual(allowed.status, 204);

    const done = await poll(secret);
    assert.strictEqual(done.body.status, 'approved');
    assert.match(done.body.appUrl, /^nobookends:\/\/connect#/);
    assert.match(done.body.appUrl, /key=asu_/);

    const devices = await getRepository(NoBookEndsDevice).find({
      where: { user: { id: userId } },
    });
    assert.deepStrictEqual(
      devices.map(({ label }) => label),
      ['iPhone']
    );

    // The answer is given once
    assert.strictEqual((await poll(secret)).status, 404);
    assert.strictEqual((await agent.get(`/auth/link/${code}`)).status, 404);
  });

  it('makes no key when the person turns it down', async () => {
    const { code, secret } = (await start()).body;
    const { agent } = await loginAs('demo@seerr.dev');

    await agent.post(`/auth/link/${code}`).send({ allow: false });

    assert.deepStrictEqual((await poll(secret)).body, { status: 'denied' });
    assert.strictEqual(await getRepository(NoBookEndsDevice).count(), 0);
  });

  it('needs a signed in person and a clear answer', async () => {
    const { code, secret } = (await start()).body;

    assert.strictEqual(
      (await request(app).get(`/auth/link/${code}`)).status,
      403
    );
    assert.strictEqual(
      (await send(`/auth/link/${code}`, { allow: true })).status,
      403
    );

    const { agent } = await loginAs('demo@seerr.dev');
    const unclear = await agent
      .post(`/auth/link/${code}`)
      .send({ allow: 'yes' });
    assert.strictEqual(unclear.status, 400);
    assert.deepStrictEqual((await poll(secret)).body, { status: 'pending' });
  });

  it('cannot be answered twice', async () => {
    const { code } = (await start()).body;
    const first = await loginAs('demo@seerr.dev');
    const second = await loginAs('admin@seerr.dev');

    await first.agent.post(`/auth/link/${code}`).send({ allow: true });
    const again = await second.agent
      .post(`/auth/link/${code}`)
      .send({ allow: true });

    assert.strictEqual(again.status, 404);
  });

  it('stops people who guess codes, also when they answer right away', async () => {
    const { code, secret } = (await start()).body;
    const { agent } = await loginAs('demo@seerr.dev');

    for (let i = 0; i < MAX_WRONG_CODES; i++) {
      const wrong =
        i % 2
          ? await agent.get('/auth/link/0000')
          : await agent.post('/auth/link/0000').send({ allow: true });
      assert.strictEqual(wrong.status, 404);
    }

    assert.strictEqual((await agent.get(`/auth/link/${code}`)).status, 429);
    assert.strictEqual(
      (await agent.post(`/auth/link/${code}`).send({ allow: true })).status,
      429
    );
    assert.deepStrictEqual((await poll(secret)).body, { status: 'pending' });
  });

  it('refuses apps it does not know', async () => {
    for (const name of [undefined, 'other', 'toString', 1]) {
      assert.strictEqual((await start({ app: name })).status, 400);
    }
  });

  it('says why NoBookEnds cannot be connected', async () => {
    getSettings().main.applicationUrl = '';
    const noAddress = await start();
    assert.strictEqual(noAddress.status, 409);
    assert.strictEqual(noAddress.body.error, 'no_app_url');

    getSettings().audiobookshelf = { url: '', showNoBookEnds: true };
    const unavailable = await start();
    assert.strictEqual(unavailable.status, 409);
    assert.strictEqual(unavailable.body.error, 'unavailable');
  });

  it('limits how many codes one address can ask for', async () => {
    for (let i = 0; i < 10; i++) {
      assert.strictEqual((await start()).status, 201);
    }
    assert.strictEqual((await start()).status, 429);
  });
});

describe('Codes', () => {
  const allseerrUrl = 'https://allseerr.example.com';
  const user = { id: 1 } as Parameters<typeof answerDeviceLink>[1];

  it('run out', () => {
    const link = createDeviceLink({ app: 'nobookends', allseerrUrl }, 0);
    assert.ok(link);

    assert.strictEqual(
      takeDeviceLink(link.secret, LINK_LIFETIME_MS - 1).status,
      'pending'
    );
    assert.strictEqual(
      answerDeviceLink(link.code, user, true, LINK_LIFETIME_MS),
      false
    );
    assert.strictEqual(
      takeDeviceLink(link.secret, LINK_LIFETIME_MS).status,
      'expired'
    );
  });

  it('are different, and only so many wait at once', () => {
    const codes = new Set<string>();

    for (let i = 0; i < MAX_LINKS; i++) {
      codes.add(
        createDeviceLink({ app: 'nobookends', allseerrUrl }, 0)?.code ?? ''
      );
    }

    assert.strictEqual(codes.size, MAX_LINKS);
    assert.strictEqual(
      createDeviceLink({ app: 'nobookends', allseerrUrl }, 0),
      null
    );
    assert.ok(
      createDeviceLink({ app: 'nobookends', allseerrUrl }, LINK_LIFETIME_MS)
    );
  });
});
