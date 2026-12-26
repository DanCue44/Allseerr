import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import { UserAppAccount } from '@server/entity/UserAppAccount';
import { OidcDatabaseAdapter } from '@server/lib/oidc/adapter';
import type { OidcApp } from '@server/lib/oidc/claims';
import {
  OIDC_SCOPE_CLAIMS,
  accessAppFor,
  buildOidcClaims,
  isOidcApp,
} from '@server/lib/oidc/claims';
import { getOidcJwks } from '@server/lib/oidc/keys';
import { Permission } from '@server/lib/permissions';
import { hiddenPrivateTags } from '@server/lib/privateBooks/state';
import type { OidcClientSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import {
  appUsernameFor,
  getAgeLimit,
  getAppClient,
} from '@server/lib/userAccess';
import { mayDownload } from '@server/lib/userAccess/downloads';
import logger from '@server/logger';
import type { NextFunction, Request, Response } from 'express';
import type {
  Account,
  AccountClaims,
  ClientMetadata,
  KoaContextWithOIDC,
  default as ProviderType,
} from 'oidc-provider';
import Provider from 'oidc-provider';

// Where the provider lives, under the application's address
export const OIDC_PATH = '/oidc';

// Where the provider sends people to sign in or allow access
export const OIDC_INTERACTION_PATH = '/api/v1/auth/oidc/interaction';

let provider: { key: string; instance: ProviderType } | undefined;

export const getOidcIssuer = (): string | null => {
  const { applicationUrl } = getSettings().main;

  return applicationUrl
    ? `${applicationUrl.replace(/\/+$/, '')}${OIDC_PATH}`
    : null;
};

/**
 * The app a client signs in to, from its client settings
 */
export const getClientApp = (clientId: string): OidcApp | null => {
  const client = getSettings().userAccess.oidc.clients.find(
    (c) => c.clientId === clientId
  );

  return client && isOidcApp(client.app) ? client.app : null;
};

/**
 * Where an app may send people after signing out. Audiobookshelf sends its
 * login page under its base path, /audiobookshelf unless it was changed, so
 * both forms are allowed for each address it signs in through. Grimmory
 * sends its login page next to its sign in return address.
 */
export const postLogoutRedirectUris = (
  app: string,
  redirectUris: string[]
): string[] => {
  if (app === 'grimmory') {
    return [
      ...new Set(
        redirectUris
          .filter(
            (uri) =>
              /^https?:\/\//.test(uri) && uri.endsWith('/oauth2-callback')
          )
          .map((uri) => `${uri.slice(0, -'/oauth2-callback'.length)}/login`)
      ),
    ];
  }

  if (app !== 'audiobookshelf') {
    return [];
  }

  const uris = new Set<string>();

  for (const uri of redirectUris) {
    const at = uri.indexOf('/auth/openid/');
    if (!/^https?:\/\//.test(uri) || at < 0) {
      continue;
    }

    const prefix = uri.slice(0, at);
    uris.add(`${prefix}/login`);
    if (!prefix.endsWith('/audiobookshelf')) {
      uris.add(`${prefix}/audiobookshelf/login`);
    }
  }

  return [...uris];
};

const toClientMetadata = (client: OidcClientSettings): ClientMetadata => ({
  client_id: client.clientId,
  client_secret: client.clientSecret,
  redirect_uris: client.redirectUris,
  post_logout_redirect_uris: postLogoutRedirectUris(
    client.app,
    client.redirectUris
  ),
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  // Kavita (ASP.NET) and Grimmory send the secret in the body,
  // Audiobookshelf and Komga in the Authorization header
  token_endpoint_auth_method:
    client.app === 'kavita' || client.app === 'grimmory'
      ? 'client_secret_post'
      : 'client_secret_basic',
  // Audiobookshelf's app signs in through a mobile redirect
  application_type: client.redirectUris.some((uri) => !uri.startsWith('http'))
    ? 'native'
    : 'web',
});

// Library names change rarely, Kavita roles name libraries by name
const libraryNameCache = new Map<
  string,
  { names: Record<string, string>; at: number }
>();
const LIBRARY_NAME_TTL = 5 * 60 * 1000;

const libraryNamesFor = async (
  app: OidcApp
): Promise<Record<string, string> | undefined> => {
  if (app !== 'kavita') {
    return undefined;
  }

  const cached = libraryNameCache.get(app);
  if (cached && Date.now() - cached.at < LIBRARY_NAME_TTL) {
    return cached.names;
  }

  const client = getAppClient('kavita');
  if (!client) {
    return {};
  }

  try {
    const names = Object.fromEntries(
      (await client.getLibraries()).map((library) => [library.id, library.name])
    );
    libraryNameCache.set(app, { names, at: Date.now() });
    return names;
  } catch (e) {
    logger.warn('Failed to list Kavita libraries for sign in roles', {
      label: 'OIDC',
      message: (e as Error).message,
    });
    return cached?.names ?? {};
  }
};

const absoluteUrl = (value: string): string | undefined => {
  if (!value) {
    return undefined;
  }
  if (/^https?:\/\//.test(value)) {
    return value;
  }
  const { applicationUrl } = getSettings().main;

  return applicationUrl
    ? `${applicationUrl.replace(/\/+$/, '')}${value.startsWith('/') ? '' : '/'}${value}`
    : undefined;
};

/**
 * Whether a person may sign in to an app with Allseerr: admins always, the
 * others when their access to the app is on
 */
export const canSignInTo = async (
  user: User,
  app: OidcApp
): Promise<boolean> => {
  if (user.hasPermission(Permission.ADMIN)) {
    return true;
  }

  const account = await getRepository(UserAppAccount).findOne({
    where: { user: { id: user.id }, app: accessAppFor(app) },
  });

  return !!account?.enabled;
};

// The routes of a sign in, where a missing account would end in an error page
// instead of the access denied redirect the login prompt gives
const SIGN_IN_ROUTES = new Set(['authorization', 'resume']);

/**
 * Reuses an earlier approval only while the person still has access to the app,
 * so a person whose access was taken away is sent to the login prompt, which
 * turns them away
 */
const loadExistingGrant = async (ctx: KoaContextWithOIDC) => {
  const clientId = ctx.oidc.client?.clientId;
  const grantId =
    ctx.oidc.result?.consent?.grantId ||
    (clientId ? ctx.oidc.session?.grantIdFor(clientId) : undefined);

  if (!grantId || !clientId) {
    return undefined;
  }

  const app = getClientApp(clientId);
  const userId = Number(ctx.oidc.session?.accountId);
  const user = Number.isInteger(userId)
    ? await getRepository(User).findOne({ where: { id: userId } })
    : null;

  if (app && (!user || !(await canSignInTo(user, app)))) {
    return undefined;
  }

  return ctx.oidc.provider.Grant.find(grantId);
};

const findAccount = async (
  ctx: KoaContextWithOIDC,
  sub: string
): Promise<Account | undefined> => {
  const userId = Number(sub);
  const user = Number.isInteger(userId)
    ? await getRepository(User).findOne({ where: { id: userId } })
    : null;

  if (!user) {
    return undefined;
  }

  const clientId = ctx.oidc.client?.clientId;
  const app = clientId ? getClientApp(clientId) : null;

  // A person whose app access was taken away keeps their Allseerr session, so
  // tokens, refreshes and user info check access again. Sign in itself goes
  // through loadExistingGrant, which sends them back to the login prompt
  if (
    app &&
    !SIGN_IN_ROUTES.has(ctx.oidc.route) &&
    !(await canSignInTo(user, app))
  ) {
    return undefined;
  }

  return {
    accountId: sub,
    claims: async () => {
      if (!app) {
        return { sub };
      }

      const account = await getRepository(UserAppAccount).findOne({
        where: { user: { id: user.id }, app: accessAppFor(app) },
      });
      const limit = await getAgeLimit(user);

      return buildOidcClaims(app, {
        userId: user.id,
        displayName: user.displayName,
        username: account?.remoteUsername || appUsernameFor(user),
        email: user.email,
        picture: absoluteUrl(user.avatar),
        isAdmin: user.hasPermission(Permission.ADMIN),
        access: account
          ? {
              enabled: account.enabled,
              libraryIds: account.libraryIds ?? null,
              canDownload: mayDownload(user, account),
            }
          : null,
        libraryNames: await libraryNamesFor(app),
        ageLimit: limit.ageLimit,
        includeUnrated: limit.includeUnrated,
        hiddenTags: hiddenPrivateTags(user.id),
      }) as AccountClaims;
    },
  };
};

const buildProvider = async (
  issuer: string,
  clients: OidcClientSettings[]
): Promise<ProviderType> => {
  const settings = getSettings();
  const instance = new Provider(issuer, {
    adapter: OidcDatabaseAdapter,
    clients: clients.map(toClientMetadata),
    clientDefaults: {
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
    },
    clientAuthMethods: ['client_secret_basic', 'client_secret_post'],
    findAccount,
    loadExistingGrant,
    claims: OIDC_SCOPE_CLAIMS,
    scopes: ['openid', 'offline_access', ...Object.keys(OIDC_SCOPE_CLAIMS)],
    // Apps such as Kavita read the claims from the ID token, not only from
    // the user info endpoint
    conformIdTokenClaims: false,
    cookies: {
      keys: [settings.sessionSecret || settings.clientId],
    },
    jwks: (await getOidcJwks()) as unknown as { keys: never[] },
    features: {
      devInteractions: { enabled: false },
      revocation: { enabled: true },
      userinfo: { enabled: true },
      rpInitiatedLogout: {
        enabled: true,
        // The person already chose to sign out in the app, so the page signs
        // them out of Allseerr's sign in too without asking again
        logoutSource: async (ctx, form) => {
          ctx.type = 'html';
          ctx.body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Signing out</title></head><body style="font-family:sans-serif;padding:2rem"><h1>Signing out</h1>${form.replace(
            '</form>',
            '<input type="hidden" name="logout" value="yes"/><button type="submit">Continue</button></form>'
          )}<script>document.forms[0].submit()</script></body></html>`;
        },
        postLogoutSuccessSource: async (ctx) => {
          ctx.type = 'html';
          ctx.body =
            '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Signed out</title></head><body style="font-family:sans-serif;padding:2rem"><h1>Signed out</h1><p>You can close this page.</p></body></html>';
        },
      },
    },
    pkce: {
      // Confidential apps may skip it, public ones such as the
      // Audiobookshelf app use it
      required: (_ctx, client) => client.tokenEndpointAuthMethod === 'none',
    },
    interactions: {
      url: (_ctx, interaction) => `${OIDC_INTERACTION_PATH}/${interaction.uid}`,
    },
    issueRefreshToken: async (_ctx, client, code) =>
      client.grantTypeAllowed('refresh_token') &&
      code.scopes.has('offline_access'),
    ttl: {
      AccessToken: 60 * 60,
      AuthorizationCode: 10 * 60,
      IdToken: 60 * 60,
      Interaction: 60 * 60,
      Grant: 30 * 24 * 60 * 60,
      Session: 14 * 24 * 60 * 60,
      RefreshToken: 30 * 24 * 60 * 60,
    },
    renderError: async (ctx, out) => {
      ctx.type = 'html';
      ctx.body = `<!doctype html><html><head><meta charset="utf-8"><title>Sign in failed</title></head><body style="font-family:sans-serif;padding:2rem"><h1>Sign in failed</h1><p>${String(
        out.error_description ?? out.error
      ).replace(/[<>&"]/g, '')}</p></body></html>`;
    },
  });

  // Addresses come from the forwarded headers, which the middleware sets
  // from the issuer so they always match the application address
  (instance as unknown as { proxy: boolean }).proxy = true;

  instance.on('server_error', (_ctx, error) => {
    logger.error('OpenID Connect provider error', {
      label: 'OIDC',
      message: error.message,
    });
  });

  return instance;
};

/**
 * The provider, while signing in with Allseerr is on and the application
 * address is set. It is rebuilt when the clients or the address change.
 */
export const getOidcProvider = async (): Promise<ProviderType | null> => {
  const { oidc } = getSettings().userAccess;
  const issuer = getOidcIssuer();

  if (!oidc.enabled || !issuer) {
    return null;
  }

  const clients = oidc.clients.filter(
    (client) => client.enabled && isOidcApp(client.app)
  );
  const key = JSON.stringify({
    issuer,
    trustProxy: getSettings().network.trustProxy,
    clients,
  });

  if (provider?.key !== key) {
    provider = { key, instance: await buildProvider(issuer, clients) };
  }

  return provider.instance;
};

export const resetOidcProvider = (): void => {
  provider = undefined;
  libraryNameCache.clear();
};

/**
 * Express middleware that hands /oidc to the provider, or answers 404 while
 * signing in with Allseerr is off
 */
export const oidcMiddleware = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const instance = await getOidcProvider();

    if (!instance) {
      res.status(404).json({ message: 'Sign in with Allseerr is off.' });
      return;
    }

    // The endpoints must share the issuer's address even when the reverse
    // proxy's headers are not trusted, or apps are sent to http addresses
    const issuer = new URL(getOidcIssuer() as string);
    req.headers['x-forwarded-proto'] = issuer.protocol.replace(':', '');
    req.headers['x-forwarded-host'] = issuer.host;
    if (!getSettings().network.trustProxy) {
      delete req.headers['x-forwarded-for'];
    }

    instance.callback()(req, res);
  } catch (e) {
    next(e);
  }
};
