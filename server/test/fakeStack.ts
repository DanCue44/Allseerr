import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-ins for the apps of a media stack: a Servarr app (Sonarr, Radarr,
 * Lidarr, Prowlarr, Readarr, Chaptarr, Talearr), NZBGet, SABnzbd and
 * Cleanuparr. Each answers the calls the stack flow makes, shaped like the
 * real app's answers, from the options it was started with. A change that is
 * sent to one ends up in those options, following the rules the real app
 * has for it.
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
    /** Talearr and Chaptarr: 1 for audiobooks, 2 for ebooks, 0 for both */
    folderType?: number;
  }[];
  qualityProfiles?: {
    id: number;
    name: string;
    /** Talearr and Chaptarr */
    profileType?: 'ebook' | 'audiobook';
  }[];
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
  indexers?: FakeIndexer[];
  health?: { source: string; type: 'warning' | 'error'; message: string }[];
  /** An older app, which cannot change several download clients at once */
  noBulkEdit?: boolean;
  /** Prowlarr: why it turns a link down when it tries it */
  linkProblem?: string;
  /** Prowlarr: called after it has added a link, as it starts to fill it */
  onLinked?: (application: FakeProwlarrApplication) => void;
  /** Answers a write itself, for a failure the options do not cover */
  onWrite?: (method: string, path: string) => FakeReply | undefined;
}
export interface FakeIndexer {
  id: number;
  name: string;
  enable: boolean;
  implementation?: string;
  fields?: { name: string; value: unknown }[];
}
interface FakeExtension {
  Entry: string;
  Name: string;
  DisplayName?: string;
  Version?: string;
}
export interface FakeNzbgetOptions {
  /** What only the running program knows, such as AppDir and ConfigFile */
  builtIn?: { Name: string; Value: string }[];
  username: string;
  password: string;
  version?: string;
  /** What it runs with */
  config?: { Name: string; Value: string }[];
  /** What is in its config file (default: the same) */
  file?: { Name: string; Value: string }[];
  extensions?: FakeExtension[];
  runnableEntries?: string[];
  /** Why it cannot install an extension */
  installProblem?: string;
  /** Its config file cannot be written */
  readOnly?: boolean;
  /** How long a restart takes, in ms. Never comes back with Infinity. */
  restart?: number;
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
export interface FakeReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  text?: string;
  /** No answer at all: the connection is dropped */
  drop?: boolean;
}
type Reply = FakeReply;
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
    if (reply.drop) {
      req.socket.destroy();
      return;
    }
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
/** How the arrs and Prowlarr turn a change down */
const refused = (propertyName: string, errorMessage: string): Reply => ({
  status: 400,
  body: [{ propertyName, errorMessage, severity: 'error' }],
});
/** The fields as sent, where a masked secret means "the one you have" */
const unmasked = (
  sent: { name: string; value: unknown }[] = [],
  had: { name: string; value: unknown }[] = []
) =>
  sent.map(({ name, value }) => ({
    name,
    value:
      value === '********'
        ? had.find((field) => field.name === name)?.value
        : value,
  }));
const PROWLARR_TYPES = ['Lidarr', 'Radarr', 'Readarr', 'Sonarr'];
const nextId = (items: { id: number }[]): number =>
  Math.max(0, ...items.map((item) => item.id)) + 1;

/** A change to an arr or Prowlarr. `path` starts after the API version. */
const writeToArr = (
  options: FakeArrOptions,
  method: string,
  path: string,
  sent: unknown
): Reply => {
  const body = (sent ?? {}) as Record<string, unknown>;
  const accepted = (answer: unknown): Reply => ({ status: 202, body: answer });
  const [resource, last] = [
    path.replace(/\/[^/]*$/, ''),
    path.split('/').pop() ?? '',
  ];
  const id = Number(last);

  if (method === 'PUT' && resource === 'config/downloadclient') {
    // Every property is saved as sent, and one that is missing is off
    options.downloadConfig = {
      enableCompletedDownloadHandling:
        body.enableCompletedDownloadHandling === true,
      autoRedownloadFailed: body.autoRedownloadFailed === true,
      autoRedownloadFailedFromInteractiveSearch:
        body.autoRedownloadFailedFromInteractiveSearch === true,
    };
    return accepted(body);
  }

  const clients = options.downloadClients ?? [];
  if (method === 'PUT' && path === 'downloadclient/bulk') {
    if (options.noBulkEdit) return { status: 405 };
    const ids = (body.ids ?? []) as number[];
    if (ids.length === 0)
      return { status: 400, body: { message: 'ids must be provided' } };
    const changed = clients.filter((client) => ids.includes(client.id));
    for (const client of changed) {
      if (typeof body.removeFailedDownloads === 'boolean')
        client.removeFailedDownloads = body.removeFailedDownloads;
    }
    return accepted(masked(changed));
  }
  if (method === 'PUT' && resource === 'downloadclient') {
    const index = clients.findIndex((client) => client.id === id);
    if (index === -1) return missing();
    const client = body as unknown as FakeDownloadClient;
    clients[index] = {
      ...client,
      id,
      fields: unmasked(client.fields, clients[index].fields),
    };
    return accepted(client);
  }

  if (method === 'DELETE' && resource === 'indexer') {
    if (!options.indexers?.some((indexer) => indexer.id === id))
      return missing();
    options.indexers = options.indexers.filter((indexer) => indexer.id !== id);
    return { status: 200, body: {} };
  }

  const applications = options.applications;
  if (!applications) return missing();
  const link = body as unknown as FakeProwlarrApplication;
  if (method === 'POST' && path === 'applications') {
    if (
      applications.some(
        (entry) => entry.name.toLowerCase() === String(link.name).toLowerCase()
      )
    )
      return refused('Name', 'Should be unique');
    if (options.linkProblem) return refused('BaseUrl', options.linkProblem);
    const added = {
      id: nextId(applications),
      name: link.name,
      implementation: link.implementation,
      syncLevel: link.syncLevel,
      fields: link.fields,
    };
    applications.push(added);
    options.onLinked?.(added);
    return { status: 201, body: masked([added])[0] };
  }
  const index = applications.findIndex((entry) => entry.id === id);
  if (resource !== 'applications' || index === -1) return missing();
  if (method === 'PUT') {
    if (options.linkProblem) return refused('BaseUrl', options.linkProblem);
    applications[index] = {
      ...applications[index],
      name: link.name,
      syncLevel: link.syncLevel,
      fields: unmasked(link.fields, applications[index].fields),
    };
    return accepted(masked([applications[index]])[0]);
  }
  if (method === 'DELETE') {
    // The indexers it added stay in the arr
    applications.splice(index, 1);
    return { status: 200, body: {} };
  }
  return missing();
};

export const startFakeArr = (options: FakeArrOptions): Promise<FakeArr> =>
  start(options, (req, url, sent) => {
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
    // Talearr says it is Chaptarr, and tells the rest beside it
    const isTalearr = options.app === 'Talearr';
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
              ...(isTalearr
                ? { productName: 'Talearr', talearrVersion: '0.18.93' }
                : {}),
            },
          };
    const prefix = `/api/${options.apiVersion}/`;
    if (!path.startsWith(prefix)) return missing();
    if (
      req.headers['x-api-key'] !== options.apiKey &&
      url.searchParams.get('apikey') !== options.apiKey
    )
      return { status: 401, body: { error: 'Unauthorized' } };
    const resource = path.slice(prefix.length);
    if (req.method !== 'GET')
      return (
        options.onWrite?.(req.method ?? '', resource) ??
        writeToArr(options, req.method ?? '', resource, sent)
      );
    let body: unknown;
    switch (resource) {
      case 'system/status':
        body = {
          appName: isTalearr ? 'Chaptarr' : options.app,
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
      case 'applications/schema':
        if (!options.applications) return missing();
        body = PROWLARR_TYPES.map((implementation) => ({
          name: '',
          implementation,
          implementationName: implementation,
          configContract: `${implementation}Settings`,
          syncLevel: 'disabled',
          tags: [],
          fields: [
            { name: 'prowlarrUrl', value: 'http://localhost:9696' },
            { name: 'baseUrl', value: 'http://localhost:1' },
            { name: 'apiKey', value: '' },
            { name: 'syncCategories', value: [2000, 2010] },
          ],
        }));
        break;
      case 'indexer':
        body = masked(options.indexers ?? []);
        break;
      default: {
        const id = /^applications\/(\d+)$/.exec(resource)?.[1];
        const application = options.applications?.find(
          (entry) => entry.id === Number(id)
        );
        if (!application) return missing();
        body = masked([application])[0];
      }
    }
    return { status: 200, body };
  });
export const startFakeNzbget = (
  options: FakeNzbgetOptions
): Promise<FakeNzbget> => {
  let backAt: number | undefined;
  // Extensions on its disk that it has not looked at yet
  let installed: FakeExtension[] = [];
  const lookAtDisk = () => {
    options.extensions = [...(options.extensions ?? []), ...installed];
    installed = [];
  };

  return start(options, (req, url, body) => {
    if (backAt !== undefined) {
      if (Date.now() < backAt) return { status: 0, drop: true };
      // Back again, with what is in the file
      backAt = undefined;
      options.config = options.file ?? options.config;
      lookAtDisk();
    }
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
        // What it runs with: its own values too, and the names filled in
        result = [...(options.config ?? []), ...(options.builtIn ?? [])].map(
          ({ Name, Value }) => ({
            Name,
            Value: Value.replace(
              /\$\{(\w+)\}/g,
              (whole, name) =>
                options.builtIn?.find((entry) => entry.Name === name)?.Value ??
                whole
            ),
          })
        );
        break;
      case 'loadconfig':
        result = options.file ?? options.config ?? [];
        break;
      case 'saveconfig':
        // The whole file: an option that is not sent is gone
        if (!options.readOnly)
          options.file = rpc.params?.[0] as FakeNzbgetOptions['file'];
        result = !options.readOnly;
        break;
      case 'reload':
        backAt = Date.now() + (options.restart ?? 20);
        result = true;
        break;
      case 'loadextensions':
        if (Number.parseInt(version, 10) < 23)
          return error(1, 'Invalid procedure');
        if (rpc.params?.[0] === true) lookAtDisk();
        result = options.extensions ?? [];
        break;
      case 'downloadextension':
        if (options.installProblem) return error(3, options.installProblem);
        installed.push({ Entry: 'main.py', Name: String(rpc.params?.[1]) });
        result = true;
        break;
      case 'deleteextension': {
        const name = String(rpc.params?.[0]);
        if (!options.extensions?.some((entry) => entry.Name === name))
          return error(2, `Deletion failed: Extension '${name}' not found`);
        options.extensions = options.extensions.filter(
          (entry) => entry.Name !== name
        );
        result = true;
        break;
      }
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
};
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
