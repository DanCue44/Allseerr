import axios from 'axios';

/**
 * A read-only client for Cleanuparr's API, used by the stack checks. Keys and
 * passwords in Cleanuparr's answers are never carried along.
 */

export type CleanuparrArrType =
  | 'sonarr'
  | 'radarr'
  | 'lidarr'
  | 'readarr'
  | 'whisparr'
  | 'chaptarr';
export interface CleanuparrAuthStatus {
  setupCompleted: boolean;
  authBypassActive: boolean;
}
export interface CleanuparrArrInstance {
  id: string;
  enabled: boolean;
  name: string;
  url: string;
  version?: number | string;
  externalUrl?: string | null;
}
export interface CleanuparrArrConfig {
  type: CleanuparrArrType;
  failedImportMaxStrikes?: number;
  instances: CleanuparrArrInstance[];
}
export interface CleanuparrQueueCleaner {
  enabled: boolean;
  cronExpression?: string;
  failedImportMaxStrikes?: number;
  ignorePrivate?: boolean;
  deletePrivate?: boolean;
  downloadingMetadataMaxStrikes?: number;
}
export interface CleanuparrDownloadClient {
  id: string;
  enabled: boolean;
  name: string;
  typeName: string;
  type?: string;
  host?: string;
}
export class CleanuparrError extends Error {
  constructor(
    public readonly reason: 'unauthorized' | 'unreachable' | 'unexpected',
    public readonly status?: number
  ) {
    super(`Cleanuparr request failed: ${reason}`);
    this.name = 'CleanuparrError';
  }
}

type ObjectValue = Record<string, unknown>;
const isObject = (value: unknown): value is ObjectValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const field = (value: ObjectValue, name: string): unknown =>
  name in value ? value[name] : value[name[0].toUpperCase() + name.slice(1)];
const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' ? value : undefined;
const asBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

export function sameServiceUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return (
      x.protocol === y.protocol &&
      x.hostname === y.hostname &&
      (x.port ||
        (x.protocol === 'http:'
          ? '80'
          : x.protocol === 'https:'
            ? '443'
            : '')) ===
        (y.port ||
          (y.protocol === 'http:'
            ? '80'
            : y.protocol === 'https:'
              ? '443'
              : '')) &&
      x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, '')
    );
  } catch {
    return false;
  }
}

export default class CleanuparrAPI {
  private readonly url: string;
  private readonly apiKey?: string;
  private readonly timeout: number;

  constructor(options: { url: string; apiKey?: string; timeout?: number }) {
    this.url = options.url.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeout = options.timeout ?? 5000;
  }

  private async request(path: string) {
    try {
      return await axios.get<unknown>(`${this.url}${path}`, {
        timeout: this.timeout,
        // Never followed: the key must not be carried to another address
        maxRedirects: 0,
        validateStatus: () => true,
        headers: this.apiKey ? { 'X-Api-Key': this.apiKey } : {},
      });
    } catch {
      throw new CleanuparrError('unreachable');
    }
  }

  private async get(path: string): Promise<ObjectValue> {
    const response = await this.request(path);
    if (response.status === 401 || response.status === 403) {
      throw new CleanuparrError('unauthorized', response.status);
    }
    if (
      response.status < 200 ||
      response.status >= 300 ||
      !isObject(response.data)
    ) {
      throw new CleanuparrError('unexpected', response.status);
    }
    return response.data;
  }

  async isHealthy(): Promise<boolean> {
    try {
      return (await this.request('/health')).status === 200;
    } catch {
      return false;
    }
  }

  async getAuthStatus(): Promise<CleanuparrAuthStatus> {
    const data = await this.get('/api/auth/status');
    return {
      setupCompleted: asBoolean(field(data, 'setupCompleted')) ?? false,
      authBypassActive: asBoolean(field(data, 'authBypassActive')) ?? false,
    };
  }

  async getVersion(): Promise<string | undefined> {
    const data = await this.get('/api/status');
    const application = field(data, 'application');
    return isObject(application)
      ? asString(field(application, 'version'))
      : undefined;
  }

  async getArrConfig(type: CleanuparrArrType): Promise<CleanuparrArrConfig> {
    const data = await this.get(`/api/configuration/${type}`);
    const instances = field(data, 'instances');
    return {
      type,
      failedImportMaxStrikes: asNumber(field(data, 'failedImportMaxStrikes')),
      instances: Array.isArray(instances)
        ? instances.filter(isObject).map((item) => {
            const version = field(item, 'version');
            const externalUrl = field(item, 'externalUrl');
            return {
              id: asString(field(item, 'id')) ?? '',
              enabled: asBoolean(field(item, 'enabled')) ?? false,
              name: asString(field(item, 'name')) ?? '',
              url: asString(field(item, 'url')) ?? '',
              version:
                typeof version === 'number' || typeof version === 'string'
                  ? version
                  : undefined,
              externalUrl: externalUrl === null ? null : asString(externalUrl),
            };
          })
        : [],
    };
  }

  async getQueueCleaner(): Promise<CleanuparrQueueCleaner> {
    const data = await this.get('/api/configuration/queue_cleaner');
    const failed = field(data, 'failedImport');
    return {
      enabled: asBoolean(field(data, 'enabled')) ?? false,
      cronExpression: asString(field(data, 'cronExpression')),
      failedImportMaxStrikes: isObject(failed)
        ? asNumber(field(failed, 'maxStrikes'))
        : undefined,
      ignorePrivate: isObject(failed)
        ? asBoolean(field(failed, 'ignorePrivate'))
        : undefined,
      deletePrivate: isObject(failed)
        ? asBoolean(field(failed, 'deletePrivate'))
        : undefined,
      downloadingMetadataMaxStrikes: asNumber(
        field(data, 'downloadingMetadataMaxStrikes')
      ),
    };
  }

  async getDownloadClients(): Promise<CleanuparrDownloadClient[]> {
    const data = await this.get('/api/configuration/download_client');
    const clients = field(data, 'clients');
    return Array.isArray(clients)
      ? clients.filter(isObject).map((item) => ({
          id: asString(field(item, 'id')) ?? '',
          enabled: asBoolean(field(item, 'enabled')) ?? false,
          name: asString(field(item, 'name')) ?? '',
          typeName: asString(field(item, 'typeName')) ?? '',
          type: asString(field(item, 'type')),
          host: asString(field(item, 'host')),
        }))
      : [];
  }
}
