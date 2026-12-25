import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

import type { DockerContainerSummary } from '@server/api/docker';
import DockerAPI from '@server/api/docker';
import type {
  StackAppDefinition,
  StackAppFamily,
  StackAppKind,
  StackSettingsKey,
} from '@server/lib/stack/apps';
import { STACK_APPS } from '@server/lib/stack/apps';
import { listStackChanges } from '@server/lib/stack/changes';
import { savedArrConnections } from '@server/lib/stack/checks';
import { ArrReader, fieldValue, jsonList } from '@server/lib/stack/inspect';
import type { HostLookup } from '@server/lib/stack/network';
import {
  buildOrigin,
  getDefaultGateway,
  isInContainer,
  lookupHost,
  mapLimit,
  parseAddress,
  resolveLocalHost,
} from '@server/lib/stack/network';
import type { ProbedApp } from '@server/lib/stack/probe';
import { probeOrigin, probeServarrWithKey } from '@server/lib/stack/probe';
import logger from '@server/logger';

/**
 * Finds the apps of a media stack without the admin typing addresses.
 *
 * It looks, cheapest first, at the apps already saved in Allseerr, at
 * Docker when its socket is mounted, at the usual container names on
 * Allseerr's Docker network, at the Docker host's ports, at the addresses
 * connected apps know of each other, at where Allseerr installed an app
 * itself, and at addresses the admin typed.
 *
 * It never sweeps a network: only a fixed list of names, hosts and ports is
 * tried, and only local addresses unless the admin typed the address.
 * Nothing is changed in any app.
 */

export type FoundBy = 'saved' | 'docker' | 'name' | 'host' | 'chain' | 'typed';

export type DiscoveredState =
  /** Saved in Allseerr already */
  | 'connected'
  /** Found, and its key is in hand */
  | 'ready'
  /** Found, and it needs no key */
  | 'open'
  /** Found, its API key has to be pasted */
  | 'needs_key'
  /** Found, it wants a user name and password */
  | 'needs_login';

export interface DiscoveredApp {
  id: string;
  kind: StackAppKind;
  label: string;
  /** What to call it: its label, told apart when there are two of a kind */
  name: string;
  family: StackAppFamily;
  url: string;
  version?: string;
  instanceName?: string;
  state: DiscoveredState;
  /** Where the key came from, when there is one */
  keySource?: 'saved' | 'app' | 'typed';
  /** The key's last four characters, never the key */
  keyHint?: string;
  foundBy: FoundBy[];
  /** Where it sits in Allseerr's settings, when it is saved */
  saved?: { service: StackSettingsKey; name: string };
  /** False when a saved app did not answer */
  reachable: boolean;
}

export type DockerUse = 'used' | 'not_mounted' | 'no_permission' | 'no_answer';

export interface DiscoveryResult {
  id: string;
  apps: DiscoveredApp[];
  /** What was tried, so the page can say so */
  searched: {
    docker: DockerUse;
    names: string[];
    hosts: string[];
    ports: number[];
  };
  /** Typed addresses that could not be used */
  rejected: string[];
}

export interface DiscoveryOptions {
  /** Addresses the admin typed */
  addresses?: string[];
  /** The host the admin's browser reached Allseerr at */
  requestHost?: string;
  /** Skip everything but the typed addresses */
  typedOnly?: boolean;
  /**
   * An earlier search. The keys and logins the admin typed for the apps it
   * found are kept for the ones that still answer at the same address.
   */
  previousId?: string;
  catalog?: StackAppDefinition[];
  lookup?: HostLookup;
  gateway?: () => Promise<string | undefined>;
  docker?: Pick<DockerAPI, 'socketState' | 'listContainers'> | null;
  /** Replaces the built-in host list (tests) */
  hosts?: string[];
  timeout?: number;
  /**
   * Whether to take the API key an app hands to callers it does not ask for
   * a login (default: yes)
   */
  readKeys?: boolean;
}

interface Candidate {
  origin: string;
  foundBy: FoundBy;
  basePath?: string;
  /** Typed addresses may be anywhere; everything else must be local */
  anywhere?: boolean;
  /** Candidates that are known to be one app, such as one container's */
  group?: string;
  /**
   * How well the address will last, lower is better. Left out: 0 for a
   * name, 1 for an IP address.
   */
  weight?: number;
}

interface Found {
  app: ProbedApp;
  foundBy: FoundBy[];
  saved?: DiscoveredApp['saved'];
  reachable: boolean;
  /** `address:port` of every address the app's host name stands for */
  endpoints: string[];
  group?: string;
  weight: number;
}

const PROBES_AT_ONCE = 8;
const SESSION_LIFETIME = 15 * 60 * 1000;
const SESSIONS_KEPT = 5;

/** An app of a recent discovery, as it is kept on the server */
export interface DiscoveredEntry {
  id: string;
  /** What the page calls it, told apart from others of its kind */
  name: string;
  /** The same without what tells it apart: the name to save it under */
  ownName: string;
  app: ProbedApp;
  saved?: DiscoveredApp['saved'];
}

/** Results of recent discoveries, keys included, kept on the server only */
const sessions = new Map<
  string,
  { usedAt: number; apps: Map<string, DiscoveredEntry> }
>();

const pruneSessions = (now = Date.now()) => {
  for (const [id, session] of sessions) {
    if (now - session.usedAt > SESSION_LIFETIME) {
      sessions.delete(id);
    }
  }
  // The one that was not used for the longest time goes first
  const byUse = [...sessions].sort(([, a], [, b]) => b.usedAt - a.usedAt);
  for (const [id] of byUse.slice(SESSIONS_KEPT)) {
    sessions.delete(id);
  }
};

/**
 * The apps a recent discovery found, with their keys. Every use keeps the
 * discovery for another 15 minutes. Undefined once it has expired.
 */
export const getDiscovery = (
  discoveryId: string
): Map<string, DiscoveredEntry> | undefined => {
  pruneSessions();
  const session = sessions.get(discoveryId);
  if (session) {
    session.usedAt = Date.now();
  }
  return session?.apps;
};

/** Keeps apps the way a discovery does, for apps Allseerr has just installed */
export const keepDiscovery = (entries: DiscoveredEntry[]): string => {
  const id = randomUUID();
  sessions.set(id, {
    usedAt: Date.now(),
    apps: new Map(entries.map((entry) => [entry.id, entry])),
  });
  pruneSessions();
  return id;
};

/** An app found by a recent discovery, with its key when one was found */
export const getDiscoveredApp = (
  discoveryId: string,
  appId: string
): ProbedApp | undefined => getDiscovery(discoveryId)?.get(appId)?.app;

/**
 * The keys of apps Allseerr has just installed, in memory for an hour like
 * the logins of what it changed. Without them the page would ask for a key
 * the owner has never seen, right after everything was set up.
 */
const KEY_LIFETIME = 60 * 60 * 1000;
let installedKeys: {
  kind: StackAppKind;
  apiKey: string;
  endpoints: string[];
  until: number;
}[] = [];

export const rememberInstalledKey = (app: ProbedApp): void => {
  if (app.apiKey) {
    installedKeys.push({
      kind: app.kind,
      apiKey: app.apiKey,
      endpoints: (app.addresses ?? []).map(
        (address) => `${address}:${portOf(app.url)}`
      ),
      until: Date.now() + KEY_LIFETIME,
    });
  }
};

/** The key goes to the very address the app was installed at, or nowhere */
const installedKeyOf = (found: Found): string | undefined => {
  installedKeys = installedKeys.filter(({ until }) => until > Date.now());
  return installedKeys.find(
    ({ kind, endpoints }) =>
      kind === found.app.kind &&
      endpoints.some((endpoint) => found.endpoints.includes(endpoint))
  )?.apiKey;
};

export const clearDiscoverySessions = (): void => {
  sessions.clear();
  installedKeys = [];
};

const portOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  } catch {
    return '';
  }
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
};

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
};

// Which way of finding an app gives the address most worth keeping. Within
// one way, the address that lasts longer wins: a container's own address
// changes when it is recreated, its name and its published port do not.
const RANK: FoundBy[] = ['saved', 'typed', 'name', 'docker', 'chain', 'host'];

const score = (found: Found): number =>
  Math.min(...found.foundBy.map((by) => RANK.indexOf(by))) * 10 + found.weight;

/** Whether two finds are the same running app, reached two ways */
const sameApp = (a: Found, b: Found): boolean => {
  if (a.app.kind !== b.app.kind) {
    return false;
  }
  if (a.app.url === b.app.url || (!!a.group && a.group === b.group)) {
    return true;
  }
  if (a.app.apiKey && b.app.apiKey) {
    return a.app.apiKey === b.app.apiKey;
  }
  if (a.app.urlBase !== b.app.urlBase) {
    return false;
  }
  // Two names for one address, such as "sonarr" and "Sonarr"
  if (a.endpoints.some((endpoint) => b.endpoints.includes(endpoint))) {
    return true;
  }
  // No key to compare: the same port under two addresses is one app when
  // one of the addresses is only "the host" (a published port)
  return (
    portOf(a.app.url) === portOf(b.app.url) &&
    (a.foundBy.includes('host') || b.foundBy.includes('host'))
  );
};

const merge = (found: Found[]): Found[] => {
  const merged: Found[] = [];

  // Best address first, so the outcome does not depend on which probe
  // happened to answer first
  for (const next of [...found].sort((a, b) => score(a) - score(b))) {
    const index = merged.findIndex((existing) => sameApp(existing, next));
    if (index === -1) {
      merged.push({ ...next, foundBy: [...next.foundBy] });
      continue;
    }

    const keep = merged[index];
    merged[index] = {
      ...keep,
      app: {
        ...keep.app,
        apiKey: keep.app.apiKey ?? next.app.apiKey,
        apiVersion: keep.app.apiVersion ?? next.app.apiVersion,
        access: keep.app.apiKey ? keep.app.access : next.app.access,
        version: keep.app.version ?? next.app.version,
        instanceName: keep.app.instanceName ?? next.app.instanceName,
      },
      foundBy: [...new Set([...keep.foundBy, ...next.foundBy])],
      saved: keep.saved ?? next.saved,
      reachable: keep.reachable || next.reachable,
      endpoints: [...new Set([...keep.endpoints, ...next.endpoints])],
      group: keep.group ?? next.group,
    };
  }

  return merged;
};

/**
 * A saved app is often found a second time under another address, such as
 * its container name, where it wants a login: there is no key to tell that
 * it is the same app. It is taken as the same one when kind, port and URL
 * base agree, the saved one answered, and there is no second app like it on
 * either side. An address the admin typed is always listed.
 */
const foldRefound = (merged: Found[]): Found[] => {
  const alike = (a: Found, b: Found): boolean =>
    a.app.kind === b.app.kind &&
    portOf(a.app.url) === portOf(b.app.url) &&
    a.app.urlBase === b.app.urlBase;
  const folded = new Set<Found>();

  for (const again of merged) {
    if (
      again.saved ||
      again.app.apiKey ||
      again.app.family !== 'servarr' ||
      again.foundBy.includes('typed')
    ) {
      continue;
    }

    const saved = merged.filter(
      (entry) => entry.saved && entry.reachable && alike(entry, again)
    );
    const unsaved = merged.filter(
      (entry) => !entry.saved && alike(entry, again)
    );
    if (saved.length === 1 && unsaved.length === 1) {
      saved[0].foundBy = [...new Set([...saved[0].foundBy, ...again.foundBy])];
      folded.add(again);
    }
  }

  return merged.filter((entry) => !folded.has(entry));
};

const containerName = (container: DockerContainerSummary): string =>
  (container.Names?.[0] ?? '').replace(/^\//, '');

/** The catalog entry a container looks like, by its image or name */
const matchContainer = (
  container: DockerContainerSummary,
  catalog: StackAppDefinition[]
): StackAppDefinition | undefined => {
  const image = (container.Image ?? '').toLowerCase();
  const name = containerName(container).toLowerCase();
  // "ghcr.io/hotio/sonarr:release" -> "sonarr"
  const repository = image.split('/').pop()?.split(/[:@]/)[0] ?? '';

  return catalog.find((app) =>
    app.names.some(
      (candidate) =>
        name === candidate ||
        repository === candidate ||
        repository === `arch-${candidate.replace(/^binhex-/, '')}`
    )
  );
};

const dockerCandidates = (
  containers: DockerContainerSummary[],
  catalog: StackAppDefinition[],
  hosts: string[]
): Candidate[] => {
  const candidates: Candidate[] = [];

  for (const container of containers) {
    const app = matchContainer(container, catalog);
    if (!app) {
      continue;
    }

    // By name first: that address survives a restart
    const name = containerName(container);
    const group = `container:${container.Id}`;
    if (name) {
      candidates.push({
        origin: buildOrigin('http', name, app.port),
        foundBy: 'docker',
        group,
        weight: 0,
      });
    }
    // Then the ports it publishes on the host, changed or not
    for (const port of container.Ports ?? []) {
      if (
        port.Type === 'tcp' &&
        port.PrivatePort === app.port &&
        port.PublicPort
      ) {
        for (const host of hosts) {
          candidates.push({
            origin: buildOrigin('http', host, port.PublicPort),
            foundBy: 'docker',
            group,
            weight: 1,
          });
        }
      }
    }
    // Last, its own address on each network
    for (const network of Object.values(
      container.NetworkSettings?.Networks ?? {}
    )) {
      if (network.IPAddress) {
        candidates.push({
          origin: buildOrigin('http', network.IPAddress, app.port),
          foundBy: 'docker',
          group,
          weight: 3,
        });
      }
    }
  }

  return candidates;
};

/** Addresses that connected apps hold of other apps */
const chainCandidates = async (
  found: Found[],
  timeout?: number
): Promise<Candidate[]> => {
  const candidates: Candidate[] = [];

  await Promise.all(
    found.map(async ({ app }) => {
      if (app.family !== 'servarr' || !app.apiKey || !app.apiVersion) {
        return;
      }
      const reader = new ArrReader(
        {
          kind: app.kind,
          url: app.url,
          apiKey: app.apiKey,
          apiVersion: app.apiVersion,
          addresses: app.addresses,
        },
        timeout
      );

      try {
        if (app.kind === 'prowlarr') {
          // Prowlarr lists every arr it feeds
          for (const application of jsonList(
            await reader.getOptional<unknown>('applications')
          )) {
            const baseUrl = fieldValue(application, 'baseUrl');
            const address =
              typeof baseUrl === 'string' ? parseAddress(baseUrl) : null;
            if (address?.port) {
              candidates.push({
                origin: buildOrigin(
                  address.protocol,
                  address.host,
                  address.port
                ),
                basePath: address.basePath || undefined,
                foundBy: 'chain',
              });
            }
          }
          return;
        }

        // An arr lists its download clients: address and user name, never
        // the password or key
        for (const client of jsonList(
          await reader.getOptional<unknown>('downloadclient')
        )) {
          const host = fieldValue(client, 'host');
          const port = fieldValue(client, 'port');
          if (typeof host === 'string' && host && typeof port === 'number') {
            candidates.push({
              origin: buildOrigin(
                fieldValue(client, 'useSsl') === true ? 'https' : 'http',
                host,
                port
              ),
              foundBy: 'chain',
            });
          }
        }
      } catch (e) {
        logger.debug('A connected app could not be asked about other apps', {
          label: 'Stack',
          app: app.label,
          errorMessage: e instanceof Error ? e.message : String(e),
        });
      }
    })
  );

  return candidates;
};

/** Where Allseerr put the apps it installed, which can be any port */
const installedCandidates = async (): Promise<Candidate[]> => {
  try {
    return (await listStackChanges()).flatMap(({ kind, app }) => {
      const address = kind === 'install' ? parseAddress(app?.url ?? '') : null;
      return address?.port
        ? [
            {
              origin: buildOrigin(address.protocol, address.host, address.port),
              foundBy: 'host' as const,
            },
          ]
        : [];
    });
  } catch {
    // The list of changes cannot be read, which its own page says
    return [];
  }
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** "Sonarr", or "Sonarr 4K" when it was given a name of its own */
const ownNameOf = ({ app }: Found): string => {
  const own = app.instanceName?.trim();
  if (!own || same(own, app.label)) {
    return app.label;
  }
  return own.toLowerCase().includes(app.label.toLowerCase())
    ? own
    : `${app.label} (${own})`;
};

/**
 * What each app is called on the page. Two that would read the same are told
 * apart by the name they are saved under or by their address.
 */
const nameApps = (found: Found[]): string[] => {
  const names = found.map(ownNameOf);

  return names.map((name, index) => {
    if (names.filter((other) => same(other, name)).length === 1) {
      return name;
    }
    const { app, saved } = found[index];
    return saved && !same(saved.name, name)
      ? `${name} (${saved.name})`
      : `${name} (${app.url.replace(/^https?:\/\//, '')})`;
  });
};

const toPublic = (id: string, name: string, found: Found): DiscoveredApp => {
  const { app } = found;
  const state: DiscoveredState = found.saved
    ? 'connected'
    : app.access === 'key_found'
      ? 'ready'
      : app.access === 'open'
        ? 'open'
        : app.access === 'login_needed'
          ? 'needs_login'
          : 'needs_key';

  return {
    id,
    kind: app.kind,
    label: app.label,
    name,
    family: app.family,
    url: app.url,
    version: app.version,
    instanceName: app.instanceName,
    state,
    keySource: found.saved
      ? 'saved'
      : app.apiKey
        ? app.keyTyped
          ? 'typed'
          : 'app'
        : undefined,
    keyHint: app.apiKey ? app.apiKey.slice(-4) : undefined,
    foundBy: found.foundBy,
    saved: found.saved,
    reachable: found.reachable,
  };
};

const SETTINGS_KEY: Partial<Record<StackAppKind, StackSettingsKey>> = {
  radarr: 'radarr',
  sonarr: 'sonarr',
  lidarr: 'lidarr',
  chaptarr: 'chaptarr',
  talearr: 'chaptarr',
  readarr: 'chaptarr',
};

export const discoverStack = async (
  options: DiscoveryOptions = {}
): Promise<DiscoveryResult> => {
  const catalog = options.catalog ?? STACK_APPS;
  const lookup = options.lookup ?? lookupHost;
  const timeout = options.timeout;
  const probe = (candidate: Candidate, addresses?: string[]) =>
    probeOrigin(candidate.origin, {
      catalog,
      timeout,
      basePath: candidate.basePath,
      readKeys: options.readKeys,
      addresses,
    });

  const found: Found[] = [];
  const rejected: string[] = [];
  const tried = new Set<string>();
  const searched: DiscoveryResult['searched'] = {
    docker: 'not_mounted',
    names: [],
    hosts: [],
    ports: [...new Set(catalog.map((app) => app.port))],
  };

  // Probes the candidates not tried yet. A name is resolved first and, unless
  // the admin typed it, dropped when it is not a local address. The probe
  // then connects to the addresses that were checked, not to whatever the
  // name stands for a moment later.
  const run = async (candidates: Candidate[]) => {
    const fresh = candidates.filter((candidate) => {
      const key = `${candidate.origin}${candidate.basePath ?? ''}`;
      if (tried.has(key)) {
        return false;
      }
      tried.add(key);
      return true;
    });

    // Finds are added in the order the candidates were listed, not the order
    // they answered in, so two equal finds always merge the same way
    const answers = await mapLimit(
      fresh,
      PROBES_AT_ONCE,
      async (candidate): Promise<Found | undefined> => {
        const host = hostOf(candidate.origin);
        const addresses = candidate.anywhere
          ? await lookup(host)
          : await resolveLocalHost(host, lookup);
        if (addresses.length === 0) {
          return undefined;
        }

        const app = await probe(
          candidate,
          candidate.anywhere ? undefined : addresses
        );
        if (!app) {
          return undefined;
        }
        return {
          app,
          foundBy: [candidate.foundBy],
          reachable: true,
          endpoints: addresses.map(
            (address) => `${address}:${portOf(candidate.origin)}`
          ),
          group: candidate.group,
          weight: candidate.weight ?? (isIP(host) ? 1 : 0),
        };
      }
    );
    found.push(...answers.filter((answer): answer is Found => !!answer));
  };

  // 1. What Allseerr already has
  if (!options.typedOnly) {
    const saved = await mapLimit(
      savedArrConnections(),
      PROBES_AT_ONCE,
      async (connection): Promise<Found> => {
        const answer = await probeServarrWithKey(
          connection.url,
          connection.apiKey,
          { catalog, timeout }
        );
        const kind = answer?.kind ?? connection.kind;
        const definition = catalog.find((app) => app.kind === kind);
        tried.add(connection.url);
        return {
          app: {
            kind,
            family: 'servarr',
            label: definition?.label ?? connection.name,
            url: connection.url,
            urlBase: pathOf(connection.url),
            apiVersion: answer?.apiVersion ?? connection.apiVersion,
            version: answer?.version,
            instanceName: answer?.instanceName,
            access: 'key_found',
            apiKey: connection.apiKey,
          },
          foundBy: ['saved'],
          saved: {
            service: SETTINGS_KEY[connection.kind] ?? 'chaptarr',
            name: connection.name,
          },
          reachable: !!answer,
          endpoints: (await lookup(hostOf(connection.url))).map(
            (address) => `${address}:${portOf(connection.url)}`
          ),
          weight: 0,
        };
      }
    );
    // In the order they are saved in, not the order they answered in
    found.push(...saved);
  }

  // 2. What the admin typed
  const typed: Candidate[] = [];
  for (const input of options.addresses ?? []) {
    const address = parseAddress(input);
    if (!address) {
      rejected.push(input);
      continue;
    }
    for (const port of address.port ? [address.port] : searched.ports) {
      typed.push({
        origin: buildOrigin(address.protocol, address.host, port),
        basePath: address.basePath || undefined,
        foundBy: 'typed',
        anywhere: true,
      });
    }
  }
  await run(typed);

  if (!options.typedOnly) {
    // The machines apps may be published on: the Docker host, this machine,
    // the hosts of saved apps and the one the admin's browser used
    const hosts = options.hosts ?? [
      ...new Set(
        [
          // In a container on a bridge network the default gateway is the
          // Docker host. Outside a container it is the router: left alone.
          options.gateway
            ? await options.gateway()
            : (await isInContainer())
              ? await getDefaultGateway()
              : undefined,
          'host.docker.internal',
          '127.0.0.1',
          ...savedArrConnections().map((connection) => hostOf(connection.url)),
          parseAddress(options.requestHost ?? '')?.host,
        ].filter((host): host is string => !!host)
      ),
    ];
    const localHosts: string[] = [];
    for (const host of hosts) {
      if ((await resolveLocalHost(host, lookup)).length > 0) {
        localHosts.push(host);
      }
    }
    searched.hosts = localHosts;

    // 3. Docker, when its socket is mounted
    const docker =
      options.docker === undefined ? new DockerAPI() : options.docker;
    if (docker) {
      const socket = await docker.socketState();
      if (socket.state === 'ok') {
        try {
          const containers = await docker.listContainers();
          searched.docker = 'used';
          await run(dockerCandidates(containers, catalog, localHosts));
        } catch {
          searched.docker = 'no_answer';
        }
      } else {
        searched.docker =
          socket.state === 'no_permission' ? 'no_permission' : 'not_mounted';
      }
    }

    // 4. The usual container names, which only resolve on a Docker network
    // Allseerr shares with them
    const names: Candidate[] = [];
    for (const app of catalog) {
      for (const name of app.names) {
        searched.names.push(name);
        names.push({
          origin: buildOrigin('http', name, app.port),
          foundBy: 'name',
        });
      }
    }
    searched.names = [...new Set(searched.names)];
    await run(names);

    // 5. The usual ports on each host
    await run(
      localHosts.flatMap((host) =>
        searched.ports.map((port) => ({
          origin: buildOrigin('http', host, port),
          foundBy: 'host' as const,
        }))
      )
    );

    // 6. The apps Allseerr installed, wherever the owner wanted them
    await run(await installedCandidates());

    // 7. What the apps found so far know about the others
    await run(await chainCandidates(found, timeout));
  }

  const merged = foldRefound(merge(found));

  // A typed address may be an app that is saved already
  const connections = savedArrConnections();
  for (const entry of merged) {
    const match = entry.saved
      ? undefined
      : connections.find(
          (connection) =>
            connection.url === entry.app.url ||
            (!!entry.app.apiKey && connection.apiKey === entry.app.apiKey)
        );
    if (match) {
      entry.saved = {
        service: SETTINGS_KEY[match.kind] ?? 'chaptarr',
        name: match.name,
      };
      entry.app.apiKey = match.apiKey;
      entry.app.access = 'key_found';
    }
  }

  // What the admin typed after the last search still holds
  const before = options.previousId
    ? [...(getDiscovery(options.previousId)?.values() ?? [])]
    : [];
  for (const { app } of merged) {
    const typed = before.find(
      (entry) =>
        entry.app.kind === app.kind &&
        entry.app.url === app.url &&
        (entry.app.keyTyped || !!entry.app.login)
    )?.app;
    if (typed && !app.apiKey) {
      app.access = typed.access;
      app.apiKey = typed.apiKey;
      app.keyTyped = typed.keyTyped;
      app.apiVersion ??= typed.apiVersion;
      app.version ??= typed.version;
      app.instanceName ??= typed.instanceName;
      app.login = typed.login;
    }
  }

  for (const entry of merged) {
    const { app } = entry;
    const apiKey = app.apiKey ? undefined : installedKeyOf(entry);
    const answer = apiKey
      ? await probeServarrWithKey(app.url, apiKey, {
          catalog,
          timeout,
          addresses: app.addresses,
        })
      : null;
    if (answer) {
      app.access = 'key_found';
      app.apiKey = apiKey;
      // Not one the app hands to everybody
      app.keyTyped = true;
      app.apiVersion = answer.apiVersion;
      app.version = answer.version;
      app.instanceName = answer.instanceName;
    }
  }

  const id = randomUUID();
  const names = nameApps(merged);
  const apps = new Map<string, DiscoveredEntry>();
  const result: DiscoveredApp[] = merged.map((entry, index) => {
    const appId = `${entry.app.kind}-${index + 1}`;
    apps.set(appId, {
      id: appId,
      name: names[index],
      ownName: ownNameOf(entry),
      app: entry.app,
      saved: entry.saved,
    });
    return toPublic(appId, names[index], entry);
  });

  // An address with nothing at it must not push out the search the page uses
  if (apps.size > 0 || !options.typedOnly) {
    sessions.set(id, { usedAt: Date.now(), apps });
    pruneSessions();
  }

  return { id, apps: result, searched, rejected };
};
