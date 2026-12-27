import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import {
  UserAppAccountGrant,
  UserAppAccountStatus,
  defaultReadingAppChoices,
} from '@server/constants/userAccess';
import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import { UserAppAccount } from '@server/entity/UserAppAccount';
import {
  getEreaderAddress,
  isEreaderSyncAvailable,
  resetEreaderSync,
} from '@server/lib/ereaderSync';
import { defaultPlexDefaultAccess, getSettings } from '@server/lib/settings';
import { resetReadingAppAttempts } from '@server/lib/userAccess/readingApps';
import { checkUser, isAuthenticated } from '@server/middleware/auth';
import authRoutes from '@server/routes/auth';
import userRoutes from '@server/routes/user';
import { setupTestDb } from '@server/test/db';
import { startFakeAudiobookshelf } from '@server/test/fakeApps';
import type { Express } from 'express';
import express from 'express';
import session from 'express-session';
import request from 'supertest';

let app: Express;
let abs: Awaited<ReturnType<typeof startFakeAudiobookshelf>>;
let sync: http.Server;
let syncUrl: string;

// What the fake Sync server says and was asked
let ereaderSync: unknown = true;
let connectStatus = 200;
let booksPerWeek: unknown;
let capabilityCalls = 0;
let connects: { apiKey?: string }[] = [];

before(async () => {
  app = express();
  app.use(express.json());
  app.use(
    session({ secret: 'test-secret', resave: false, saveUninitialized: false })
  );
  app.use(checkUser);
  app.use('/auth', authRoutes);
  app.use('/user', isAuthenticated(), userRoutes);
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

  abs = await startFakeAudiobookshelf('abs-key');

  const fake = express();
  fake.use(express.json());
  fake.get('/api/v1/capabilities', (_req, res) => {
    capabilityCalls++;
    res.json({ version: '1.9.0', ereaderSync });
  });
  fake.post('/api/v1/ereader/connect', (req, res) => {
    connects.push(req.body);
    if (connectStatus !== 200) {
      res.status(connectStatus).json({ reason: 'wrong_sign_in' });
      return;
    }
    res.json({
      username: 'demo',
      password: `reader-${connects.length}`,
      booksPerWeek,
    });
  });
  sync = fake.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => sync.once('listening', resolve));
  syncUrl = `http://127.0.0.1:${(sync.address() as AddressInfo).port}`;
});

after(async () => {
  await abs.close();
  sync.closeAllConnections();
  await new Promise((resolve) => sync.close(resolve));
});

setupTestDb();

beforeEach(() => {
  abs.users.splice(1);
  abs.apiKeys.splice(0);
  abs.server.version = '2.37.1';
  ereaderSync = true;
  connectStatus = 200;
  booksPerWeek = undefined;
  capabilityCalls = 0;
  connects = [];
  resetEreaderSync();
  resetReadingAppAttempts();

  const settings = getSettings();
  settings.notifications.agents.email.enabled = false;
  settings.main.applicationUrl = 'https://requests.example.com';
  settings.nobookendsSync = {
    enabled: true,
    proxy: false,
    url: 'https://sync.example.com/',
    internalUrl: syncUrl,
    adminToken: 'admin-token',
  };
  settings.userAccess = {
    audiobookshelf: {
      url: abs.url,
      apiKey: 'abs-key',
      publicUrl: 'https://abs.example.com',
    },
    kavita: {},
    komga: {},
    grimmory: {},
    emailPasswords: false,
    oidc: { enabled: false, clients: [] },
    plexDefault: defaultPlexDefaultAccess(),
    readingApps: defaultReadingAppChoices(),
  };
});

const loginAs = async (email: string) => {
  const agent = request.agent(app);
  const res = await agent
    .post('/auth/local')
    .send({ email, password: 'test1234' });

  assert.equal(res.status, 200);
  return agent;
};

const demo = async () =>
  getRepository(User).findOneOrFail({ where: { email: 'demo@seerr.dev' } });

const grant = async (user: User) =>
  getRepository(UserAppAccount).save(
    new UserAppAccount({
      user,
      app: 'audiobookshelf',
      enabled: true,
      libraryIds: null,
      status: UserAppAccountStatus.NONE,
      grantedBy: UserAppAccountGrant.PLEX,
    })
  );

// Someone whose account Allseerr made, who only signs in to Allseerr
const readyDemo = async () => {
  const user = await demo();
  await grant(user);
  const agent = await loginAs('demo@seerr.dev');
  const res = await agent.post(
    `/user/${user.id}/settings/apps/audiobookshelf/setup`
  );

  assert.equal(res.body.app.state, 'ready');
  return {
    user,
    agent,
    path: `/user/${user.id}/settings/apps/audiobookshelf/ereader`,
  };
};

describe('connecting an e-reader', () => {
  it('needs no Audiobookshelf password and changes none', async () => {
    const { user, agent, path } = await readyDemo();
    const password = abs.users[1].password;

    const res = await agent.post(path);

    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      address: 'https://sync.example.com/kosync',
      username: 'demo',
      password: 'reader-1',
    });
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(abs.apiKeys.length, 1);
    assert.equal(abs.apiKeys[0].userId, abs.users[1].id);
    assert.deepEqual(connects, [{ apiKey: abs.apiKeys[0].key }]);
    assert.equal(abs.users[1].password, password);

    // Again: the same key, and a new password for the e-reader
    const again = await agent.post(path);
    assert.equal(again.body.password, 'reader-2');
    assert.equal(abs.apiKeys.length, 1);

    // The key itself never leaves the server
    const list = await agent.get(`/user/${user.id}/settings/apps`);
    assert.equal(list.body.ereaderSync, true);
    assert.equal(
      JSON.stringify([res.body, list.body]).includes(abs.apiKeys[0].key),
      false
    );
  });

  it('gives the library address when the e-reader may download books', async () => {
    booksPerWeek = 2;
    const { path, agent } = await readyDemo();

    assert.deepEqual((await agent.post(path)).body.library, {
      address: 'https://sync.example.com/opds',
      booksPerWeek: 2,
    });

    booksPerWeek = 0;
    assert.equal('library' in (await agent.post(path)).body, false);
  });

  it('works through the address Allseerr serves NoBookEnds Sync under', async () => {
    getSettings().nobookendsSync = { proxy: true, url: '' };

    assert.equal(
      getEreaderAddress(),
      'https://requests.example.com/api/v1/nbe-sync/kosync'
    );
  });

  it('is only offered while the Sync server has it turned on', async () => {
    const { user, agent, path } = await readyDemo();
    const offered = async () => {
      resetEreaderSync();
      return (await agent.get(`/user/${user.id}/settings/apps`)).body
        .ereaderSync;
    };

    assert.equal(await offered(), true);

    // Off there, and Sync servers that do not know it
    for (const answer of [false, undefined]) {
      ereaderSync = answer;
      assert.equal(await offered(), false);
      await agent.post(path).expect(404);
    }

    ereaderSync = true;
    getSettings().nobookendsSync = { internalUrl: 'http://127.0.0.1:1' };
    assert.equal(await offered(), false);

    getSettings().nobookendsSync = { enabled: false, internalUrl: syncUrl };
    assert.equal(await offered(), false);

    // No address an e-reader could use
    getSettings().nobookendsSync = { enabled: true, url: '' };
    assert.equal(await offered(), false);
    assert.equal(connects.length, 0);
  });

  it('does not ask the Sync server on every page', async () => {
    const now = Date.now();

    assert.equal(await isEreaderSyncAvailable(now), true);
    assert.equal(await isEreaderSyncAvailable(now + 1000), true);
    assert.equal(capabilityCalls, 1);
    assert.equal(await isEreaderSyncAvailable(now + 6 * 60 * 1000), true);
    assert.equal(capabilityCalls, 2);
  });

  it('gives nobody access or an account', async () => {
    const user = await demo();
    const agent = await loginAs('demo@seerr.dev');
    const path = `/user/${user.id}/settings/apps/audiobookshelf/ereader`;

    await agent.post(path).expect(403);
    await grant(user);
    await agent.post(path).expect(409);
    await agent
      .post('/user/1/settings/apps/audiobookshelf/ereader')
      .expect(403);

    assert.equal(abs.users.length, 1);
    assert.equal(abs.apiKeys.length, 0);
    assert.equal(connects.length, 0);
  });

  it('says so on Audiobookshelf without API keys, and keeps the password', async () => {
    const { agent, path } = await readyDemo();
    const password = abs.users[1].password;
    abs.server.version = '2.25.0';

    const res = await agent.post(path);

    assert.equal(res.status, 409);
    assert.match(res.body.message, /2\.26/);
    assert.equal(abs.users[1].password, password);
  });

  it('answers 409 when the Sync server refuses, and stops too many tries', async () => {
    const { agent, path } = await readyDemo();
    connectStatus = 401;

    const res = await agent.post(path);
    assert.equal(res.status, 409);
    assert.equal(res.body.message.includes(abs.apiKeys[0].key), false);

    for (let i = 0; i < 9; i++) {
      await agent.post(path).expect(409);
    }
    await agent.post(path).expect(429);
  });
});
