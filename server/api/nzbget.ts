import axios from 'axios';

/**
 * A client for NZBGet's JSON-RPC API, used by the stack checks. It is called
 * the way every other service is (the outbound proxy applies unless the
 * address is on its bypass list). A redirect is never followed, so the login
 * cannot be carried to another address.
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
  private readonly url: string;
  private readonly username: string;
  private readonly password: string;
  private readonly timeout: number;

  constructor({
    url,
    username,
    password,
    timeout = 5000,
  }: {
    url: string;
    username: string;
    password: string;
    timeout?: number;
  }) {
    this.url = url.replace(/\/+$/, '');
    this.username = username;
    this.password = password;
    this.timeout = timeout;
  }

  /** An error text from NZBGet, with the password taken out if it is there */
  private withoutPassword(text: string): string {
    return this.password ? text.replaceAll(this.password, '[redacted]') : text;
  }

  private async request<T>(
    method: string,
    params: string[] | boolean[] = []
  ): Promise<T> {
    let response;
    try {
      response = await axios.post<unknown>(
        `${this.url}/jsonrpc`,
        { jsonrpc: '2.0', method, params, id: 1 },
        {
          auth: { username: this.username, password: this.password },
          timeout: this.timeout,
          maxRedirects: 0,
          validateStatus: () => true,
        }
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
  loadExtensions(): Promise<NzbgetExtension[]> {
    return this.request('loadextensions', [false]);
  }
  async testExtension(entry: string): Promise<boolean> {
    try {
      return await this.request<boolean>('testextension', [entry]);
    } catch (error) {
      if (error instanceof NzbgetError && error.reason === 'rpc') return false;
      throw error;
    }
  }
}
