import type { StackAppKind } from '@server/lib/stack/apps';
import { pinnedAgents } from '@server/lib/stack/network';
import { proxyRequestInterceptor } from '@server/utils/customProxyAgent';
import type { AxiosInstance } from 'axios';
import axios from 'axios';

/**
 * Reads what an arr is set to right now: folders, profiles, download
 * clients and how it handles failed downloads. Read only. It is the
 * connection test of the stack flow and the input of its checks.
 */

export interface ArrConnection {
  kind: StackAppKind;
  /** With the URL base, no trailing slash */
  url: string;
  apiKey: string;
  apiVersion: 'v1' | 'v3';
  /**
   * For an app Allseerr found by itself: the addresses its host name was
   * checked as. The key is then sent to these and nowhere else.
   */
  addresses?: string[];
}

export type ArrReadFailure = 'unauthorized' | 'unreachable' | 'unexpected';

export class ArrReadError extends Error {
  constructor(
    public readonly reason: ArrReadFailure,
    public readonly status?: number
  ) {
    super(`The app could not be read: ${reason}`);
    this.name = 'ArrReadError';
  }
}

const DEFAULT_TIMEOUT = 8000;

/**
 * The HTTP client of one arr. A redirect is never followed, so the key
 * cannot be carried to another address.
 */
export const createArrClient = (
  connection: ArrConnection,
  timeout = DEFAULT_TIMEOUT
): AxiosInstance => {
  const pinned = !!connection.addresses && connection.addresses.length > 0;
  const client = axios.create({
    baseURL: `${connection.url.replace(/\/+$/, '')}/api/${
      connection.apiVersion
    }`,
    timeout,
    maxRedirects: 0,
    validateStatus: () => true,
    headers: { 'X-Api-Key': connection.apiKey },
    ...(pinned
      ? { ...pinnedAgents(connection.addresses ?? []), proxy: false as const }
      : {}),
  });
  if (!pinned) {
    client.interceptors.request.use(proxyRequestInterceptor);
  }
  return client;
};

export class ArrReader {
  private client: AxiosInstance;

  constructor(connection: ArrConnection, timeout = DEFAULT_TIMEOUT) {
    this.client = createArrClient(connection, timeout);
  }

  /** The answer of a GET, or undefined when the app has no such route */
  public async getOptional<T>(path: string): Promise<T | undefined> {
    let response;
    try {
      response = await this.client.get<T>(`/${path}`);
    } catch {
      throw new ArrReadError('unreachable');
    }

    if (response.status === 401 || response.status === 403) {
      throw new ArrReadError('unauthorized', response.status);
    }
    if (response.status === 404) {
      return undefined;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new ArrReadError('unexpected', response.status);
    }
    return response.data;
  }

  public async get<T>(path: string): Promise<T> {
    const data = await this.getOptional<T>(path);
    if (data === undefined) {
      throw new ArrReadError('unexpected', 404);
    }
    return data;
  }
}

export interface StackRootFolder {
  id: number;
  path: string;
  accessible: boolean;
  freeSpace: number;
}

export interface StackProfile {
  id: number;
  name: string;
}

export interface StackDownloadClient {
  id: number;
  name: string;
  enabled: boolean;
  protocol: string;
  implementation: string;
  removeFailedDownloads: boolean;
  removeCompletedDownloads: boolean;
  host?: string;
  port?: number;
  useSsl?: boolean;
  urlBase?: string;
  username?: string;
}

export interface StackDownloadConfig {
  completedDownloadHandling: boolean;
  autoRedownloadFailed: boolean;
  /** Missing in apps that have no such setting */
  autoRedownloadFailedFromInteractiveSearch?: boolean;
}

export interface StackHealthMessage {
  source?: string;
  type: string;
  message: string;
}

export interface StackSuggestion {
  is4k: boolean;
  rootFolder?: string;
  profileId?: number;
  profileName?: string;
  metadataProfileId?: number;
  metadataProfileName?: string;
  /** Book servers: the profile for audiobooks */
  audiobookProfileId?: number;
  audiobookProfileName?: string;
}

export interface ArrInspection {
  kind: StackAppKind;
  appName: string;
  instanceName?: string;
  version?: string;
  urlBase: string;
  authentication?: string;
  rootFolders: StackRootFolder[];
  qualityProfiles: StackProfile[];
  /** Lidarr and the book servers only */
  metadataProfiles?: StackProfile[];
  tags: { id: number; label: string }[];
  downloadClients: StackDownloadClient[];
  downloadConfig?: StackDownloadConfig;
  health: StackHealthMessage[];
  suggested: StackSuggestion;
}

export interface ProwlarrApplication {
  id: number;
  name: string;
  implementation: string;
  syncLevel: string;
  /** The arr, as Prowlarr reaches it */
  baseUrl?: string;
  /** Prowlarr, as the arr reaches it */
  prowlarrUrl?: string;
}

export interface ProwlarrInspection {
  kind: 'prowlarr';
  appName: string;
  instanceName?: string;
  version?: string;
  applications: ProwlarrApplication[];
  indexers: { total: number; enabled: number };
  health: StackHealthMessage[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The objects of a JSON array; anything else counts as an empty list */
export const jsonList = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const list = jsonList;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** The value of a provider's settings field, as the arrs list them */
export const fieldValue = (item: Json, name: string): unknown =>
  list(item.fields).find(
    (field) => String(field.name).toLowerCase() === name.toLowerCase()
  )?.value;

const toProfiles = (value: unknown): StackProfile[] =>
  list(value).flatMap((item) => {
    const id = asNumber(item.id);
    const name = asString(item.name);
    return id !== undefined && name ? [{ id, name }] : [];
  });

const toHealth = (value: unknown): StackHealthMessage[] =>
  list(value).map((item) => ({
    source: asString(item.source),
    type: asString(item.type) ?? 'warning',
    message: asString(item.message) ?? '',
  }));

const FOUR_K = /(^|[^a-z0-9])(4k|uhd|2160p?)([^a-z0-9]|$)/i;

/** Whether an instance looks like the 4K one, from its name and folders */
export const guessIs4k = (
  instanceName: string | undefined,
  rootFolders: Pick<StackRootFolder, 'path'>[]
): boolean =>
  FOUR_K.test(instanceName ?? '') ||
  (rootFolders.length > 0 &&
    rootFolders.every((folder) => FOUR_K.test(folder.path)));

/**
 * The root folder to preselect: the only one, otherwise the reachable one
 * with the most free space
 */
export const suggestRootFolder = (
  rootFolders: StackRootFolder[]
): string | undefined => {
  const reachable = rootFolders.filter((folder) => folder.accessible);
  const candidates = reachable.length > 0 ? reachable : rootFolders;
  return [...candidates].sort((a, b) => b.freeSpace - a.freeSpace)[0]?.path;
};

const byName = (
  profiles: StackProfile[],
  patterns: RegExp[]
): StackProfile | undefined => {
  for (const pattern of patterns) {
    const match = profiles.find((profile) => pattern.test(profile.name));
    if (match) {
      return match;
    }
  }
  return undefined;
};

/**
 * The quality profile to preselect, always one the app already has. The
 * flow never creates or edits profiles.
 */
export const suggestProfile = (
  kind: StackAppKind,
  profiles: StackProfile[],
  is4k = false
): StackProfile | undefined => {
  if (kind === 'sonarr' || kind === 'radarr') {
    return (
      byName(
        profiles,
        is4k
          ? [/^ultra-hd$/i, /ultra|uhd|4k|2160/i]
          : [/^hd-1080p$/i, /1080/i, /^any$/i]
      ) ?? profiles[0]
    );
  }
  if (kind === 'lidarr') {
    return byName(profiles, [/^any$/i, /^standard$/i]) ?? profiles[0];
  }
  // Book servers: the ebook profile
  return byName(profiles, [/e-?book/i]) ?? profiles[0];
};

const suggest = (
  kind: StackAppKind,
  instanceName: string | undefined,
  rootFolders: StackRootFolder[],
  qualityProfiles: StackProfile[],
  metadataProfiles: StackProfile[] | undefined
): StackSuggestion => {
  const is4k =
    (kind === 'sonarr' || kind === 'radarr') &&
    guessIs4k(instanceName, rootFolders);
  const profile = suggestProfile(kind, qualityProfiles, is4k);
  const metadata = metadataProfiles
    ? (byName(metadataProfiles, [/^standard$/i]) ?? metadataProfiles[0])
    : undefined;
  const isBooks =
    kind === 'talearr' || kind === 'chaptarr' || kind === 'readarr';
  const audiobook = isBooks
    ? byName(qualityProfiles, [/spoken|audio/i])
    : undefined;

  return {
    is4k,
    rootFolder: suggestRootFolder(rootFolders),
    profileId: profile?.id,
    profileName: profile?.name,
    metadataProfileId: metadata?.id,
    metadataProfileName: metadata?.name,
    audiobookProfileId: audiobook?.id,
    audiobookProfileName: audiobook?.name,
  };
};

const toDownloadClients = (value: unknown): StackDownloadClient[] =>
  list(value).map((item) => ({
    id: asNumber(item.id) ?? 0,
    name: asString(item.name) ?? '',
    enabled: item.enable === true,
    protocol: asString(item.protocol) ?? '',
    implementation: asString(item.implementation) ?? '',
    removeFailedDownloads: item.removeFailedDownloads === true,
    removeCompletedDownloads: item.removeCompletedDownloads === true,
    host: asString(fieldValue(item, 'host')),
    port: asNumber(fieldValue(item, 'port')),
    useSsl: fieldValue(item, 'useSsl') === true,
    urlBase: asString(fieldValue(item, 'urlBase')),
    // Never the password or key: the arr masks those anyway
    username: asString(fieldValue(item, 'username')),
  }));

const toDownloadConfig = (value: unknown): StackDownloadConfig | undefined =>
  isObject(value)
    ? {
        completedDownloadHandling:
          value.enableCompletedDownloadHandling === true,
        autoRedownloadFailed: value.autoRedownloadFailed === true,
        autoRedownloadFailedFromInteractiveSearch:
          typeof value.autoRedownloadFailedFromInteractiveSearch === 'boolean'
            ? value.autoRedownloadFailedFromInteractiveSearch
            : undefined,
      }
    : undefined;

/**
 * The app's own status. Something that answers 200 with anything else (the
 * sign-in page of a reverse proxy, for one) is not an arr.
 */
const readStatus = async (reader: ArrReader): Promise<Json> => {
  const status = await reader.get<unknown>('system/status');
  if (
    !isObject(status) ||
    (!asString(status.appName) && !asString(status.version))
  ) {
    throw new ArrReadError('unexpected', 200);
  }
  return status;
};

/** Everything the flow needs to know about a Sonarr, Radarr, Lidarr or book server */
export const inspectArr = async (
  connection: ArrConnection,
  timeout?: number
): Promise<ArrInspection> => {
  const reader = new ArrReader(connection, timeout);

  // First, alone: a wrong key or address fails here with a clear reason
  const status = await readStatus(reader);

  const [
    rootFolders,
    qualityProfiles,
    metadataProfiles,
    tags,
    downloadClients,
    downloadConfig,
    health,
  ] = await Promise.all([
    reader.get<unknown>('rootfolder'),
    reader.get<unknown>('qualityprofile'),
    reader.getOptional<unknown>('metadataprofile'),
    reader.getOptional<unknown>('tag'),
    reader.getOptional<unknown>('downloadclient'),
    reader.getOptional<unknown>('config/downloadclient'),
    reader.getOptional<unknown>('health'),
  ]);

  const folders: StackRootFolder[] = list(rootFolders).flatMap((item) => {
    const path = asString(item.path);
    return path
      ? [
          {
            id: asNumber(item.id) ?? 0,
            path,
            accessible: item.accessible !== false,
            freeSpace: asNumber(item.freeSpace) ?? 0,
          },
        ]
      : [];
  });
  const profiles = toProfiles(qualityProfiles);
  const metadata =
    metadataProfiles === undefined ? undefined : toProfiles(metadataProfiles);
  const instanceName = asString(status.instanceName);

  return {
    kind: connection.kind,
    appName: asString(status.appName) ?? '',
    instanceName,
    version: asString(status.version),
    urlBase: asString(status.urlBase) ?? '',
    authentication: asString(status.authentication),
    rootFolders: folders,
    qualityProfiles: profiles,
    metadataProfiles: metadata,
    tags: list(tags).flatMap((item) => {
      const id = asNumber(item.id);
      const label = asString(item.label);
      return id !== undefined && label ? [{ id, label }] : [];
    }),
    downloadClients: toDownloadClients(downloadClients),
    downloadConfig: toDownloadConfig(downloadConfig),
    health: toHealth(health),
    suggested: suggest(
      connection.kind,
      instanceName,
      folders,
      profiles,
      metadata
    ),
  };
};

/** Prowlarr: the arrs it feeds and how many indexers it has */
export const inspectProwlarr = async (
  connection: Omit<ArrConnection, 'kind' | 'apiVersion'>,
  timeout?: number
): Promise<ProwlarrInspection> => {
  const reader = new ArrReader(
    { ...connection, kind: 'prowlarr', apiVersion: 'v1' },
    timeout
  );

  const status = await readStatus(reader);
  const [applications, indexers, health] = await Promise.all([
    reader.get<unknown>('applications'),
    reader.getOptional<unknown>('indexer'),
    reader.getOptional<unknown>('health'),
  ]);
  const indexerList = list(indexers);

  return {
    kind: 'prowlarr',
    appName: asString(status.appName) ?? '',
    instanceName: asString(status.instanceName),
    version: asString(status.version),
    applications: list(applications).map((item) => ({
      id: asNumber(item.id) ?? 0,
      name: asString(item.name) ?? '',
      implementation: asString(item.implementation) ?? '',
      syncLevel: asString(item.syncLevel) ?? 'disabled',
      baseUrl: asString(fieldValue(item, 'baseUrl')),
      prowlarrUrl: asString(fieldValue(item, 'prowlarrUrl')),
    })),
    indexers: {
      total: indexerList.length,
      enabled: indexerList.filter((item) => item.enable === true).length,
    },
    health: toHealth(health),
  };
};
