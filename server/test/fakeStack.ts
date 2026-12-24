import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-ins for the apps of a media stack: a Servarr app (Sonarr, Radarr,
 * Lidarr, Prowlarr, Readarr, Chaptarr, Talearr), NZBGet, SABnzbd and
 * Cleanuparr. Each answers the read-only calls the stack flow makes, shaped
 * like the real app's answers, from the options it was started with.
 */

export interface FakeDownloadClient {
  id: number;
  name: string;
  enable: boolean;
  protocol: 'usenet' | 'torrent';
  implementation: string;
  removeFailedDownloads: boolean;
  removeCompletedDownloads: boolean;
  fields?: { name: string; value: unknown }[];
}
export interface FakeProwlarrApplication {
  id: number;
  name: string;
  implementation: string;
  syncLevel: 'disabled' | 'addOnly' | 'fullSync';
  fields: { name: string; value: unknown }[];
}
export interface FakeArrOptions {
  app:
    | 'Sonarr'
    | 'Radarr'
    | 'Lidarr'
    | 'Prowlarr'
    | 'Readarr'
    | 'Chaptarr'
    | 'Talearr';
  apiVersion: 'v1' | 'v3';
  apiKey: string;
  version?: string;
  instanceName?: string;
  urlBase?: string;
  auth?: 'none' | 'localBypass' | 'required';
  rootFolders?: {
    id: number;
    path: string;
    accessible?: boolean;
    freeSpace?: number;
  }[];
  qualityProfiles?: { id: number; name: string }[];
  metadataProfiles?: { id: number; name: string }[];
  tags?: { id: number; label: string }[];
  downloadConfig?: {
    enableCompletedDownloadHandling: boolean;
    autoRedownloadFailed: boolean;
    /** Older apps do not have this one */
    autoRedownloadFailedFromInteractiveSearch?: boolean;
  };
  downloadClients?: FakeDownloadClient[];
  applications?: FakeProwlarrApplication[];
  indexers?: { id: number; name: string; enable: boolean }[];
  health?: { source: string; type: 'warning' | 'error'; message: string }[];
}
export interface FakeNzbgetOptions {
  username: string;
  password: string;
  version?: string;
  config?: { Name: string; Value: string }[];
  extensions?: {
    Entry: string;
    Name: string;
    DisplayName?: string;
    Version?: string;
  }[];
  runnableEntries?: string[];
}
export interface FakeCleanuparrOptions {
  apiKey: string;
  bypass?: boolean;
  setupCompleted?: boolean;
  version?: string;
  arrs?: Partial<
    Record<
      'sonarr' | 'radarr' | 'lidarr' | 'readarr' | 'whisparr' | 'chaptarr',
      { id: string; enabled: boolean; name: string; url: string }[]
    >
  >;
  queueCleaner?: {
    enabled: boolean;
    maxStrikes?: number;
    ignorePrivate?: boolean;
    deletePrivate?: boolean;
  };
  downloadClients?: {
    id: string;
    enabled: boolean;
    name: string;
    typeName: string;
    host?: string;
  }[];
  unsupportedTypes?: string[];
}
interface FakeServer<O> {
  url: string;
  close(): Promise<void>;
  calls: { method: string; path: string; body: unknown }[];
  options: O;
}
export type FakeArr = FakeServer<FakeArrOptions>;
export type FakeNzbget = FakeServer<FakeNzbgetOptions>;
export type FakeCleanuparr = FakeServer<FakeCleanuparrOptions>;
interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  text?: string;
}
const start = async <O>(
  options: O,
  handle: (req: IncomingMessage, url: URL, body: unknown) => Reply
): Promise<FakeServer<O>> => {
  const calls: FakeServer<O>['calls'] = [];
  const server = createServer(async (req, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    let body: unknown;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    calls.push({ method: req.method ?? 'GET', path: url.pathname, body });
    const reply = handle(req, url, body);
    res.statusCode = reply.status;
    for (const [key, value] of Object.entries(reply.headers ?? {}))
      res.setHeader(key, value);
    if (reply.text !== undefined) res.end(reply.text);
    else if (reply.body !== undefined) {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(reply.body));
    } else res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    options,
    calls,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
};
const masked = <T extends { fields?: { name: string; value: unknown }[] }>(
  items: T[]
) =>
  items.map((item) => ({
    ...item,
    ...(item.fields
      ? {
          fields: item.fields.map((field) => ({
            ...field,
            value: /^(password|apikey)$/i.test(field.name)
              ? '********'
              : field.value,
          })),
        }
      : {}),
  }));
const missing = (): Reply => ({ status: 404, body: { error: 'NotFound' } });
export const startFakeArr = (options: FakeArrOptions): Promise<FakeArr> =>
  start(options, (req, url) => {
    const base = options.urlBase ?? '';
    if (base && !url.pathname.startsWith(base))
      return {
        status: 307,
        headers: { Location: `${base}${url.pathname}${url.search}` },
      };
    const path = url.pathname.slice(base.length);
    const auth = options.auth ?? 'localBypass';
    const version = options.version ?? '4.0.0.0';
    const instanceName = options.instanceName ?? options.app;
    if (req.method === 'GET' && path === '/ping')
      return { status: 200, body: { status: 'OK' } };
    if (req.method === 'GET' && path === '/login')
      return {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
        text: `<!doctype html><html><head><title>Login - ${options.app}</title></head><body></body></html>`,
      };
    if (req.method === 'GET' && path === '/initialize.json')
      return auth === 'required'
        ? { status: 401 }
        : {
            status: 200,
            body: {
              apiRoot: `${base}/api/${options.apiVersion}`,
              apiKey: options.apiKey,
              version,
              instanceName,
              urlBase: base,
              branch: 'main',
              analytics: false,
            },
          };
    const prefix = `/api/${options.apiVersion}/`;
    if (!path.startsWith(prefix)) return missing();
    if (
      req.headers['x-api-key'] !== options.apiKey &&
      url.searchParams.get('apikey') !== options.apiKey
    )
      return { status: 401, body: { error: 'Unauthorized' } };
    if (req.method !== 'GET') return missing();
    let body: unknown;
    switch (path.slice(prefix.length)) {
      case 'system/status':
        body = {
          appName: options.app,
          instanceName,
          version,
          urlBase: base,
          authentication: auth === 'none' ? 'none' : 'forms',
          isDocker: true,
          branch: 'main',
        };
        break;
      case 'rootfolder':
        body = (options.rootFolders ?? []).map((item) => ({
          ...item,
          accessible: item.accessible ?? true,
          freeSpace: item.freeSpace ?? 0,
        }));
        break;
      case 'qualityprofile':
        body = options.qualityProfiles ?? [];
        break;
      case 'metadataprofile':
        if (!options.metadataProfiles) return missing();
        body = options.metadataProfiles;
        break;
      case 'tag':
        body = options.tags ?? [];
        break;
      case 'config/downloadclient':
        body = {
          id: 1,
          downloadClientWorkingFolders: '_UNPACK_|_FAILED_',
          ...(options.downloadConfig ?? {
            enableCompletedDownloadHandling: false,
            autoRedownloadFailed: false,
            autoRedownloadFailedFromInteractiveSearch: false,
          }),
        };
        break;
      case 'downloadclient':
        body = masked(options.downloadClients ?? []);
        break;
      case 'health':
        body = options.health ?? [];
        break;
      case 'applications':
        if (!options.applications) return missing();
        body = masked(options.applications);
        break;
      case 'indexer':
        body = options.indexers ?? [];
        break;
      default:
        return missing();
    }
    return { status: 200, body };
  });
export const startFakeNzbget = (
  options: FakeNzbgetOptions
): Promise<FakeNzbget> =>
  start(options, (req, url, body) => {
    const version = options.version ?? '26.3';
    const headers = { Server: `nzbget-${version}` };
    if (
      req.headers.authorization !==
      `Basic ${Buffer.from(`${options.username}:${options.password}`).toString('base64')}`
    )
      return {
        status: 401,
        headers: { ...headers, 'WWW-Authenticate': 'Basic realm="NZBGet"' },
      };
    if (req.method !== 'POST' || url.pathname !== '/jsonrpc')
      return { status: 404, headers };
    const rpc = (body ?? {}) as { method?: string; params?: unknown[] };
    const error = (code: number, message: string): Reply => ({
      status: 200,
      headers,
      body: { version: '1.1', error: { name: 'JSONRPCError', code, message } },
    });
    let result: unknown;
    switch (rpc.method) {
      case 'version':
        result = version;
        break;
      case 'config':
      case 'loadconfig':
        result = options.config ?? [];
        break;
      case 'loadextensions':
        if (Number.parseInt(version, 10) < 23)
          return error(1, 'Invalid procedure');
        result = options.extensions ?? [];
        break;
      case 'testextension':
        if (
          !(options.runnableEntries ?? ['main.py']).includes(
            String(rpc.params?.[0])
          )
        )
          return error(2, 'Failed to find the corresponding executor');
        result = true;
        break;
      default:
        return error(1, 'Invalid procedure');
    }
    return { status: 200, headers, body: { version: '1.1', result } };
  });
export const startFakeSabnzbd = (options: { version?: string } = {}) =>
  start(options, (req, url) =>
    req.method === 'GET' && url.pathname === '/api'
      ? {
          status: 200,
          body:
            url.searchParams.get('mode') === 'version'
              ? { version: options.version ?? '4.5.1' }
              : { status: false, error: 'API Key Required' },
        }
      : { status: 404 }
  );
export const startFakeCleanuparr = (
  options: FakeCleanuparrOptions
): Promise<FakeCleanuparr> =>
  start(options, (req, url) => {
    if (req.method === 'GET' && url.pathname === '/health')
      return {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
        text: 'Healthy',
      };
    if (req.method === 'GET' && url.pathname === '/api/auth/status')
      return {
        status: 200,
        body: {
          setupCompleted: options.setupCompleted ?? true,
          authBypassActive: options.bypass === true,
        },
      };
    if (
      !options.bypass &&
      req.headers['x-api-key'] !== options.apiKey &&
      url.pathname.startsWith('/api/')
    )
      return { status: 401 };
    if (req.method !== 'GET') return { status: 404 };
    if (url.pathname === '/api/status')
      return {
        status: 200,
        body: { application: { version: options.version ?? '2.11.5.0' } },
      };
    if (url.pathname === '/api/configuration/queue_cleaner') {
      const q = options.queueCleaner;
      return {
        status: 200,
        body: {
          enabled: q?.enabled ?? false,
          cronExpression: '0 0/10 * * * ?',
          failedImport: {
            maxStrikes: q?.maxStrikes ?? 3,
            ignorePrivate: q?.ignorePrivate ?? true,
            deletePrivate: q?.deletePrivate ?? false,
          },
        },
      };
    }
    if (url.pathname === '/api/configuration/download_client')
      return { status: 200, body: { clients: options.downloadClients ?? [] } };
    const match = url.pathname.match(/^\/api\/configuration\/([^/]+)$/);
    if (match) {
      const type = match[1];
      if (options.unsupportedTypes?.includes(type)) return { status: 404 };
      const arrs = options.arrs as
        | Record<
            string,
            | { id: string; enabled: boolean; name: string; url: string }[]
            | undefined
          >
        | undefined;
      return {
        status: 200,
        body: {
          id: `cfg-${type}`,
          type,
          failedImportMaxStrikes: 3,
          instances: (arrs?.[type] ?? []).map((item) => ({
            ...item,
            apiKey: '********',
          })),
        },
      };
    }
    return { status: 404 };
  });
