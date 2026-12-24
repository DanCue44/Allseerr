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
import { servarrKindFromName } from '@server/lib/stack/apps';
import type {
  ArrConnection,
  ArrInspection,
  ProwlarrInspection,
} from '@server/lib/stack/inspect';
import {
  ArrReadError,
  inspectArr,
  inspectProwlarr,
} from '@server/lib/stack/inspect';
import { buildOrigin } from '@server/lib/stack/network';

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
}

export interface CheckApp {
  kind: StackAppKind;
  name: string;
  url?: string;
  /** A login name another app already knows, to prefill a form */
  username?: string;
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
}

const stateOf = (items: CheckItem[]): CheckState =>
  items.length === 0
    ? 'unknown'
    : items.every((item) => item.ok)
      ? 'on'
      : items.some((item) => item.ok)
        ? 'partial'
        : 'off';

const isBookServer = (kind: StackAppKind): boolean =>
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

const FAKE_DETECTOR = 'FakeDetector';
// NZBGet got its extension manager in 23.0
const NZBGET_WITH_EXTENSIONS = '23.0';

const hasName = (names: string[], name: string): boolean =>
  names.some((entry) => entry.toLowerCase() === name.toLowerCase());

export interface NzbgetFacts {
  version: string;
  /** Missing when NZBGet is too old to list extensions */
  extensions?: NzbgetExtension[];
  config: NzbgetOption[];
  /** Whether NZBGet can run the extension (false: no Python, for example) */
  runnable?: boolean;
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

  if (
    compareVersions(facts.version, NZBGET_WITH_EXTENSIONS) < 0 ||
    !facts.extensions
  ) {
    return {
      ...base,
      state: 'unknown',
      reason: 'nzbget_too_old',
      items: [],
      notes: [],
    };
  }

  const extension = facts.extensions.find(
    (entry) => entry.Name.toLowerCase() === FAKE_DETECTOR.toLowerCase()
  );
  if (!extension) {
    return {
      ...base,
      state: 'off',
      reason: 'not_installed',
      items: [{ key: 'installed', ok: false }],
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

const RENAME_OPTIONS = ['ParRename', 'RarRename', 'DirectRename'];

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

const prowlarrImplementation = (kind: StackAppKind): string | undefined => {
  switch (kind) {
    case 'sonarr':
      return 'sonarr';
    case 'radarr':
      return 'radarr';
    case 'lidarr':
      return 'lidarr';
    default:
      // Prowlarr knows the book servers as Readarr
      return isBookServer(kind) ? 'readarr' : undefined;
  }
};

/** Prowlarr: every connected arr is linked with full sync */
export const checkProwlarrSync = (
  app: CheckApp,
  prowlarr: Pick<ProwlarrInspection, 'applications' | 'indexers'>,
  arrs: ConnectedArr[]
): StackCheck => {
  const items: CheckItem[] = arrs.map((arr) => {
    const implementation = prowlarrImplementation(arr.kind);
    const sameType = prowlarr.applications.filter(
      (application) =>
        application.implementation.toLowerCase() === implementation
    );
    const sameKind = arrs.filter(
      (other) => prowlarrImplementation(other.kind) === implementation
    );
    const match =
      sameType.find(
        (application) =>
          !!application.baseUrl && sameServiceUrl(application.baseUrl, arr.url)
      ) ??
      (sameKind.length === 1 && sameType.length === 1
        ? sameType[0]
        : undefined);

    return {
      key: `arr:${arr.url}`,
      label: arr.name,
      ok: match?.syncLevel === 'fullSync',
      value: match?.syncLevel ?? 'not_linked',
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

export interface StackChecksInput {
  nzbget?: { url: string; username: string; password: string };
  cleanuparr?: { url: string; apiKey?: string };
  prowlarr?: { url: string; apiKey: string };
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

const nzbgetChecks = async (
  login: NonNullable<StackChecksInput['nzbget']>
): Promise<StackCheck[]> => {
  const app: CheckApp = { kind: 'nzbget', name: 'NZBGet', url: login.url };
  const api = new NzbgetAPI(login);

  try {
    const [version, config] = await Promise.all([
      api.getVersion(),
      api.getConfig(),
    ]);
    let extensions: NzbgetExtension[] | undefined;
    let runnable: boolean | undefined;

    if (compareVersions(version, NZBGET_WITH_EXTENSIONS) >= 0) {
      extensions = await api.loadExtensions();
      const entry = extensions.find(
        (extension) =>
          extension.Name.toLowerCase() === FAKE_DETECTOR.toLowerCase()
      )?.Entry;
      runnable = entry ? await api.testExtension(entry) : undefined;
    }

    return [
      checkNzbgetFakeDetector(app, { version, extensions, config, runnable }),
      checkNzbgetFileNames(app, config),
    ];
  } catch (e) {
    const reason = failureReason(e);
    return (['nzbgetFakeDetector', 'nzbgetFileNames'] as const).map((kind) => ({
      id: `${kind}:${login.url}`,
      kind,
      state: 'unknown' as const,
      reason,
      app,
      items: [],
      notes: [],
    }));
  }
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

/**
 * Runs every check: the saved arrs always, and NZBGet, Cleanuparr and
 * Prowlarr when their address and login are given. Those logins are used
 * for this run and not saved.
 */
export const runStackChecks = async (
  input: StackChecksInput = {}
): Promise<{ arrs: ConnectedArr[]; checks: StackCheck[] }> => {
  const checks: StackCheck[] = [];
  const arrs: ConnectedArr[] = [];
  let nzbgetSeen: CheckApp | undefined;

  for (const connection of savedArrConnections()) {
    const app: CheckApp = {
      kind: connection.kind,
      name: connection.name,
      url: connection.url,
    };

    try {
      const inspection = await inspectArr(connection);
      app.kind = servarrKindFromName(inspection.appName) ?? connection.kind;
      arrs.push({ kind: app.kind, name: app.name, url: connection.url });
      checks.push(checkFailedDownloadHandling(app, inspection));

      const nzbget = inspection.downloadClients.find(
        (client) => client.implementation.toLowerCase() === 'nzbget'
      );
      if (nzbget?.host && !nzbgetSeen) {
        // The arr takes a URL base with or without its slashes
        const urlBase = (nzbget.urlBase ?? '').replace(/^\/+|\/+$/g, '');
        nzbgetSeen = {
          kind: 'nzbget',
          name: nzbget.name || 'NZBGet',
          url: `${buildOrigin(
            nzbget.useSsl ? 'https' : 'http',
            nzbget.host,
            nzbget.port ?? 6789
          )}${urlBase ? `/${urlBase}` : ''}`,
          username: nzbget.username,
        };
      }
    } catch (e) {
      arrs.push({ kind: app.kind, name: app.name, url: connection.url });
      checks.push({
        id: `failedDownloadHandling:${connection.url}`,
        kind: 'failedDownloadHandling',
        state: 'unknown',
        reason: failureReason(e),
        app,
        items: [],
        notes: [],
      });
    }
  }

  if (input.nzbget) {
    checks.push(...(await nzbgetChecks(input.nzbget)));
  } else if (nzbgetSeen) {
    // An arr knows where NZBGet is and its user name, never its password
    for (const kind of ['nzbgetFakeDetector', 'nzbgetFileNames'] as const) {
      checks.push({
        id: `${kind}:${nzbgetSeen.url}`,
        kind,
        state: 'unknown',
        reason: 'login_needed',
        app: nzbgetSeen,
        items: [],
        notes: [],
      });
    }
  }

  checks.push(
    input.cleanuparr
      ? await cleanuparrCheck(
          input.cleanuparr,
          arrs,
          !!input.nzbget || !!nzbgetSeen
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

  if (input.prowlarr) {
    const app: CheckApp = {
      kind: 'prowlarr',
      name: 'Prowlarr',
      url: input.prowlarr.url,
    };
    try {
      checks.push(
        checkProwlarrSync(app, await inspectProwlarr(input.prowlarr), arrs)
      );
    } catch (e) {
      checks.push({
        id: `prowlarrSync:${input.prowlarr.url}`,
        kind: 'prowlarrSync',
        state: 'unknown',
        reason: failureReason(e),
        app,
        items: [],
        notes: [],
      });
    }
  } else {
    checks.push({
      id: 'prowlarrSync',
      kind: 'prowlarrSync',
      state: 'unknown',
      reason: 'address_needed',
      items: [],
      notes: [],
    });
  }

  checks.push(
    checkNobookendsDirectory(
      getSettings().main.mediaServerType,
      await getDirectoryStatus()
    )
  );

  return { arrs, checks };
};
