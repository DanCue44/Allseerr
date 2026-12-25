import type {
  CleanuparrArrInstance,
  CleanuparrArrType,
  CleanuparrDownloadClient,
  CleanuparrQueueCleaner,
} from '@server/api/cleanuparr';
import CleanuparrAPI, {
  CleanuparrError,
  sameServiceUrl,
} from '@server/api/cleanuparr';
import type { NzbgetExtension, NzbgetOption } from '@server/api/nzbget';
import NzbgetAPI, {
  NzbgetError,
  categoryExtensionLists,
  compareVersions,
  optionValue,
  splitExtensionList,
} from '@server/api/nzbget';
import { MediaServerType } from '@server/constants/server';
import type { NoBookEndsDirectoryStatus } from '@server/interfaces/api/userAccessInterfaces';
import { getDirectoryStatus } from '@server/lib/nobookendsDirectory';
import type { DVRSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import type { StackAppKind } from '@server/lib/stack/apps';
import { servarrKindFromStatus } from '@server/lib/stack/apps';
import type {
  ArrConnection,
  ArrInspection,
  ProwlarrApplication,
  ProwlarrInspection,
} from '@server/lib/stack/inspect';
import {
  ArrReadError,
  inspectArr,
  inspectProwlarr,
} from '@server/lib/stack/inspect';
import { buildOrigin } from '@server/lib/stack/network';
import type { NzbgetExtensionRelease } from '@server/lib/stack/nzbgetExtensions';

/**
 * The checks behind the "recommended" list of the stack flow. Every check
 * only reads. Each returns what is on, what is off and why it could not
 * tell, so the page can show a plain state and the health page can reuse it.
 */

export type CheckState =
  | 'on'
  | 'partial'
  | 'off'
  /** Could not be read: `reason` says why */
  | 'unknown'
  | 'not_applicable';

export type CheckKind =
  | 'failedDownloadHandling'
  | 'nzbgetFakeDetector'
  | 'nzbgetFileNames'
  | 'cleanuparr'
  | 'prowlarrSync'
  | 'nobookendsDirectory';

export interface CheckItem {
  key: string;
  /** A name from the app itself, such as a download client's */
  label?: string;
  ok: boolean;
  value?: string | number | boolean;
  /** For an item that is about another app: its id in the discovery */
  appId?: string;
}

export interface CheckApp {
  kind: StackAppKind;
  name: string;
  url?: string;
  /** Its id in the discovery the checks were run for */
  appId?: string;
  /** A login name another app already knows, to prefill a form */
  username?: string;
  /** The app that knows the login name */
  knownBy?: string;
}

export interface StackCheck {
  id: string;
  kind: CheckKind;
  state: CheckState;
  reason?: string;
  app?: CheckApp;
  items: CheckItem[];
  notes: string[];
}

/** An arr the checks are run for */
export interface ConnectedArr {
  kind: StackAppKind;
  name: string;
  url: string;
  appId?: string;
}

const stateOf = (items: CheckItem[]): CheckState =>
  items.length === 0
    ? 'unknown'
    : items.every((item) => item.ok)
      ? 'on'
      : items.some((item) => item.ok)
        ? 'partial'
        : 'off';

export const isBookServer = (kind: StackAppKind): boolean =>
  kind === 'talearr' || kind === 'chaptarr' || kind === 'readarr';

/**
 * Failed Download Handling: the arr drops a download that failed and looks
 * for another one by itself.
 */
export const checkFailedDownloadHandling = (
  app: CheckApp,
  inspection: Pick<ArrInspection, 'downloadConfig' | 'downloadClients'>
): StackCheck => {
  const id = `failedDownloadHandling:${app.url ?? app.name}`;
  const config = inspection.downloadConfig;

  if (!config) {
    return {
      id,
      kind: 'failedDownloadHandling',
      state: 'unknown',
      reason: 'not_readable',
      app,
      items: [],
      notes: [],
    };
  }

  const clients = inspection.downloadClients.filter((client) => client.enabled);
  const items: CheckItem[] = [
    { key: 'autoRedownloadFailed', ok: config.autoRedownloadFailed },
  ];
  if (config.autoRedownloadFailedFromInteractiveSearch !== undefined) {
    items.push({
      key: 'autoRedownloadFailedFromInteractiveSearch',
      ok: config.autoRedownloadFailedFromInteractiveSearch,
    });
  }
  for (const client of clients) {
    items.push({
      key: `removeFailedDownloads:${client.id}`,
      label: client.name,
      ok: client.removeFailedDownloads,
    });
  }

  const notes: string[] = [];
  if (!config.completedDownloadHandling) {
    // Reported, not counted: someone may have turned it off on purpose
    notes.push('completed_download_handling_off');
  }
  if (clients.length === 0) {
    notes.push('no_download_client');
  }

  return {
    id,
    kind: 'failedDownloadHandling',
    state: stateOf(items),
    app,
    items,
    notes,
  };
};

export const FAKE_DETECTOR = 'FakeDetector';
// NZBGet got its extension manager in 23.0
export const NZBGET_WITH_EXTENSIONS = '23.0';

export const hasName = (names: string[], name: string): boolean =>
  names.some((entry) => entry.toLowerCase() === name.toLowerCase());

export interface NzbgetFacts {
  version: string;
  /** Missing when NZBGet is too old to list extensions */
  extensions?: NzbgetExtension[];
  config: NzbgetOption[];
  /** Whether NZBGet can run the extension (false: no Python, for example) */
  runnable?: boolean;
  /** The version that would be installed, when it is not there yet */
  release?: NzbgetExtensionRelease;
}

/**
 * FakeDetector: installed, switched on for downloads without a category and
 * in every category that has its own extension list (such a list replaces
 * the global one), and able to run.
 */
export const checkNzbgetFakeDetector = (
  app: CheckApp,
  facts: NzbgetFacts
): StackCheck => {
  const base = {
    id: `nzbgetFakeDetector:${app.url ?? app.name}`,
    kind: 'nzbgetFakeDetector' as const,
    app,
  };

  const extension = facts.extensions?.find(
    (entry) => entry.Name.toLowerCase() === FAKE_DETECTOR.toLowerCase()
  );
  const needed =
    (!extension && facts.release?.minVersion) || NZBGET_WITH_EXTENSIONS;
  if (compareVersions(facts.version, needed) < 0 || !facts.extensions) {
    return {
      ...base,
      state: 'unknown',
      reason: 'nzbget_too_old',
      items: [],
      notes: [],
    };
  }

  if (!extension) {
    return {
      ...base,
      state: 'off',
      reason: 'not_installed',
      items: [{ key: 'installed', ok: false, value: facts.release?.version }],
      notes: [],
    };
  }

  const items: CheckItem[] = [
    { key: 'installed', ok: true, value: extension.Version },
    {
      key: 'global',
      ok: hasName(
        splitExtensionList(optionValue(facts.config, 'Extensions')),
        FAKE_DETECTOR
      ),
    },
  ];
  for (const category of categoryExtensionLists(facts.config)) {
    if (category.extensions.length > 0) {
      items.push({
        key: `category:${category.category}`,
        label: category.name,
        ok: hasName(category.extensions, FAKE_DETECTOR),
      });
    }
  }
  if (facts.runnable !== undefined) {
    items.push({ key: 'runnable', ok: facts.runnable });
  }

  if (facts.runnable === false) {
    // Switched on or not, NZBGet cannot start it (no Python, for example),
    // so nothing is being checked
    return { ...base, state: 'off', reason: 'not_runnable', items, notes: [] };
  }

  // "Installed" alone is not "partly on": judge by where it is switched on
  const switches = items.filter(
    (item) => item.key !== 'installed' && item.key !== 'runnable'
  );
  const state = stateOf(switches);

  return {
    ...base,
    state,
    reason: state === 'off' ? 'not_enabled' : undefined,
    items,
    notes: [],
  };
};

export const RENAME_OPTIONS = ['ParRename', 'RarRename', 'DirectRename'];

/** NZBGet's own ways of giving scrambled files their names back */
export const checkNzbgetFileNames = (
  app: CheckApp,
  config: NzbgetOption[]
): StackCheck => {
  const items = RENAME_OPTIONS.map((name) => {
    const value = optionValue(config, name);
    return { key: name, ok: value?.toLowerCase() === 'yes', value };
  });

  return {
    id: `nzbgetFileNames:${app.url ?? app.name}`,
    kind: 'nzbgetFileNames',
    state: stateOf(items),
    app,
    items,
    notes: [],
  };
};

export interface CleanuparrFacts {
  /** Per arr type, the instances Cleanuparr watches */
  arrs: Partial<Record<CleanuparrArrType, CleanuparrArrInstance[]>>;
  queueCleaner?: CleanuparrQueueCleaner;
  downloadClients: CleanuparrDownloadClient[];
}

const cleanuparrTypes = (kind: StackAppKind): CleanuparrArrType[] => {
  if (kind === 'sonarr' || kind === 'radarr' || kind === 'lidarr') {
    return [kind];
  }
  // Book servers are added as Readarr, or as Chaptarr in newer versions
  return isBookServer(kind) ? ['chaptarr', 'readarr'] : [];
};

/**
 * Cleanuparr: watches every connected arr and has its queue cleaner on
 */
export const checkCleanuparr = (
  app: CheckApp,
  facts: CleanuparrFacts,
  arrs: ConnectedArr[],
  stackHasNzbget = false
): StackCheck => {
  const items: CheckItem[] = arrs.map((arr) => {
    const instances = cleanuparrTypes(arr.kind).flatMap(
      (type) => facts.arrs[type] ?? []
    );
    const sameKind = arrs.filter((other) =>
      cleanuparrTypes(other.kind).some((type) =>
        cleanuparrTypes(arr.kind).includes(type)
      )
    );
    const match =
      instances.find((instance) => sameServiceUrl(instance.url, arr.url)) ??
      // The two apps may reach the arr by different addresses. With one arr
      // of a kind on each side it is the same one.
      (sameKind.length === 1 && instances.length === 1
        ? instances[0]
        : undefined);

    return {
      key: `arr:${arr.url}`,
      label: arr.name,
      ok: match?.enabled === true,
      value: match ? (match.enabled ? 'watched' : 'disabled') : 'missing',
    };
  });
  items.push({
    key: 'queueCleaner',
    ok: facts.queueCleaner?.enabled === true,
  });

  const notes: string[] = [];
  if (stackHasNzbget) {
    // Cleanuparr watches SABnzbd and torrent clients, not NZBGet
    notes.push('nzbget_not_watched');
  }
  if (facts.downloadClients.filter((client) => client.enabled).length === 0) {
    notes.push('no_download_client');
  }

  return {
    id: `cleanuparr:${app.url ?? app.name}`,
    kind: 'cleanuparr',
    state: stateOf(items),
    app,
    items,
    notes,
  };
};

/** The type Prowlarr knows an arr as, or undefined when it knows none */
export const prowlarrImplementation = (
  kind: StackAppKind
): 'Sonarr' | 'Radarr' | 'Lidarr' | 'Readarr' | undefined => {
  switch (kind) {
    case 'sonarr':
      return 'Sonarr';
    case 'radarr':
      return 'Radarr';
    case 'lidarr':
      return 'Lidarr';
    default:
      // Prowlarr knows the book servers as Readarr
      return isBookServer(kind) ? 'Readarr' : undefined;
  }
};

/**
 * The link Prowlarr has to an arr. The two apps may reach the arr by
 * different addresses: with one arr of a kind and one link of that type it
 * is the same one. `known` is every arr of the stack, readable or not.
 */
export const findProwlarrLink = <T extends ProwlarrApplication>(
  applications: T[],
  arr: Pick<ConnectedArr, 'kind' | 'url'>,
  known: Pick<ConnectedArr, 'kind'>[]
): T | undefined => {
  const implementation = prowlarrImplementation(arr.kind);
  const sameType = applications.filter(
    (application) =>
      application.implementation.toLowerCase() === implementation?.toLowerCase()
  );
  const sameKind = known.filter(
    (other) => prowlarrImplementation(other.kind) === implementation
  );

  return (
    sameType.find(
      (application) =>
        !!application.baseUrl && sameServiceUrl(application.baseUrl, arr.url)
    ) ??
    (sameKind.length === 1 && sameType.length === 1 ? sameType[0] : undefined)
  );
};

/** Prowlarr: every connected arr is linked with full sync */
export const checkProwlarrSync = (
  app: CheckApp,
  prowlarr: Pick<ProwlarrInspection, 'applications' | 'indexers'>,
  arrs: ConnectedArr[],
  known: Pick<ConnectedArr, 'kind'>[] = arrs
): StackCheck => {
  const items: CheckItem[] = arrs.map((arr) => {
    const match = findProwlarrLink(prowlarr.applications, arr, known);

    return {
      key: `arr:${arr.url}`,
      label: arr.name,
      ok: match?.syncLevel === 'fullSync',
      value: match?.syncLevel ?? 'not_linked',
      ...(arr.appId ? { appId: arr.appId } : {}),
    };
  });

  return {
    id: `prowlarrSync:${app.url ?? app.name}`,
    kind: 'prowlarrSync',
    state: stateOf(items),
    // Nothing to link yet
    reason: items.length === 0 ? 'no_arrs' : undefined,
    app,
    items,
    notes: prowlarr.indexers.total === 0 ? ['no_indexers'] : [],
  };
};

/** The NoBookEnds directory, which only works with Plex */
export const checkNobookendsDirectory = (
  mediaServerType: number,
  status: NoBookEndsDirectoryStatus
): StackCheck => {
  const base = {
    id: 'nobookendsDirectory',
    kind: 'nobookendsDirectory' as const,
    items: [],
  };

  if (mediaServerType !== MediaServerType.PLEX) {
    return { ...base, state: 'not_applicable', reason: 'plex_only', notes: [] };
  }

  const notes: string[] = [];
  if (status.applicationUrlMissing) {
    notes.push('application_url_missing');
  }
  if (status.plexMissing) {
    notes.push('plex_token_missing');
  }

  return { ...base, state: status.enabled ? 'on' : 'off', notes };
};

/** An arr to check: one that is saved, or one a discovery found */
export interface ArrToCheck extends ArrConnection {
  name: string;
  appId?: string;
}

export interface NzbgetToCheck {
  url: string;
  name?: string;
  appId?: string;
  addresses?: string[];
  /** Without one the checks only say that a login is needed */
  login?: { username: string; password: string };
}

export interface StackChecksInput {
  /** The arrs to check (default: the ones saved in Allseerr) */
  arrs?: ArrToCheck[];
  /** Arrs that were found but cannot be read yet (no key) */
  unreadArrs?: Pick<ConnectedArr, 'kind'>[];
  /** The NZBGets to check (default: the one the arrs download with) */
  nzbgets?: NzbgetToCheck[];
  cleanuparr?: { url: string; apiKey?: string };
  prowlarr?: {
    url: string;
    /** Missing for one that was found but not opened yet */
    apiKey?: string;
    name?: string;
    appId?: string;
    addresses?: string[];
  };
  /** NZBGet's official extension list, for the version that would be installed */
  extensionList?: () => Promise<NzbgetExtensionRelease[] | undefined>;
}

const servarrUrl = (server: DVRSettings): string =>
  `${server.useSsl ? 'https' : 'http'}://${server.hostname}:${server.port}${(
    server.baseUrl ?? ''
  ).replace(/\/+$/, '')}`;

/** The arrs saved in Allseerr's settings, as connections */
export const savedArrConnections = (): (ArrConnection & { name: string })[] => {
  const settings = getSettings();
  const from = (
    servers: DVRSettings[],
    kind: StackAppKind,
    apiVersion: 'v1' | 'v3'
  ) =>
    servers.map((server) => ({
      kind,
      name: server.name,
      url: servarrUrl(server),
      apiKey: server.apiKey,
      apiVersion,
    }));

  return [
    ...from(settings.radarr, 'radarr', 'v3'),
    ...from(settings.sonarr, 'sonarr', 'v3'),
    ...from(settings.lidarr, 'lidarr', 'v1'),
    // Which book server it is comes from the app itself, when it is read
    ...from(settings.chaptarr, 'chaptarr', 'v1'),
  ];
};

const failureReason = (error: unknown): string =>
  error instanceof ArrReadError ||
  error instanceof NzbgetError ||
  error instanceof CleanuparrError
    ? error.reason
    : 'unexpected';

const NZBGET_CHECKS = ['nzbgetFakeDetector', 'nzbgetFileNames'] as const;

/** NZBGet's checks when it could not be read, and why */
const unreadNzbgetChecks = (app: CheckApp, reason: string): StackCheck[] =>
  NZBGET_CHECKS.map((kind) => ({
    id: `${kind}:${app.url ?? app.name}`,
    kind,
    state: 'unknown' as const,
    reason,
    app,
    items: [],
    notes: [],
  }));

const nzbgetChecks = async (
  nzbget: NzbgetToCheck & { login: NonNullable<NzbgetToCheck['login']> },
  extensionList: StackChecksInput['extensionList']
): Promise<StackCheck[]> => {
  const app: CheckApp = {
    kind: 'nzbget',
    name: nzbget.name ?? 'NZBGet',
    url: nzbget.url,
    ...(nzbget.appId ? { appId: nzbget.appId } : {}),
  };
  const api = new NzbgetAPI({
    url: nzbget.url,
    addresses: nzbget.addresses,
    ...nzbget.login,
  });

  try {
    const [version, config] = await Promise.all([
      api.getVersion(),
      api.getConfig(),
    ]);
    let extensions: NzbgetExtension[] | undefined;
    let runnable: boolean | undefined;
    let release: NzbgetExtensionRelease | undefined;

    if (compareVersions(version, NZBGET_WITH_EXTENSIONS) >= 0) {
      extensions = await api.loadExtensions();
      const entry = extensions.find(
        (extension) =>
          extension.Name.toLowerCase() === FAKE_DETECTOR.toLowerCase()
      )?.Entry;
      if (entry) {
        runnable = await api.testExtension(entry);
      } else {
        release = (await extensionList?.())?.find(
          (extension) => extension.name === FAKE_DETECTOR
        );
      }
    }

    return [
      checkNzbgetFakeDetector(app, {
        version,
        extensions,
        config,
        runnable,
        release,
      }),
      checkNzbgetFileNames(app, config),
    ];
  } catch (e) {
    return unreadNzbgetChecks(app, failureReason(e));
  }
};

/** The NZBGet an arr downloads with, as that arr knows it */
const nzbgetOf = (
  arrName: string,
  inspection: Pick<ArrInspection, 'downloadClients'>
): CheckApp | undefined => {
  const client = inspection.downloadClients.find(
    (entry) => entry.implementation.toLowerCase() === 'nzbget'
  );
  if (!client?.host) {
    return undefined;
  }
  // The arr takes a URL base with or without its slashes
  const urlBase = (client.urlBase ?? '').replace(/^\/+|\/+$/g, '');

  return {
    kind: 'nzbget',
    name: client.name || 'NZBGet',
    url: `${buildOrigin(
      client.useSsl ? 'https' : 'http',
      client.host,
      client.port ?? 6789
    )}${urlBase ? `/${urlBase}` : ''}`,
    username: client.username,
    knownBy: client.username ? arrName : undefined,
  };
};

const CLEANUPARR_TYPES: CleanuparrArrType[] = [
  'sonarr',
  'radarr',
  'lidarr',
  'readarr',
  'chaptarr',
];

const cleanuparrCheck = async (
  login: NonNullable<StackChecksInput['cleanuparr']>,
  arrs: ConnectedArr[],
  stackHasNzbget: boolean
): Promise<StackCheck> => {
  const app: CheckApp = {
    kind: 'cleanuparr',
    name: 'Cleanuparr',
    url: login.url,
  };
  const unknown = (reason: string): StackCheck => ({
    id: `cleanuparr:${login.url}`,
    kind: 'cleanuparr',
    state: 'unknown',
    reason,
    app,
    items: [],
    notes: [],
  });
  const api = new CleanuparrAPI(login);

  if (!(await api.isHealthy())) {
    return unknown('unreachable');
  }

  try {
    const facts: CleanuparrFacts = { arrs: {}, downloadClients: [] };
    for (const type of CLEANUPARR_TYPES) {
      try {
        facts.arrs[type] = (await api.getArrConfig(type)).instances;
      } catch (e) {
        // An older Cleanuparr does not know every type
        if (!(e instanceof CleanuparrError) || e.reason !== 'unexpected') {
          throw e;
        }
      }
    }
    facts.queueCleaner = await api.getQueueCleaner();
    facts.downloadClients = await api.getDownloadClients();

    return checkCleanuparr(app, facts, arrs, stackHasNzbget);
  } catch (e) {
    const reason = failureReason(e);
    return unknown(reason === 'unauthorized' ? 'key_needed' : reason);
  }
};

const prowlarrCheck = async (
  prowlarr: StackChecksInput['prowlarr'],
  arrs: ConnectedArr[],
  unreadArrs: StackChecksInput['unreadArrs'] = []
): Promise<StackCheck> => {
  const unknown = (reason: string, app?: CheckApp): StackCheck => ({
    id: app ? `prowlarrSync:${app.url}` : 'prowlarrSync',
    kind: 'prowlarrSync',
    state: 'unknown',
    reason,
    app,
    items: [],
    notes: [],
  });
  if (!prowlarr) {
    return unknown('address_needed');
  }

  const app: CheckApp = {
    kind: 'prowlarr',
    name: prowlarr.name ?? 'Prowlarr',
    url: prowlarr.url,
    ...(prowlarr.appId ? { appId: prowlarr.appId } : {}),
  };
  if (!prowlarr.apiKey) {
    return unknown('key_needed', app);
  }

  try {
    return checkProwlarrSync(
      app,
      await inspectProwlarr({
        url: prowlarr.url,
        apiKey: prowlarr.apiKey,
        addresses: prowlarr.addresses,
      }),
      arrs,
      [...arrs, ...unreadArrs]
    );
  } catch (e) {
    return unknown(failureReason(e), app);
  }
};

const arrChecks = async (
  arr: ArrToCheck
): Promise<{ arr: ConnectedArr; check: StackCheck; nzbget?: CheckApp }> => {
  const app: CheckApp = {
    kind: arr.kind,
    name: arr.name,
    url: arr.url,
    ...(arr.appId ? { appId: arr.appId } : {}),
  };
  const connected = (): ConnectedArr => ({
    kind: app.kind,
    name: app.name,
    url: arr.url,
    ...(arr.appId ? { appId: arr.appId } : {}),
  });

  try {
    const inspection = await inspectArr(arr);
    app.kind =
      servarrKindFromStatus(inspection.appName, inspection.instanceName) ??
      arr.kind;
    return {
      arr: connected(),
      check: checkFailedDownloadHandling(app, inspection),
      nzbget: nzbgetOf(arr.name, inspection),
    };
  } catch (e) {
    return {
      arr: connected(),
      check: {
        id: `failedDownloadHandling:${arr.url}`,
        kind: 'failedDownloadHandling',
        state: 'unknown',
        reason: failureReason(e),
        app,
        items: [],
        notes: [],
      },
    };
  }
};

/**
 * Runs every check: for the arrs that are saved, or for the apps a discovery
 * found when they are given. A login is used for this run and not saved.
 */
export const runStackChecks = async (
  input: StackChecksInput = {}
): Promise<{ arrs: ConnectedArr[]; checks: StackCheck[] }> => {
  const read = await Promise.all(
    (input.arrs ?? savedArrConnections()).map(arrChecks)
  );
  const arrs = read.map((entry) => entry.arr);
  const checks = read.map((entry) => entry.check);
  const nzbgetsInUse = read.flatMap((entry) => entry.nzbget ?? []);

  if (input.nzbgets) {
    for (const nzbget of input.nzbgets) {
      if (nzbget.login) {
        checks.push(
          ...(await nzbgetChecks(
            { ...nzbget, login: nzbget.login },
            input.extensionList
          ))
        );
        continue;
      }
      // An arr knows NZBGet's user name, never its password. It may reach it
      // by another address: with one NZBGet everywhere it is the same one.
      const addresses = new Set(nzbgetsInUse.map((entry) => entry.url));
      const same =
        nzbgetsInUse.find(
          (entry) => !!entry.url && sameServiceUrl(entry.url, nzbget.url)
        ) ??
        (input.nzbgets.length === 1 && addresses.size === 1
          ? nzbgetsInUse[0]
          : undefined);
      checks.push(
        ...unreadNzbgetChecks(
          {
            kind: 'nzbget',
            name: nzbget.name ?? 'NZBGet',
            url: nzbget.url,
            ...(nzbget.appId ? { appId: nzbget.appId } : {}),
            username: same?.username,
            knownBy: same?.knownBy,
          },
          'login_needed'
        )
      );
    }
  } else if (nzbgetsInUse.length > 0) {
    checks.push(...unreadNzbgetChecks(nzbgetsInUse[0], 'login_needed'));
  }

  checks.push(
    input.cleanuparr
      ? await cleanuparrCheck(
          input.cleanuparr,
          arrs,
          !!input.nzbgets?.length || nzbgetsInUse.length > 0
        )
      : {
          id: 'cleanuparr',
          kind: 'cleanuparr',
          state: 'unknown',
          reason: 'address_needed',
          items: [],
          notes: [],
        }
  );

  checks.push(await prowlarrCheck(input.prowlarr, arrs, input.unreadArrs));

  checks.push(
    checkNobookendsDirectory(
      getSettings().main.mediaServerType,
      await getDirectoryStatus()
    )
  );

  return { arrs, checks };
};
