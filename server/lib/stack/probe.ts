import type {
  StackAppDefinition,
  StackAppFamily,
  StackAppKind,
} from '@server/lib/stack/apps';
import {
  STACK_APPS,
  servarrKindFromName,
  servarrKindFromStatus,
} from '@server/lib/stack/apps';
import { pinnedAgents } from '@server/lib/stack/network';
import { proxyRequestInterceptor } from '@server/utils/customProxyAgent';
import type { AxiosInstance, AxiosResponse } from 'axios';
import axios from 'axios';

/**
 * Works out which app, if any, answers at an address, without a login.
 *
 * - Sonarr, Radarr, Lidarr, Prowlarr, Talearr, Chaptarr and Readarr answer
 *   `/ping` and serve `/login` to anyone; the login page's title names the
 *   app. With a URL base they redirect `/ping` to `/<base>/ping`.
 * - They also serve `/initialize.json`, which holds the API key, to their own
 *   web page. An app that does not ask local addresses for a login serves it
 *   to any local caller, Allseerr included. One that wants a login answers
 *   401, and the key has to be pasted.
 * - NZBGet names itself in the `Server` header of every answer.
 * - SABnzbd answers `api?mode=version` without a key.
 * - Cleanuparr answers `api/auth/status` without a key.
 */

export type ProbeAccess =
  /** The app answers without a key or login */
  | 'open'
  /** The app handed over its API key */
  | 'key_found'
  /** The app wants an API key, which has to be pasted */
  | 'key_needed'
  /** The app wants a user name and password */
  | 'login_needed';

export interface ProbedApp {
  kind: StackAppKind;
  family: StackAppFamily;
  label: string;
  /** Where the app answers, with its URL base and no trailing slash */
  url: string;
  urlBase: string;
  apiVersion?: 'v1' | 'v3';
  version?: string;
  instanceName?: string;
  access: ProbeAccess;
  /** Only ever kept on the server */
  apiKey?: string;
  /** The key was pasted by the admin, not handed over by the app */
  keyTyped?: boolean;
  /** NZBGet's login, once the admin gave it and it worked. Server only. */
  login?: { username: string; password: string };
  /**
   * The addresses the host name stood for when it was checked to be local.
   * Later calls to an app Allseerr found by itself go to these and nowhere
   * else. Missing for an address the admin typed or saved. Server only.
   */
  addresses?: string[];
}

export interface ProbeOptions {
  /** Per request, in ms */
  timeout?: number;
  catalog?: StackAppDefinition[];
  /**
   * A path the admin typed after the host (`/sonarr`), for an app that only
   * answers under it, as behind a reverse proxy
   */
  basePath?: string;
  /**
   * Whether to take the API key a Servarr app hands to callers it does not
   * ask for a login (default: yes). Without it every app needs its key pasted.
   */
  readKeys?: boolean;
  /**
   * The addresses the host was looked up as and checked to be local. The
   * probe then connects to these directly: the name is not looked up a
   * second time, and no outbound proxy is used.
   */
  addresses?: string[];
}

const DEFAULT_TIMEOUT = 1500;
// The pages and files read here are a few KB. Anything far larger is not
// one of the apps, and is not worth holding in memory.
const MAX_ANSWER_BYTES = 512 * 1024;

const createClient = (timeout: number, addresses?: string[]): AxiosInstance => {
  const pinned = !!addresses && addresses.length > 0;
  const client = axios.create({
    timeout,
    // A redirect is read, never followed: it must not lead somewhere else
    maxRedirects: 0,
    maxContentLength: MAX_ANSWER_BYTES,
    validateStatus: () => true,
    responseType: 'text',
    transformResponse: (data) => data,
    ...(pinned ? { ...pinnedAgents(addresses), proxy: false as const } : {}),
  });
  if (!pinned) {
    // An address the admin typed or saved goes the way every other service
    // call does
    client.interceptors.request.use(proxyRequestInterceptor);
  }
  return client;
};

const fetchText = async (
  client: AxiosInstance,
  url: string,
  headers?: Record<string, string>
): Promise<AxiosResponse<string> | null> => {
  try {
    return await client.get<string>(url, { headers });
  } catch {
    return null;
  }
};

const parseJson = (text: unknown): Record<string, unknown> | null => {
  if (typeof text !== 'string' || !text) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const isPingAnswer = (response: AxiosResponse<string> | null): boolean =>
  response?.status === 200 &&
  String(parseJson(response.data)?.status ?? '').toLowerCase() === 'ok';

/**
 * The URL base a redirect of `/ping` points at, when it stays on the same
 * host and port: `/sonarr/ping` gives `/sonarr`
 */
export const urlBaseFromRedirect = (
  origin: string,
  location: string | undefined
): string | undefined => {
  if (!location) {
    return undefined;
  }
  try {
    const target = new URL(location, origin);
    if (target.origin !== new URL(origin).origin) {
      return undefined;
    }
    const match = /^(\/.+)\/ping\/?$/.exec(target.pathname);
    return match ? match[1].replace(/\/+$/, '') : undefined;
  } catch {
    return undefined;
  }
};

/** The app named in a Servarr login page's title: "Login - Sonarr" */
export const appNameFromLoginPage = (html: unknown): string | undefined => {
  if (typeof html !== 'string') {
    return undefined;
  }
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? '';
  return /^\s*Login\s*-\s*(.+?)\s*$/i.exec(title)?.[1];
};

const definitionFor = (
  kind: StackAppKind,
  catalog: StackAppDefinition[]
): StackAppDefinition | undefined =>
  catalog.find((app) => app.kind === kind) ??
  STACK_APPS.find((app) => app.kind === kind);

const probeServarr = async (
  client: AxiosInstance,
  origin: string,
  urlBase: string,
  catalog: StackAppDefinition[],
  readKeys: boolean
): Promise<ProbedApp | null> => {
  const url = `${origin}${urlBase}`;

  const login = await fetchText(client, `${url}/login`);
  let kind = servarrKindFromName(appNameFromLoginPage(login?.data));

  // The file the app's own web page loads. Served without a login only when
  // the app is set not to ask local addresses for one.
  const initialize = readKeys
    ? await fetchText(client, `${url}/initialize.json`)
    : null;
  const settings =
    initialize?.status === 200 ? parseJson(initialize.data) : null;
  const apiKey = text(settings?.apiKey);
  // "/api/v3", or "/sonarr/api/v3" with a URL base
  const apiRoot = /\/api\/(v1|v3)$/.exec(text(settings?.apiRoot) ?? '')?.[1];
  let apiVersion: 'v1' | 'v3' | undefined =
    apiRoot === 'v3' ? 'v3' : apiRoot === 'v1' ? 'v1' : undefined;
  let version = text(settings?.version);
  let instanceName = text(settings?.instanceName);
  let keyWorks = false;

  if (apiKey) {
    // The app's own word on what it is, which also proves the key works
    for (const candidate of apiVersion
      ? [apiVersion]
      : (['v3', 'v1'] as const)) {
      const status = await fetchText(
        client,
        `${url}/api/${candidate}/system/status`,
        { 'X-Api-Key': apiKey }
      );
      const body = status?.status === 200 ? parseJson(status.data) : null;
      if (body) {
        keyWorks = true;
        apiVersion = candidate;
        version = text(body.version) ?? version;
        instanceName = text(body.instanceName) ?? instanceName;
        kind = servarrKindFromStatus(text(body.appName), instanceName) ?? kind;
        break;
      }
    }
  }

  if (!kind) {
    // Something that speaks like a Servarr app but is none we know
    return null;
  }

  const definition = definitionFor(kind, catalog);
  if (!definition) {
    return null;
  }
  if (kind === 'talearr') {
    // Its own version, not that of the Chaptarr it is based on
    version = text(settings?.talearrVersion) ?? version;
  }

  return {
    kind,
    family: 'servarr',
    label: definition.label,
    url,
    urlBase,
    apiVersion: apiVersion ?? definition.apiVersion,
    version,
    instanceName,
    access: keyWorks ? 'key_found' : 'key_needed',
    apiKey: keyWorks ? apiKey : undefined,
  };
};

/**
 * Identifies the app at `origin` (`http://host:port`, no path). Null when
 * nothing answers there or the answer is no app the flow knows.
 */
export const probeOrigin = async (
  origin: string,
  options: ProbeOptions = {}
): Promise<ProbedApp | null> => {
  const found = await identifyOrigin(origin, options);
  // Kept with the app, so later calls reach the address that was checked
  return found && options.addresses?.length
    ? { ...found, addresses: options.addresses }
    : found;
};

const identifyOrigin = async (
  origin: string,
  options: ProbeOptions
): Promise<ProbedApp | null> => {
  const catalog = options.catalog ?? STACK_APPS;
  const client = createClient(
    options.timeout ?? DEFAULT_TIMEOUT,
    options.addresses
  );
  const base = origin.replace(/\/+$/, '');
  const readKeys = options.readKeys !== false;

  if (
    options.basePath &&
    isPingAnswer(await fetchText(client, `${base}${options.basePath}/ping`))
  ) {
    return probeServarr(client, base, options.basePath, catalog, readKeys);
  }

  const ping = await fetchText(client, `${base}/ping`);
  if (!ping) {
    // Nothing listens there
    return null;
  }

  const server = String(ping.headers?.server ?? '');
  const nzbget = /^nzbget-(.+)$/i.exec(server);
  if (nzbget) {
    const definition = definitionFor('nzbget', catalog);
    return definition
      ? {
          kind: 'nzbget',
          family: 'nzbget',
          label: definition.label,
          url: base,
          urlBase: '',
          version: nzbget[1],
          access: 'login_needed',
        }
      : null;
  }

  if (isPingAnswer(ping)) {
    return probeServarr(client, base, '', catalog, readKeys);
  }

  if ([301, 302, 307, 308].includes(ping.status)) {
    const urlBase = urlBaseFromRedirect(
      base,
      String(ping.headers?.location ?? '')
    );
    if (
      urlBase &&
      isPingAnswer(await fetchText(client, `${base}${urlBase}/ping`))
    ) {
      return probeServarr(client, base, urlBase, catalog, readKeys);
    }
  }

  const sabnzbd = await fetchText(
    client,
    `${base}/api?mode=version&output=json`
  );
  const sabVersion =
    sabnzbd?.status === 200
      ? text(parseJson(sabnzbd.data)?.version)
      : undefined;
  if (sabVersion) {
    const definition = definitionFor('sabnzbd', catalog);
    return definition
      ? {
          kind: 'sabnzbd',
          family: 'sabnzbd',
          label: definition.label,
          url: base,
          urlBase: '',
          version: sabVersion,
          access: 'key_needed',
        }
      : null;
  }

  const cleanuparr = await fetchText(client, `${base}/api/auth/status`);
  const authStatus =
    cleanuparr?.status === 200 ? parseJson(cleanuparr.data) : null;
  if (authStatus && typeof authStatus.setupCompleted === 'boolean') {
    const definition = definitionFor('cleanuparr', catalog);
    return definition
      ? {
          kind: 'cleanuparr',
          family: 'cleanuparr',
          label: definition.label,
          url: base,
          urlBase: '',
          access: authStatus.authBypassActive === true ? 'open' : 'key_needed',
        }
      : null;
  }

  return null;
};

/**
 * Checks a Servarr app with a key the admin pasted: the app's kind, version
 * and name when the key works, null when it does not
 */
export const probeServarrWithKey = async (
  url: string,
  apiKey: string,
  options: ProbeOptions = {}
): Promise<Pick<
  ProbedApp,
  'kind' | 'label' | 'apiVersion' | 'version' | 'instanceName'
> | null> => {
  const catalog = options.catalog ?? STACK_APPS;
  const client = createClient(
    options.timeout ?? DEFAULT_TIMEOUT,
    options.addresses
  );

  for (const apiVersion of ['v3', 'v1'] as const) {
    const status = await fetchText(
      client,
      `${url.replace(/\/+$/, '')}/api/${apiVersion}/system/status`,
      { 'X-Api-Key': apiKey }
    );
    const body = status?.status === 200 ? parseJson(status.data) : null;
    const instanceName = text(body?.instanceName);
    const kind = servarrKindFromStatus(text(body?.appName), instanceName);
    const definition = kind ? definitionFor(kind, catalog) : undefined;
    if (body && kind && definition) {
      const initialize =
        kind === 'talearr'
          ? await fetchText(
              client,
              `${url.replace(/\/+$/, '')}/initialize.json`,
              { 'X-Api-Key': apiKey }
            )
          : null;
      const own =
        initialize?.status === 200 ? parseJson(initialize.data) : null;
      return {
        kind,
        label: definition.label,
        apiVersion,
        version: text(own?.talearrVersion) ?? text(body.version),
        instanceName,
      };
    }
  }

  return null;
};
