import { pinnedAgents } from '@server/lib/stack/network';
import { proxyRequestInterceptor } from '@server/utils/customProxyAgent';
import type { AxiosInstance } from 'axios';
import axios from 'axios';

/**
 * A client for NZBGet's JSON-RPC API, used by the stack flow. It is called
 * the way every other service is (the outbound proxy applies unless the
 * address is on its bypass list), or only at the addresses that were checked
 * when Allseerr found the app by itself. A redirect is never followed, so
 * the login cannot be carried to another address.
 */

export interface NzbgetOption {
  Name: string;
  Value: string;
}

export interface NzbgetExtension {
  Entry: string;
  Name: string;
  DisplayName?: string;
  Version?: string;
  Author?: string;
  About?: string;
  PostScript?: boolean;
  ScanScript?: boolean;
  QueueScript?: boolean;
  SchedulerScript?: boolean;
  FeedScript?: boolean;
}

export class NzbgetError extends Error {
  constructor(
    public readonly reason:
      | 'unauthorized'
      | 'unreachable'
      | 'rpc'
      | 'not_nzbget',
    message: string,
    public readonly code?: number
  ) {
    super(message);
    this.name = 'NzbgetError';
  }
}

export function optionValue(
  options: NzbgetOption[],
  name: string
): string | undefined {
  return options.find(
    (option) => option.Name.toLowerCase() === name.toLowerCase()
  )?.Value;
}

export function splitExtensionList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[,;]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function categoryExtensionLists(options: NzbgetOption[]): {
  category: string;
  name: string;
  extensions: string[];
}[] {
  return options
    .flatMap((option) => {
      const match = /^category(\d+)\.name$/i.exec(option.Name);
      if (!match) return [];
      const category = `Category${match[1]}`;
      return [
        {
          category,
          name: option.Value,
          extensions: splitExtensionList(
            optionValue(options, `${category}.Extensions`)
          ),
        },
      ];
    })
    .sort((a, b) => Number(a.category.slice(8)) - Number(b.category.slice(8)));
}

export function compareVersions(a: string, b: string): number {
  const parts = (version: string) =>
    (version.match(/^\d+(?:\.\d+)*/)?.[0] ?? '').split('.').map(Number);
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export default class NzbgetAPI {
  private readonly client: AxiosInstance;
  private readonly password: string;
  private readonly timeout: number;

  constructor({
    url,
    username,
    password,
    timeout = 5000,
    addresses,
  }: {
    url: string;
    username: string;
    password: string;
    timeout?: number;
    /** What the host name was checked as; the login is sent nowhere else */
    addresses?: string[];
  }) {
    const pinned = !!addresses && addresses.length > 0;
    this.password = password;
    this.timeout = timeout;
    this.client = axios.create({
      baseURL: url.replace(/\/+$/, ''),
      auth: { username, password },
      maxRedirects: 0,
      validateStatus: () => true,
      ...(pinned ? { ...pinnedAgents(addresses), proxy: false as const } : {}),
    });
    if (!pinned) {
      this.client.interceptors.request.use(proxyRequestInterceptor);
    }
  }

  /** An error text from NZBGet, with the password taken out if it is there */
  private withoutPassword(text: string): string {
    return this.password ? text.replaceAll(this.password, '[redacted]') : text;
  }

  private async request<T>(
    method: string,
    params: unknown[] = [],
    timeout = this.timeout
  ): Promise<T> {
    let response;
    try {
      response = await this.client.post<unknown>(
        '/jsonrpc',
        { jsonrpc: '2.0', method, params, id: 1 },
        { timeout }
      );
    } catch {
      throw new NzbgetError('unreachable', 'Unable to reach NZBGet');
    }
    if (response.status === 401)
      throw new NzbgetError('unauthorized', 'NZBGet authentication failed');
    const body = response.data;
    if (
      response.status === 200 &&
      body !== null &&
      typeof body === 'object' &&
      !Array.isArray(body)
    ) {
      if ('error' in body) {
        const error = body.error;
        const details =
          error !== null && typeof error === 'object' ? error : {};
        const message =
          'message' in details && typeof details.message === 'string'
            ? this.withoutPassword(details.message)
            : 'NZBGet RPC error';
        const code =
          'code' in details && typeof details.code === 'number'
            ? details.code
            : undefined;
        throw new NzbgetError('rpc', message, code);
      }
      if ('result' in body) return body.result as T;
    }
    throw new NzbgetError('not_nzbget', 'Invalid NZBGet response');
  }

  getVersion(): Promise<string> {
    return this.request('version');
  }
  getConfig(): Promise<NzbgetOption[]> {
    return this.request('config');
  }
  loadConfig(): Promise<NzbgetOption[]> {
    return this.request('loadconfig');
  }
  /** The installed extensions; `fromDisk` has NZBGet look at them again */
  loadExtensions(fromDisk = false): Promise<NzbgetExtension[]> {
    return this.request('loadextensions', [fromDisk]);
  }
  async testExtension(entry: string): Promise<boolean> {
    try {
      return await this.request<boolean>('testextension', [entry]);
    } catch (error) {
      if (error instanceof NzbgetError && error.reason === 'rpc') return false;
      throw error;
    }
  }

  // The calls below change NZBGet. Only the apply step of the stack flow
  // uses them, for what the admin ticked.

  /**
   * Writes the config file. NZBGet rewrites the file from the list it is
   * sent and drops every option that is missing from it, so this takes the
   * whole list `loadConfig()` gave, with the changes made in it.
   */
  saveConfig(options: NzbgetOption[]): Promise<boolean> {
    // Only these two, in this order: NZBGet reads the list by position
    return this.request('saveconfig', [
      options.map(({ Name, Value }) => ({ Name, Value })),
    ]);
  }
  /** Makes NZBGet read its config file again: it restarts, keeping its queue */
  reload(): Promise<boolean> {
    return this.request('reload');
  }
  /** Has NZBGet download and install an extension from its release address */
  downloadExtension(url: string, name: string): Promise<boolean> {
    // NZBGet fetches and unpacks the archive before it answers
    return this.request('downloadextension', [url, name], 60000);
  }
  deleteExtension(name: string): Promise<boolean> {
    return this.request('deleteextension', [name]);
  }
}

/**
 * The option list with one option set, added at the end when it is new. With
 * `null` the option is taken out, and NZBGet uses its default.
 */
export function withOption(
  options: NzbgetOption[],
  name: string,
  value: string | null
): NzbgetOption[] {
  const index = options.findIndex(
    (option) => option.Name.toLowerCase() === name.toLowerCase()
  );
  if (value === null) {
    return options.filter((_, at) => at !== index);
  }
  return index === -1
    ? [...options, { Name: name, Value: value }]
    : options.map((option, at) =>
        at === index ? { ...option, Value: value } : option
      );
}
