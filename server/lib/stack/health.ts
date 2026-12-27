import { sameServiceUrl } from '@server/api/cleanuparr';
import LazyLibrarianAPI, {
  isLazyLibrarianConfigured,
} from '@server/api/lazylibrarian';
import type { DVRSettings } from '@server/lib/settings';
import { getSettings, resolveBookService } from '@server/lib/settings';
import { takeTurn } from '@server/lib/stack/apply';
import type { StackAppKind, StackSettingsKey } from '@server/lib/stack/apps';
import { servarrKindFromStatus, stackApp } from '@server/lib/stack/apps';
import type { StackChange } from '@server/lib/stack/changes';
import {
  checkFailedDownloadHandling,
  savedArrConnections,
} from '@server/lib/stack/checks';
import { serviceOf } from '@server/lib/stack/connect';
import { turnOnDownloadHandling } from '@server/lib/stack/downloadHandling';
import type {
  ArrConnection,
  ArrInspection,
  StackHealthMessage,
} from '@server/lib/stack/inspect';
import {
  ArrReadError,
  ArrReader,
  fieldValue,
  inspectArr,
  inspectProwlarr,
  jsonList,
} from '@server/lib/stack/inspect';
import type { HostLookup } from '@server/lib/stack/network';
import {
  buildOrigin,
  cleanServiceUrl,
  mapLimit,
  parseAddress,
  resolveLocalHost,
} from '@server/lib/stack/network';
import { failureOf } from '@server/lib/stack/outcome';
import { probeOrigin, probeServarrWithKey } from '@server/lib/stack/probe';
import type { StepOutcome } from '@server/lib/stack/steps';
import {
  countUnsentRequests,
  resendUnsentRequests,
} from '@server/lib/unsentRequests';
import logger from '@server/logger';
import { proxyRequestInterceptor } from '@server/utils/customProxyAgent';
import axios from 'axios';

/**
 * The health of the media stack: every app Allseerr is connected to, whether
 * it answers, and what is wrong with it. Built on the read-only checks of
 * "Connect your stack". It changes nothing in any app, except when the admin
 * presses a fix.
 *
 * Since when an app is down is kept in memory: after a restart it counts
 * from the first check on.
 */

export type HealthAppKind = StackAppKind | 'lazylibrarian' | 'bazarr';

export type HealthProblemKind =
  /** Nothing answers at the address */
  | 'unreachable'
  /** The app does not accept its key */
  | 'unauthorized'
  /** Something else answers at the address. `app` names it when it is known. */
  | 'wrong_address'
  /** The app answers with an error of its own */
  | 'app_error'
  | 'no_root_folder'
  /** Requests are sent to a folder the app does not have (any more) */
  | 'folder_not_in_app'
  /** The app cannot get at one of its root folders */
  | 'folder_unreachable'
  | 'disk_low'
  /** One of the app's own health warnings, in its own words */
  | 'app_warning'
  /** Failed downloads are not replaced by themselves, which has a fix */
  | 'failed_downloads_off';

/** What the page can turn on right here */
export type HealthFix = 'failedDownloadHandling';

export interface HealthProblem {
  kind: HealthProblemKind;
  /** `tip`: it works, but could be set up better */
  severity: 'error' | 'warning' | 'tip';
  folder?: string;
  /** In bytes */
  freeSpace?: number;
  app?: string;
  /** The app's words, with anything that looks like a secret taken out */
  detail?: string;
  /** The status an app answered with */
  status?: number;
  fix?: HealthFix;
}

export type HealthState =
  | 'ok'
  /** It works, but something is wrong with it */
  | 'attention'
  /** Allseerr cannot use it */
  | 'down'
  /** Another app uses it at an address Allseerr has never got through to */
  | 'unknown';

export interface HealthApp {
  /** `radarr:0` for a saved server, `nzbget:<address>` for a linked app */
  id: string;
  kind: HealthAppKind;
  /** What it is: Radarr, Lumiarr, NZBGet */
  label: string;
  /** What it is saved as */
  name: string;
  url?: string;
  /** The address people open it at, when one is set */
  externalUrl?: string;
  version?: string;
  /** Not saved in Allseerr: the apps that use it */
  usedBy?: string[];
  state: HealthState;
  /** Since when Allseerr cannot use it, as far as it knows */
  downSince?: string;
  problems: HealthProblem[];
  /** Requests that go out by themselves when it is back */
  waiting: number;
  /** The last time requests that had been waiting were sent */
  resent?: { count: number; at: string };
}

export interface StackHealth {
  /** Missing until the first check is done */
  checkedAt?: string;
  apps: HealthApp[];
}

export interface HealthOptions {
  timeout?: number;
  lookup?: HostLookup;
  now?: () => number;
}

const LABEL = 'Stack Health';
const CHECKS_AT_ONCE = 4;
const TIMEOUT = 8000;
// Less than one film in 4K, or a season: the next download may not fit
const LOW_SPACE = 25 * 1000 ** 3;
const MOST_WARNINGS = 8;

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * Text from an app, safe to show: no keys, and no user name or password in
 * an address
 */
export const withoutSecrets = (text: string): string =>
  text
    .replace(/\b(https?:\/\/)[^\s/@]+@/gi, '$1')
    .replace(
      /\b(api_?key|token|passkey|password|passwd|secret|authkey|auth)(["']?\s*[=:]\s*["']?)[^\s&"',;]+/gi,
      '$1$2[hidden]'
    )
    .replace(/\b[0-9a-f]{20,}\b/gi, '[hidden]')
    .slice(0, 400);

interface Seen {
  url?: string;
  downSince?: string;
  /** It has answered before, so a linked app that stops doing so is down */
  answered: boolean;
  resent?: HealthApp['resent'];
}

const seen = new Map<string, Seen>();
let latest: StackHealth = { apps: [] };
let running: Promise<StackHealth> | undefined;
// The linked apps of the last check
let remembered: LinkedApp[] = [];

type Checked = Omit<HealthApp, 'state' | 'waiting' | 'downSince' | 'resent'>;

const DOWN: HealthProblemKind[] = [
  'unreachable',
  'unauthorized',
  'wrong_address',
  'app_error',
];

const isDown = (problems: HealthProblem[]): boolean =>
  problems.some((problem) => DOWN.includes(problem.kind));

const problemFor = (
  reason: ArrReadError['reason'],
  status?: number
): HealthProblem => {
  if (reason === 'unauthorized') {
    return { kind: 'unauthorized', severity: 'error' };
  }
  // A proxy in front of an app that is down answers for it
  if (reason === 'unreachable' || status === 502 || status === 504) {
    return { kind: 'unreachable', severity: 'error' };
  }
  return status !== undefined && status >= 500
    ? { kind: 'app_error', severity: 'error', status }
    : { kind: 'wrong_address', severity: 'error' };
};

/** Why an app could not be read */
const problemOf = (error: unknown): HealthProblem =>
  error instanceof ArrReadError
    ? problemFor(error.reason, error.status)
    : problemFor('unexpected');

const samePath = (a: string, b: string): boolean => {
  const plain = (path: string) => path.replace(/[\\/]+$/, '');
  return plain(a) === plain(b);
};

const warningsOf = (
  messages: StackHealthMessage[],
  known: HealthProblem[]
): HealthProblem[] =>
  messages
    .filter(
      ({ type, message, source }) =>
        !!message &&
        (type === 'warning' || type === 'error') &&
        // Said above already, in plain words
        !(
          source === 'RootFolderCheck' &&
          known.some((problem) => problem.kind === 'folder_unreachable')
        )
    )
    .slice(0, MOST_WARNINGS)
    .map(({ type, message, source }) => ({
      kind: 'app_warning',
      severity:
        source === 'UpdateCheck'
          ? 'tip'
          : type === 'error'
            ? 'error'
            : 'warning',
      detail: withoutSecrets(message),
    }));

/** What is wrong with an arr that answers and accepts its key */
export const arrProblems = (
  inspection: Pick<
    ArrInspection,
    'rootFolders' | 'health' | 'downloadConfig' | 'downloadClients'
  >,
  app: { kind: StackAppKind; name: string },
  /** The folders requests are sent to */
  folders: string[]
): HealthProblem[] => {
  const problems: HealthProblem[] = [];
  const { rootFolders } = inspection;

  if (rootFolders.length === 0) {
    problems.push({ kind: 'no_root_folder', severity: 'error' });
  } else {
    for (const folder of new Set(folders.filter(Boolean))) {
      if (!rootFolders.some(({ path }) => samePath(path, folder))) {
        problems.push({ kind: 'folder_not_in_app', severity: 'error', folder });
      }
    }
  }
  for (const { path, accessible, freeSpace, freeSpaceUnknown } of rootFolders) {
    if (!accessible) {
      problems.push({
        kind: 'folder_unreachable',
        severity: 'error',
        folder: path,
      });
    } else if (!freeSpaceUnknown && freeSpace < LOW_SPACE) {
      problems.push({
        kind: 'disk_low',
        severity: 'warning',
        folder: path,
        freeSpace,
      });
    }
  }
  problems.push(...warningsOf(inspection.health, problems));

  const { state } = checkFailedDownloadHandling(app, inspection);
  if (state === 'off' || state === 'partial') {
    problems.push({
      kind: 'failed_downloads_off',
      severity: 'tip',
      fix: 'failedDownloadHandling',
    });
  }
  return problems;
};

/** An app that is not saved here: another app says where it is */
interface LinkedApp {
  kind: 'prowlarr' | 'nzbget' | 'sabnzbd';
  origin: string;
  basePath: string;
  usedBy: string[];
}

interface SavedArr {
  id: string;
  service: StackSettingsKey;
  connection: ArrConnection & { name: string };
  server: DVRSettings;
}

const savedArrs = (): SavedArr[] => {
  const settings = getSettings();
  const servers = (
    ['radarr', 'sonarr', 'lidarr', 'chaptarr'] as StackSettingsKey[]
  ).flatMap((service) =>
    (settings[service] as DVRSettings[]).map((server) => ({ service, server }))
  );
  // The same servers in the same order
  return savedArrConnections().map((connection, index) => ({
    ...servers[index],
    id: `${servers[index].service}:${servers[index].server.id}`,
    connection,
  }));
};

const foldersOf = (server: DVRSettings): string[] => {
  const { activeAnimeDirectory, activeAudiobookDirectory } = server as {
    activeAnimeDirectory?: string;
    activeAudiobookDirectory?: string;
  };
  return [
    server.activeDirectory,
    activeAnimeDirectory,
    activeAudiobookDirectory,
  ].filter((folder): folder is string => !!folder);
};

const isLoopback = (host: string): boolean =>
  host === 'localhost' || host === '::1' || host.startsWith('127.');

/** The download apps and the Prowlarr an arr works with */
const linkedApps = async (
  arr: SavedArr['connection'],
  inspection: ArrInspection,
  timeout: number
): Promise<LinkedApp[]> => {
  const arrHost = parseAddress(arr.url)?.host ?? '';
  // "localhost" to an arr is the machine the arr is on
  const hostFor = (host: string) =>
    isLoopback(host) && arrHost ? arrHost : host;
  const linked: LinkedApp[] = [];

  for (const client of inspection.downloadClients) {
    const kind = client.implementation.toLowerCase();
    if (
      client.enabled &&
      client.host &&
      client.port &&
      (kind === 'nzbget' || kind === 'sabnzbd')
    ) {
      linked.push({
        kind,
        origin: buildOrigin(
          client.useSsl ? 'https' : 'http',
          hostFor(client.host),
          client.port
        ),
        basePath: '',
        usedBy: [arr.name],
      });
    }
  }

  // Prowlarr puts its own address in every indexer it hands to an arr:
  // http://prowlarr:9696/3/
  const indexers = jsonList(
    await new ArrReader(arr, timeout)
      .getOptional<unknown>('indexer')
      .catch(() => undefined)
  );
  for (const indexer of indexers) {
    const baseUrl = fieldValue(indexer, 'baseUrl');
    const address =
      /\(Prowlarr\)$/i.test(String(indexer.name ?? '')) &&
      typeof baseUrl === 'string'
        ? parseAddress(baseUrl)
        : null;
    if (address?.port) {
      linked.push({
        kind: 'prowlarr',
        origin: buildOrigin(
          address.protocol,
          hostFor(address.host),
          address.port
        ),
        basePath: address.basePath.replace(/\/\d+(\/api)?$/, ''),
        usedBy: [arr.name],
      });
    }
  }

  return linked;
};

/** The same app is often used by several others */
const mergeLinked = (linked: LinkedApp[]): LinkedApp[] => {
  const merged: LinkedApp[] = [];
  for (const next of linked) {
    const same = merged.find(
      (entry) =>
        entry.kind === next.kind &&
        entry.basePath === next.basePath &&
        sameServiceUrl(entry.origin, next.origin)
    );
    if (same) {
      same.usedBy = [...new Set([...same.usedBy, ...next.usedBy])];
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
};

const checkArr = async (
  { id, service, connection, server }: SavedArr,
  timeout: number
): Promise<{ app: Checked; linked: LinkedApp[] }> => {
  const app: Checked = {
    id,
    kind: connection.kind,
    label: stackApp(connection.kind)?.label ?? connection.name,
    name: connection.name,
    url: cleanServiceUrl(connection.url),
    externalUrl: cleanServiceUrl(server.externalUrl),
    problems: [],
  };
  if (service === 'chaptarr' && getSettings().bookService === 'talearr') {
    // What it is while it does not say so itself
    app.kind = 'talearr';
    app.label = 'Talearr';
  }

  try {
    const inspection = await inspectArr(connection, timeout);
    const kind = servarrKindFromStatus(
      inspection.appName,
      inspection.instanceName
    );
    if (kind && serviceOf(kind) !== service) {
      app.problems.push({
        kind: 'wrong_address',
        severity: 'error',
        app: stackApp(kind)?.label ?? kind,
      });
      return { app, linked: [] };
    }

    app.kind = kind ?? connection.kind;
    app.label = /lumiarr/i.test(
      `${inspection.appName} ${inspection.instanceName ?? ''}`
    )
      ? 'Lumiarr'
      : (stackApp(app.kind)?.label ?? app.label);
    app.version = inspection.version;
    if (app.kind === 'talearr') {
      // Its own version, not that of the Chaptarr it is based on
      app.version =
        (
          await probeServarrWithKey(connection.url, connection.apiKey, {
            timeout,
          })
        )?.version ?? app.version;
    }
    app.problems = arrProblems(
      inspection,
      { kind: app.kind, name: app.name },
      foldersOf(server)
    );
    return {
      app,
      linked: await linkedApps(connection, inspection, timeout),
    };
  } catch (e) {
    app.problems.push(problemOf(e));
    return { app, linked: [] };
  }
};

const checkLinked = async (
  { kind, origin, basePath, usedBy }: LinkedApp,
  { timeout = TIMEOUT, lookup }: HealthOptions
): Promise<Checked> => {
  const url = `${origin}${basePath}`;
  const label = stackApp(kind)?.label ?? kind;
  const app: Checked = {
    id: `${kind}:${url}`,
    kind,
    label,
    name: label,
    url,
    usedBy,
    problems: [],
  };
  const silent: Checked = {
    ...app,
    problems: [{ kind: 'unreachable', severity: 'error' }],
  };

  // Only a local address: another app gave it, the admin did not type it here
  const addresses = await resolveLocalHost(
    parseAddress(origin)?.host ?? '',
    lookup
  );
  if (addresses.length === 0) {
    return silent;
  }
  const found = await probeOrigin(origin, {
    timeout,
    basePath: basePath || undefined,
    addresses,
    // Prowlarr alone: with its key, when it hands that to local callers, it
    // can be asked what is wrong with it. The key is used once, not kept.
    readKeys: kind === 'prowlarr',
  });
  if (!found) {
    return silent;
  }
  if (found.kind !== kind) {
    return {
      ...app,
      problems: [
        { kind: 'wrong_address', severity: 'error', app: found.label },
      ],
    };
  }

  app.version = found.version;
  if (found.apiKey) {
    try {
      const prowlarr = await inspectProwlarr(
        { url: found.url, apiKey: found.apiKey, addresses },
        timeout
      );
      app.version = prowlarr.version ?? app.version;
      app.problems = warningsOf(prowlarr.health, []);
    } catch (e) {
      logger.debug('Prowlarr answered, but could not be read', {
        label: LABEL,
        errorMessage: errorMessage(e),
      });
    }
  }
  return app;
};

const usesLazyLibrarian = (): boolean => {
  const settings = getSettings();
  return (
    isLazyLibrarianConfigured(settings.lazylibrarian) &&
    resolveBookService(settings) === 'lazylibrarian'
  );
};

interface VersionCall {
  url: string;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  /** The version in the answer, or undefined when that is not the app's */
  version: (answer: unknown) => string | undefined;
}

/**
 * The version call of an app that is no arr. Not through its own client:
 * those wait without end and log every failure, which is too much for
 * something that runs every few minutes.
 */
const readVersion = async (
  { url, headers, params, version }: VersionCall,
  timeout: number
): Promise<string> => {
  const client = axios.create({
    timeout,
    // A key is never carried to another address
    maxRedirects: 0,
    validateStatus: () => true,
  });
  client.interceptors.request.use(proxyRequestInterceptor);

  let response;
  try {
    response = await client.get<unknown>(url, { headers, params });
  } catch {
    throw new ArrReadError('unreachable');
  }
  const { status, data } = response;
  const found = status === 200 ? version(data) : undefined;
  if (found !== undefined) {
    return found;
  }
  // LazyLibrarian answers 200 and says in words that the key is wrong
  const refused =
    status === 401 ||
    status === 403 ||
    (status === 200 && /api ?key/i.test(JSON.stringify(data) ?? ''));
  throw new ArrReadError(refused ? 'unauthorized' : 'unexpected', status);
};

const checkSimple = async (
  app: Omit<Checked, 'problems' | 'name'>,
  call: VersionCall,
  timeout: number
): Promise<Checked> => {
  try {
    const version = await readVersion(call, timeout);
    return { ...app, name: app.label, version, problems: [] };
  } catch (e) {
    return { ...app, name: app.label, problems: [problemOf(e)] };
  }
};

/** The two services that are saved on their own */
const checkOthers = (timeout: number): Promise<Checked>[] => {
  const settings = getSettings();
  const { bazarr, lazylibrarian } = settings;
  const checks: Promise<Checked>[] = [];

  if (usesLazyLibrarian()) {
    const url = LazyLibrarianAPI.buildUrl(lazylibrarian);
    checks.push(
      checkSimple(
        {
          id: 'lazylibrarian',
          kind: 'lazylibrarian',
          label: 'LazyLibrarian',
          url: cleanServiceUrl(url),
          externalUrl: cleanServiceUrl(lazylibrarian.externalUrl),
        },
        {
          url: `${url}/api`,
          params: { cmd: 'getVersion', apikey: lazylibrarian.apiKey ?? '' },
          version: (answer) => {
            const { current_version: version, install_type: type } = (answer ??
              {}) as Record<string, unknown>;
            return typeof version === 'string'
              ? version
              : typeof type === 'string'
                ? ''
                : undefined;
          },
        },
        timeout
      )
    );
  }
  if (bazarr?.hostname && bazarr.apiKey) {
    const url = `${bazarr.useSsl ? 'https' : 'http'}://${bazarr.hostname}:${
      bazarr.port
    }${bazarr.urlBase ?? ''}`;
    checks.push(
      checkSimple(
        {
          id: 'bazarr',
          kind: 'bazarr',
          label: 'Bazarr',
          url: cleanServiceUrl(url),
          externalUrl: cleanServiceUrl(bazarr.externalUrl),
        },
        {
          url: `${url}/api/system/status`,
          headers: { 'X-API-KEY': bazarr.apiKey },
          version: (answer) => {
            const version = (
              answer as { data?: { bazarr_version?: unknown } } | undefined
            )?.data?.bazarr_version;
            return typeof version === 'string' ? version : undefined;
          },
        },
        timeout
      )
    );
  }
  return checks;
};

/** Whether anything is connected that could be checked */
export const hasStackApps = (): boolean => {
  const { bazarr } = getSettings();
  return (
    savedArrConnections().length > 0 ||
    usesLazyLibrarian() ||
    (!!bazarr?.hostname && !!bazarr.apiKey)
  );
};

/** Puts what was just read next to what is known from before */
const withMemory = (app: Checked, now: number): HealthApp => {
  const known = seen.get(app.id);
  // Another address under the same id is a new start
  const before = known && known.url === app.url ? known : undefined;
  const down = isDown(app.problems);
  // Another app may reach it by an address that means nothing here
  const cannotTell = down && !!app.usedBy && !before?.answered;
  const downSince =
    down && !cannotTell
      ? (before?.downSince ?? new Date(now).toISOString())
      : undefined;

  if (!!downSince !== !!before?.downSince) {
    logger[downSince ? 'warn' : 'info'](
      downSince
        ? `${app.label} cannot be used right now`
        : `${app.label} works again`,
      {
        label: LABEL,
        app: app.name,
        reason: downSince ? app.problems[0]?.kind : undefined,
      }
    );
  }
  seen.set(app.id, {
    url: app.url,
    downSince,
    answered: !down || !!before?.answered,
    resent: before?.resent,
  });

  return {
    ...app,
    state: cannotTell
      ? 'unknown'
      : down
        ? 'down'
        : app.problems.some((problem) => problem.severity !== 'tip')
          ? 'attention'
          : 'ok',
    downSince,
    waiting: 0,
  };
};

const runChecks = async (options: HealthOptions): Promise<StackHealth> => {
  const timeout = options.timeout ?? TIMEOUT;
  const now = options.now ?? Date.now;

  const [arrs, others] = await Promise.all([
    mapLimit(savedArrs(), CHECKS_AT_ONCE, (arr) => checkArr(arr, timeout)),
    Promise.all(checkOthers(timeout)),
  ]);
  let linked = mergeLinked(arrs.flatMap((entry) => entry.linked));
  // With every arr that uses it down, a linked app is still worth a look
  const listed = new Set(linked.map((app) => app.kind));
  linked = [
    ...linked,
    ...remembered.filter(
      (app) =>
        arrs.some(({ app: arr }) => isDown(arr.problems)) &&
        !listed.has(app.kind)
    ),
  ];
  remembered = linked;

  const apps = [
    ...arrs.map((entry) => entry.app),
    ...others,
    ...(await mapLimit(linked, CHECKS_AT_ONCE, (app) =>
      checkLinked(app, { ...options, timeout })
    )),
  ].map((app) => withMemory(app, now()));

  for (const id of seen.keys()) {
    if (!apps.some((app) => app.id === id)) {
      seen.delete(id);
    }
  }

  // What was waiting for an app goes out now that it answers
  const answering = apps.filter((app) => !app.usedBy && app.state !== 'down');
  let waiting = new Map<string, number>();
  try {
    const sent = await resendUnsentRequests(
      answering.map((app) => app.id),
      now()
    );
    for (const [id, count] of sent) {
      const memory = seen.get(id);
      if (memory) {
        memory.resent = { count, at: new Date(now()).toISOString() };
      }
    }
    waiting = await countUnsentRequests(now());
  } catch (e) {
    logger.warn('Requests that were waiting could not be sent again', {
      label: LABEL,
      errorMessage: errorMessage(e),
    });
  }

  latest = {
    checkedAt: new Date(now()).toISOString(),
    apps: apps.map((app) => ({
      ...app,
      waiting: waiting.get(app.id) ?? 0,
      resent: seen.get(app.id)?.resent,
    })),
  };
  return latest;
};

/** Checks every app now. One check at a time: a second caller joins it. */
export const checkStackHealth = (
  options: HealthOptions = {}
): Promise<StackHealth> => {
  running ??= runChecks(options).finally(() => {
    running = undefined;
  });
  return running;
};

export const isStackHealthRunning = (): boolean => !!running;

/** What the last check found */
export const getStackHealth = (): StackHealth => latest;

/** Forgets everything (tests) */
export const clearStackHealth = (): void => {
  seen.clear();
  latest = { apps: [] };
  remembered = [];
};

/**
 * The fix beside a problem. The same change the button of "Connect your
 * stack" makes, so it is written down and can be undone there. Undefined
 * when there is no such app.
 */
export const fixStackHealth = async (
  appId: string,
  _fix: HealthFix,
  by?: StackChange['by']
): Promise<StepOutcome | undefined> => {
  const arr = savedArrs().find((entry) => entry.id === appId);
  if (!arr) {
    return undefined;
  }

  const known = latest.apps.find((app) => app.id === appId)?.kind;
  const done = takeTurn();
  try {
    return await turnOnDownloadHandling(
      {
        ...arr.connection,
        // A book server is saved as Chaptarr, whichever one it is
        kind: stackApp(known as StackAppKind)?.kind ?? arr.connection.kind,
      },
      by
    );
  } catch (e) {
    return { state: 'failed', ...failureOf(e) };
  } finally {
    done();
  }
};
