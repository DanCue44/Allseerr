import { lookup } from 'node:dns/promises';
import { access, readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';

/**
 * Address helpers for stack discovery. Discovery only ever probes local
 * addresses by itself; these are the checks that keep it there.
 */

const ipv4Parts = (ip: string): number[] | null => {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null;
};

/**
 * True for loopback, private, link-local and carrier-grade NAT addresses
 * (the last covers overlay networks such as Tailscale). False for anything
 * that is not an IP address.
 */
export const isLocalAddress = (ip: string): boolean => {
  const address = ip.trim().toLowerCase();
  const version = isIP(address);

  if (version === 4) {
    const parts = ipv4Parts(address);
    if (!parts) {
      return false;
    }
    const [a, b] = parts;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  if (version === 6) {
    if (address === '::1') {
      return true;
    }
    // An IPv4 address written as IPv6
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
    if (mapped) {
      return isLocalAddress(mapped[1]);
    }
    // fc00::/7 (unique local) and fe80::/10 (link-local)
    return /^f[cd]/.test(address) || /^fe[89ab]/.test(address);
  }

  return false;
};

export type HostLookup = (host: string) => Promise<string[]>;

/** Every address a host name stands for, or none when it does not resolve */
export const lookupHost: HostLookup = async (host) => {
  if (isIP(host)) {
    return [host];
  }
  try {
    const found = await lookup(host, { all: true });
    return found.map((entry) => entry.address);
  } catch {
    return [];
  }
};

/**
 * The addresses of a host when all of them are local, otherwise none. A
 * name that also points at a public address is refused whole.
 */
export const resolveLocalHost = async (
  host: string,
  lookupFn: HostLookup = lookupHost
): Promise<string[]> => {
  const addresses = await lookupFn(host);
  return addresses.length > 0 && addresses.every(isLocalAddress)
    ? addresses
    : [];
};

export interface PinnedAgents {
  httpAgent: http.Agent;
  httpsAgent: https.Agent;
}

/**
 * Agents that connect to `addresses` and nowhere else, whatever the host
 * name of the request stands for by the time it is sent. A name is looked up
 * once, checked, and then reached at exactly the addresses that were checked.
 */
export const pinnedAgents = (addresses: string[]): PinnedAgents => {
  const entries = addresses.map((address) => ({
    address,
    family: isIP(address),
  }));
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if (options.all) {
      callback(null, entries);
    } else {
      callback(null, entries[0].address, entries[0].family);
    }
  };

  return {
    httpAgent: new http.Agent({ lookup: pinned }),
    httpsAgent: new https.Agent({ lookup: pinned }),
  };
};

export interface ParsedAddress {
  protocol: 'http' | 'https';
  host: string;
  /** Missing when the admin gave a host only: every known port is tried */
  port?: number;
  /** A path typed after the host, without a trailing slash; '' for none */
  basePath: string;
}

/**
 * Reads an address the admin typed: `sonarr:8989`, `192.168.1.5`,
 * `https://sonarr.example.com/sonarr`. Null for anything that is not an http
 * or https address, or that carries a user name or password.
 */
export const parseAddress = (input: string): ParsedAddress | null => {
  const text = input.trim();
  if (!text || /\s/.test(text)) {
    return null;
  }

  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `http://${text}`);
  } catch {
    return null;
  }

  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    return null;
  }

  const protocol = url.protocol === 'https:' ? 'https' : 'http';
  // A scheme with no port means that scheme's own port; a bare host means
  // "look on this machine"
  const port = url.port
    ? Number(url.port)
    : hasScheme
      ? protocol === 'https'
        ? 443
        : 80
      : undefined;

  return {
    protocol,
    // URL keeps the brackets of an IPv6 host; DNS and sockets want it bare
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port,
    basePath: url.pathname.replace(/\/+$/, ''),
  };
};

/**
 * An http or https address as it is used from here on, with no user name or
 * password in it and no trailing slash, or undefined when it is not one
 */
export const cleanServiceUrl = (value: unknown): string | undefined => {
  const address = typeof value === 'string' ? parseAddress(value) : null;
  if (!address) {
    return undefined;
  }
  const host = isIP(address.host) === 6 ? `[${address.host}]` : address.host;
  const port = address.port ? `:${address.port}` : '';
  return `${address.protocol}://${host}${port}${address.basePath}`;
};

/** `http://host:port`, with an IPv6 host in brackets */
export const buildOrigin = (
  protocol: 'http' | 'https',
  host: string,
  port: number
): string => `${protocol}://${isIP(host) === 6 ? `[${host}]` : host}:${port}`;

/**
 * The default gateway from the text of `/proc/net/route`. In a container on
 * a bridge network that is the Docker host.
 */
export const parseDefaultGateway = (routeTable: string): string | undefined => {
  for (const line of routeTable.split('\n').slice(1)) {
    const [, destination, gateway, flags] = line.trim().split(/\s+/);
    // The default route with the "gateway" flag (0x2) set
    if (
      destination !== '00000000' ||
      !gateway ||
      !/^[0-9a-f]{8}$/i.test(gateway) ||
      (parseInt(flags ?? '0', 16) & 2) === 0
    ) {
      continue;
    }
    // Stored little-endian: 0102A8C0 is 192.168.2.1
    const bytes = gateway.match(/../g) ?? [];
    return bytes
      .reverse()
      .map((byte) => parseInt(byte, 16))
      .join('.');
  }
  return undefined;
};

/** Whether this process runs in a container (Docker or Podman) */
export const isInContainer = async (): Promise<boolean> => {
  for (const marker of ['/.dockerenv', '/run/.containerenv']) {
    try {
      await access(marker);
      return true;
    } catch {
      // Not this one
    }
  }
  return false;
};

export const getDefaultGateway = async (
  file = '/proc/net/route'
): Promise<string | undefined> => {
  try {
    return parseDefaultGateway(await readFile(file, 'utf8'));
  } catch {
    // No such file outside Linux
    return undefined;
  }
};

/** Runs `work` over `items`, a few at a time, keeping the order of results */
export const mapLimit = async <T, R>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<R>
): Promise<R[]> => {
  const results: R[] = new Array(items.length);
  let next = 0;

  const runner = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, runner)
  );
  return results;
};
