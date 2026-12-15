import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';

import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import {
  OIDC_PATH,
  oidcMiddleware,
  postLogoutRedirectUris,
  resetOidcProvider,
} from '@server/lib/oidc/provider';
import { Permission } from '@server/lib/permissions';
import { defaultPlexDefaultAccess, getSettings } from '@server/lib/settings';
import { updatePerson } from '@server/lib/userAccess';
import { checkUser, isAuthenticated } from '@server/middleware/auth';
import authRoutes from '@server/routes/auth';
import oidcRoutes from '@server/routes/oidc';
import userAccessSettingsRoutes from '@server/routes/settings/userAccess';
import { setupTestDb } from '@server/test/db';
import { startFakeGrimmory, startFakeKavita } from '@server/test/fakeApps';
import { createHash, randomBytes } from 'crypto';
import express from 'express';
import session from 'express-session';
import request from 'supertest';

let server: Server;
let base: string;
let kavita: Awaited<ReturnType<typeof startFakeKavita>>;

const KAVITA_REDIRECT = 'https://kavita.example.com/signin-oidc';

function createApp() {
  const app = express();
  app.use(OIDC_PATH, oidcMiddleware);
  app.use(express.json());
  app.use(
    session({ secret: 'test-secret', resave: false, saveUninitialized: false })
  );
  app.use(checkUser);
  app.use('/api/v1/auth/oidc', oidcRoutes);
  app.use('/api/v1/auth', authRoutes);
  app.use(
    '/api/v1/settings/user-access',
    isAuthenticated(Permission.ADMIN),
    userAccessSettingsRoutes
  );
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

before(async () => {
  kavita = await startFakeKavita('kavita-key');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await kavita.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

setupTestDb();

let clientSecret: string;

beforeEach(async () => {
  resetOidcProvider();
  const settings = getSettings();
  settings.main.applicationUrl = base;
  settings.notifications.agents.email.enabled = false;
  settings.userAccess = {
    audiobookshelf: {},
    kavita: {
      url: kavita.url,
      apiKey: 'kavita-key',
      publicUrl: 'https://kavita.example.com',
    },
    komga: {},
    grimmory: {},
    emailPasswords: false,
    oidc: { enabled: false, clients: [] },
    plexDefault: defaultPlexDefaultAccess(),
  };

  const admin = await loginAs('admin@seerr.dev');
  await admin
    .post('/api/v1/settings/user-access/oidc')
    .send({ enabled: true })
    .expect(200);
  const created = await admin
    .post('/api/v1/settings/user-access/oidc/clients')
    .send({ app: 'kavita' })
    .expect(201);
  clientSecret = created.body.clientSecret;
});

async function loginAs(email: string, password = 'test1234') {
  const agent = request.agent(server);
  await agent.post('/api/v1/auth/local').send({ email, password }).expect(200);
  return agent;
}

const demoUser = () =>
  getRepository(User).findOneOrFail({ where: { email: 'demo@seerr.dev' } });

const pathOf = (location: string): string => {
  const url = new URL(location, base);
  return `${url.pathname}${url.search}`;
};

/**
 * Runs the browser side of a sign in, from the app's authorize link to the
 * redirect back to the app
 */
async function signIn(
  agent: ReturnType<typeof request.agent>,
  prompt: string | undefined = 'consent'
) {
  const start = await agent.get('/oidc/auth').query({
    client_id: 'allseerr-kavita',
    redirect_uri: KAVITA_REDIRECT,
    response_type: 'code',
    scope: 'openid profile email roles offline_access',
    state: 'state-1',
    nonce: 'nonce-1',
    ...(prompt ? { prompt } : {}),
  });
  assert.equal(start.status, 303, start.text);
  const interaction = pathOf(start.headers.location);
  assert.match(interaction, /^\/api\/v1\/auth\/oidc\/interaction\/[\w-]+$/);

  const finished = await agent.get(interaction);
  assert.equal(finished.status, 303, finished.text);

  const resumed = await agent.get(pathOf(finished.headers.location));
  assert.equal(resumed.status, 303, resumed.text);

  return new URL(resumed.headers.location);
}

describe('sign in with Allseerr', () => {
  it('publishes its discovery document with the scopes the apps need', async () => {
    const res = await request(server)
      .get('/oidc/.well-known/openid-configuration')
      .expect(200);

    assert.equal(res.body.issuer, `${base}/oidc`);
    for (const scope of ['openid', 'email', 'roles', 'abs_groups']) {
      assert.ok(res.body.scopes_supported.includes(scope), scope);
    }
    assert.equal(res.body.token_endpoint, `${base}/oidc/token`);
  });

  it('gives the public address behind a proxy it does not trust', async () => {
    const settings = getSettings();
    settings.main.applicationUrl = 'https://requests.example.com';
    settings.network.trustProxy = false;

    const res = await request(server)
      .get('/oidc/.well-known/openid-configuration')
      .expect(200);

    assert.equal(res.body.issuer, 'https://requests.example.com/oidc');
    assert.equal(
      res.body.token_endpoint,
      'https://requests.example.com/oidc/token'
    );
    assert.equal(
      res.body.authorization_endpoint,
      'https://requests.example.com/oidc/auth'
    );
  });

  it('sends people who are not signed in to the Allseerr login', async () => {
    const agent = request.agent(server);
    const start = await agent.get('/oidc/auth').query({
      client_id: 'allseerr-kavita',
      redirect_uri: KAVITA_REDIRECT,
      response_type: 'code',
      scope: 'openid',
    });
    const interaction = await agent.get(pathOf(start.headers.location));

    assert.equal(interaction.status, 302);
    assert.match(
      interaction.headers.location,
      /^\/login\?next=%2Fsignin%2F[\w-]+$/
    );
  });

  it('signs a person with access in and hands Kavita their libraries and age limit', async () => {
    const user = await demoUser();
    await updatePerson(user.id, {
      ageLimit: 'kids',
      apps: { kavita: { enabled: true, libraryIds: ['2'] } },
    });

    const agent = await loginAs('demo@seerr.dev');
    const back = await signIn(agent);

    assert.equal(`${back.origin}${back.pathname}`, KAVITA_REDIRECT);
    assert.equal(back.searchParams.get('state'), 'state-1');
    const code = back.searchParams.get('code');
    assert.ok(code);

    // Kavita sends its secret in the body
    const token = await request(server)
      .post('/oidc/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: KAVITA_REDIRECT,
        client_id: 'allseerr-kavita',
        client_secret: clientSecret,
      })
      .expect(200);

    assert.ok(token.body.access_token);
    assert.ok(token.body.refresh_token);

    const idToken = JSON.parse(
      Buffer.from(token.body.id_token.split('.')[1], 'base64url').toString()
    );
    assert.equal(idToken.sub, String(user.id));
    assert.equal(idToken.nonce, 'nonce-1');
    assert.equal(idToken.email, 'demo@seerr.dev');
    assert.equal(idToken.email_verified, true);
    assert.deepEqual(idToken.role, [
      'Login',
      'Download',
      'Change Password',
      'library-Manga',
      'age-restriction-G',
    ]);

    const info = await request(server)
      .get('/oidc/me')
      .set('Authorization', `Bearer ${token.body.access_token}`)
      .expect(200);
    assert.equal(info.body.preferred_username, 'demo');
    assert.ok(info.body.role.includes('library-Manga'));
  });

  it('turns away a person without access to the app', async () => {
    const agent = await loginAs('demo@seerr.dev');
    const back = await signIn(agent);

    assert.equal(back.searchParams.get('error'), 'access_denied');
    assert.equal(back.searchParams.get('code'), null);
  });

  it('stops a signed in person as soon as their access is taken away', async () => {
    const user = await demoUser();
    await updatePerson(user.id, { apps: { kavita: { enabled: true } } });
    const agent = await loginAs('demo@seerr.dev');
    const code = (await signIn(agent)).searchParams.get('code');
    const token = await request(server)
      .post('/oidc/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: KAVITA_REDIRECT,
        client_id: 'allseerr-kavita',
        client_secret: clientSecret,
      })
      .expect(200);

    await updatePerson(user.id, { apps: { kavita: { enabled: false } } });

    // The Allseerr session and the earlier approval are still there (an app
    // coming back sends no prompt), but no new code is handed out
    const back = await signIn(agent, undefined);
    assert.equal(back.searchParams.get('code'), null);
    assert.equal(back.searchParams.get('error'), 'access_denied');

    await request(server)
      .post('/oidc/token')
      .type('form')
      .send({
        grant_type: 'refresh_token',
        refresh_token: token.body.refresh_token,
        client_id: 'allseerr-kavita',
        client_secret: clientSecret,
      })
      .expect(400);

    await request(server)
      .get('/oidc/me')
      .set('Authorization', `Bearer ${token.body.access_token}`)
      .expect(401);
  });

  it('refuses a wrong client secret', async () => {
    const user = await demoUser();
    await updatePerson(user.id, { apps: { kavita: { enabled: true } } });
    const agent = await loginAs('demo@seerr.dev');
    const code = (await signIn(agent)).searchParams.get('code');

    await request(server)
      .post('/oidc/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: KAVITA_REDIRECT,
        client_id: 'allseerr-kavita',
        client_secret: 'not-the-secret',
      })
      .expect(401);
  });

  it('is off until an admin turns it on', async () => {
    const admin = await loginAs('admin@seerr.dev');
    await admin
      .post('/api/v1/settings/user-access/oidc')
      .send({ enabled: false })
      .expect(200);

    await request(server)
      .get('/oidc/.well-known/openid-configuration')
      .expect(404);
  });

  it('shows the client secret once and can replace it', async () => {
    const admin = await loginAs('admin@seerr.dev');
    const settings = await admin
      .get('/api/v1/settings/user-access/oidc')
      .expect(200);

    assert.equal(JSON.stringify(settings.body).includes(clientSecret), false);
    assert.deepEqual(settings.body.defaultRedirectUris.kavita, [
      KAVITA_REDIRECT,
    ]);
    assert.deepEqual(settings.body.clients[0].redirectUris, [KAVITA_REDIRECT]);

    const rotated = await admin
      .post('/api/v1/settings/user-access/oidc/clients/allseerr-kavita/secret')
      .expect(200);
    assert.notEqual(rotated.body.clientSecret, clientSecret);
  });

  it('lets Audiobookshelf send people back to its login page after signing out', async () => {
    const admin = await loginAs('admin@seerr.dev');
    await admin
      .post('/api/v1/settings/user-access/oidc/clients')
      .send({
        app: 'audiobookshelf',
        redirectUris: [
          'https://abs.example.com/auth/openid/callback',
          'https://abs.example.com/auth/openid/mobile-redirect',
        ],
      })
      .expect(201);

    for (const uri of [
      'https://abs.example.com/audiobookshelf/login',
      'https://abs.example.com/login',
    ]) {
      const res = await request(server).get('/oidc/session/end').query({
        client_id: 'allseerr-audiobookshelf',
        post_logout_redirect_uri: uri,
      });
      assert.equal(res.status, 200, res.text);
      assert.match(res.text, /name="logout" value="yes"/);
      assert.match(res.text, /document\.forms\[0\]\.submit\(\)/);
    }

    // Sending the form, as the page does by itself, returns to Audiobookshelf
    const agent = request.agent(server);
    const page = await agent.get('/oidc/session/end').query({
      client_id: 'allseerr-audiobookshelf',
      post_logout_redirect_uri: 'https://abs.example.com/audiobookshelf/login',
    });
    const action = page.text.match(/action="([^"]+)"/)?.[1] ?? '';
    const xsrf = page.text.match(/name="xsrf" value="([^"]+)"/)?.[1] ?? '';
    const done = await agent
      .post(pathOf(action))
      .type('form')
      .send({ xsrf, logout: 'yes' });
    assert.equal(done.status, 303, done.text);
    assert.equal(
      done.headers.location,
      'https://abs.example.com/audiobookshelf/login'
    );

    const other = await request(server).get('/oidc/session/end').query({
      client_id: 'allseerr-audiobookshelf',
      post_logout_redirect_uri: 'https://elsewhere.example.com/login',
    });
    assert.equal(other.status, 400);
  });

  it('signs a person in to Grimmory with PKCE and its secret in the body, and back out', async () => {
    const grimmory = await startFakeGrimmory({
      username: 'admin',
      password: 'grimmory-pass',
    });
    try {
      const settings = getSettings();
      settings.userAccess = {
        ...settings.userAccess,
        grimmory: {
          url: grimmory.url,
          publicUrl: 'https://grimmory.example.com',
          username: 'admin',
          password: 'grimmory-pass',
        },
      };

      const admin = await loginAs('admin@seerr.dev');
      const defaults = await admin
        .get('/api/v1/settings/user-access/oidc')
        .expect(200);
      assert.deepEqual(defaults.body.defaultRedirectUris.grimmory, [
        'https://grimmory.example.com/oauth2-callback',
      ]);
      const created = await admin
        .post('/api/v1/settings/user-access/oidc/clients')
        .send({ app: 'grimmory' })
        .expect(201);
      assert.equal(created.body.client.clientId, 'allseerr-grimmory');

      const user = await demoUser();
      await updatePerson(user.id, {
        apps: { grimmory: { enabled: true, libraryIds: null } },
      });

      const redirect = 'https://grimmory.example.com/oauth2-callback';
      const verifier = randomBytes(32).toString('base64url');
      const agent = await loginAs('demo@seerr.dev');
      const start = await agent.get('/oidc/auth').query({
        client_id: 'allseerr-grimmory',
        redirect_uri: redirect,
        response_type: 'code',
        // Grimmory's default scopes
        scope: 'openid profile email groups offline_access',
        state: 'state-g',
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
        code_challenge_method: 'S256',
        prompt: 'consent',
      });
      assert.equal(start.status, 303, start.text);
      const finished = await agent.get(pathOf(start.headers.location));
      assert.equal(finished.status, 303, finished.text);
      const resumed = await agent.get(pathOf(finished.headers.location));
      assert.equal(resumed.status, 303, resumed.text);
      const back = new URL(resumed.headers.location);
      assert.equal(`${back.origin}${back.pathname}`, redirect);
      const code = back.searchParams.get('code');
      assert.ok(code);

      const token = await request(server)
        .post('/oidc/token')
        .type('form')
        .send({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirect,
          client_id: 'allseerr-grimmory',
          client_secret: created.body.clientSecret,
          code_verifier: verifier,
        })
        .expect(200);

      const info = await request(server)
        .get('/oidc/me')
        .set('Authorization', `Bearer ${token.body.access_token}`)
        .expect(200);
      assert.equal(info.body.preferred_username, 'demo');
      assert.equal(info.body.email, 'demo@seerr.dev');
      assert.deepEqual(info.body.groups, [
        'allseerr-user',
        'allseerr-grimmory',
      ]);

      // Grimmory sends people to its login page after signing out
      const out = await request(server).get('/oidc/session/end').query({
        client_id: 'allseerr-grimmory',
        post_logout_redirect_uri: 'https://grimmory.example.com/login',
      });
      assert.equal(out.status, 200, out.text);
    } finally {
      await grimmory.close();
    }
  });

  it('builds the sign out addresses from the Audiobookshelf sign in addresses', () => {
    assert.deepEqual(
      postLogoutRedirectUris('audiobookshelf', [
        'https://abs.example.com/auth/openid/callback',
        'https://abs.example.com/auth/openid/mobile-redirect',
        'audiobookshelf://oauth',
      ]),
      [
        'https://abs.example.com/login',
        'https://abs.example.com/audiobookshelf/login',
      ]
    );
    assert.deepEqual(
      postLogoutRedirectUris('audiobookshelf', [
        'https://example.com/audiobookshelf/auth/openid/callback',
      ]),
      ['https://example.com/audiobookshelf/login']
    );
    assert.deepEqual(postLogoutRedirectUris('kavita', [KAVITA_REDIRECT]), []);
    assert.deepEqual(
      postLogoutRedirectUris('grimmory', [
        'https://grimmory.example.com/oauth2-callback',
        'https://example.com/books/oauth2-callback',
      ]),
      ['https://grimmory.example.com/login', 'https://example.com/books/login']
    );
  });
});
