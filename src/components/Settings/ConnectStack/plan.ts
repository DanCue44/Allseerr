import type { StackApplyItem, StackApplyStep } from '@server/lib/stack/apply';
import type { StackAppKind } from '@server/lib/stack/apps';
import { STACK_APPS } from '@server/lib/stack/apps';
import type { PublicStackChange } from '@server/lib/stack/changes';
import type { StackCheck } from '@server/lib/stack/checks';
import type { StackConnectChoices } from '@server/lib/stack/connect';
import type { DiscoveredApp } from '@server/lib/stack/discovery';
import type { ArrInspection, StackProfile } from '@server/lib/stack/inspect';
import {
  forBookFormat,
  fourKProfileInUse,
  profileInUse,
  suggestProfile,
} from '@server/lib/stack/suggest';

/**
 * What the one button of the stack page will do, worked out from what was
 * found, what the checks say and what the admin picked. Nothing here talks
 * to the server or shows anything.
 */

/** What the page learned about one app after it was found */
export interface AppDetails {
  /** It is being read, or a key is being checked */
  reading?: boolean;
  /** Why it could not be read, in the server's words */
  problem?: string;
  /** An app that takes requests */
  arr?: ArrInspection;
  /** Prowlarr's indexers */
  indexers?: { total: number; enabled: number };
}

/** What the admin picked for one app under "Change" */
export interface AppChoice extends StackConnectChoices {
  leaveOut?: boolean;
}

export type RequestKind = 'series' | 'movies' | 'music' | 'books';

/** What requests an app takes; undefined for one that takes none */
export const requestsOf = (kind: StackAppKind): RequestKind | undefined => {
  switch (kind) {
    case 'sonarr':
      return 'series';
    case 'radarr':
      return 'movies';
    case 'lidarr':
      return 'music';
    case 'talearr':
    case 'chaptarr':
    case 'readarr':
      return 'books';
    default:
      return undefined;
  }
};

export interface Destination {
  what:
    | 'series'
    | 'series4k'
    | 'movies'
    | 'movies4k'
    | 'music'
    | 'ebooks'
    | 'audiobooks';
  folder: string;
  profile: string;
}

const nameOf = (profiles: StackProfile[], id: number | undefined) =>
  profiles.find((profile) => profile.id === id)?.name;

/**
 * Sends the 4K requests to an HD server too, or takes that back. The profile
 * for HD has to be one without 4K, so that is picked along with it.
 */
export const with4kToo = (
  arr: ArrInspection,
  choice: AppChoice,
  on: boolean
): AppChoice => {
  const { fourK } = arr;
  if (!on || !fourK) {
    return { ...choice, fourKProfileId: null };
  }
  const isHd = (id?: number) =>
    id !== undefined && fourK.hdProfileIds.includes(id);
  const hdProfiles = arr.qualityProfiles.filter(({ id }) => isHd(id));

  return {
    ...choice,
    profileId: isHd(profileInUse(arr, choice))
      ? choice.profileId
      : suggestProfile(arr.kind, hdProfiles)?.id,
    fourKProfileId:
      fourK.profiles.find(({ id }) => id === fourK.profileId)?.id ??
      suggestProfile(arr.kind, fourK.profiles, true)?.id,
  };
};

/** Whether a server can take HD and 4K requests at all */
export const canTake4kToo = ({ fourK }: ArrInspection): boolean =>
  !!fourK && fourK.profiles.length > 0 && fourK.hdProfileIds.length > 0;

/**
 * Where an app would put what is requested. Empty when it has no folder or
 * no quality profile yet, or when every format was turned off.
 */
export const destinationsOf = (
  arr: ArrInspection,
  choice: AppChoice = {}
): Destination[] => {
  const { suggested } = arr;
  const requests = requestsOf(arr.kind);

  if (requests === 'books') {
    const formats = [
      {
        what: 'ebooks' as const,
        folder:
          choice.rootFolder === undefined
            ? suggested.rootFolder
            : choice.rootFolder,
        profile: choice.profileId ?? suggested.profileId,
      },
      {
        what: 'audiobooks' as const,
        folder:
          choice.audiobookRootFolder === undefined
            ? suggested.audiobookRootFolder
            : choice.audiobookRootFolder,
        profile: choice.audiobookProfileId ?? suggested.audiobookProfileId,
      },
    ];
    return formats.flatMap(({ what, folder, profile }) => {
      const name = nameOf(arr.qualityProfiles, profile);
      return folder && name ? [{ what, folder, profile: name }] : [];
    });
  }

  const folder = choice.rootFolder ?? suggested.rootFolder;
  const profile = nameOf(arr.qualityProfiles, profileInUse(arr, choice));
  if (!requests || !folder || !profile) {
    return [];
  }
  const is4k = choice.is4k ?? suggested.is4k;
  const profile4k = nameOf(
    arr.fourK?.profiles ?? [],
    fourKProfileInUse(arr, choice)
  );
  return [
    {
      what: requests === 'music' || !is4k ? requests : `${requests}4k`,
      folder,
      profile,
    },
    ...(profile4k
      ? [
          {
            what: 'movies4k' as const,
            folder: arr.fourK?.folder ?? folder,
            profile: profile4k,
          },
        ]
      : []),
  ];
};

/** The folders and profiles to choose from for one format of a book server */
export const bookOptions = (
  arr: ArrInspection,
  format: 'ebook' | 'audiobook'
) =>
  forBookFormat(
    format,
    arr.rootFolders,
    arr.qualityProfiles,
    arr.metadataProfiles ?? []
  );

export type AppStatus =
  /** Saved in Allseerr */
  | 'connected'
  /** Saved in Allseerr, but it does not answer */
  | 'silent'
  /** The button connects it */
  | 'will_connect'
  /** The admin left it out */
  | 'left_out'
  /** It has no folder or profile to save into yet */
  | 'no_folder'
  /** It takes no requests, and there is nothing left to do for it */
  | 'ready'
  | 'needs_key'
  | 'needs_password'
  | 'reading'
  /** It could not be read */
  | 'problem'
  /** Known, but there is nothing Allseerr can set up in it */
  | 'found';

export const statusOf = (
  app: DiscoveredApp,
  details: AppDetails = {},
  choice: AppChoice = {}
): AppStatus => {
  if (app.state === 'connected') {
    return app.reachable ? 'connected' : 'silent';
  }
  if (app.kind === 'sabnzbd' || app.kind === 'cleanuparr') {
    return 'found';
  }
  if (app.state === 'needs_key') {
    return 'needs_key';
  }
  if (app.state === 'needs_login') {
    return 'needs_password';
  }
  if (details.problem) {
    return 'problem';
  }
  if (!requestsOf(app.kind)) {
    return 'ready';
  }
  if (!details.arr) {
    return 'reading';
  }
  if (destinationsOf(details.arr, choice).length > 0) {
    return choice.leaveOut ? 'left_out' : 'will_connect';
  }
  // Without a folder it cannot be connected; with every format of a book
  // server turned off it was the admin who said no
  return destinationsOf(details.arr).length > 0 ? 'left_out' : 'no_folder';
};

export type ExtraKind = Exclude<StackApplyItem['kind'], 'connect'>;

/** What has to happen before an extra can be ticked */
export type ExtraBlock =
  | 'prowlarr_key'
  | 'nzbget_password'
  | 'nzbget_too_old'
  | 'not_runnable'
  | 'application_url'
  | 'plex';

export interface StackExtra {
  kind: ExtraKind;
  /** The apps it is for, by name */
  apps: string[];
  /** What is sent to the server when it is ticked */
  items: StackApplyItem[];
  /** Whether it is ticked until the admin says otherwise */
  suggested: boolean;
  blocked?: ExtraBlock;
  /** FakeDetector: the version that would be installed */
  version?: string;
  /** FakeDetector: it is there already, only not switched on everywhere */
  installed?: boolean;
  /** File names: the options that are off */
  options?: string[];
  /** Failed downloads: some of it is on already */
  partly?: boolean;
  /** Prowlarr: how many indexers it has to hand on */
  indexers?: number;
  /** Prowlarr: what it does with the linked apps today */
  sync?: 'addOnly' | 'disabled' | 'mixed';
}

const isOff = (check: StackCheck) =>
  check.state === 'off' || check.state === 'partial';

/** The extra for one of NZBGet's checks, which come once per NZBGet */
const nzbgetExtra = (
  kind: 'nzbgetFakeDetector' | 'nzbgetFileNames',
  checks: StackCheck[]
): StackExtra | undefined => {
  const mine = checks.filter((check) => check.kind === kind);
  const extra = (from: StackCheck[]): StackExtra => ({
    kind,
    apps: from.flatMap((check) => check.app?.name ?? []),
    items: from.flatMap((check) =>
      check.app?.appId ? [{ kind, appId: check.app.appId }] : []
    ),
    suggested: false,
  });
  const blocked = (
    blocks: ExtraBlock,
    from: StackCheck[]
  ): StackExtra | undefined =>
    from.length > 0
      ? { ...extra(from), items: [], blocked: blocks }
      : undefined;

  const doable = mine.filter(
    (check) => isOff(check) && check.reason !== 'not_runnable'
  );
  if (doable.length === 0) {
    return (
      blocked(
        'nzbget_password',
        mine.filter((check) => check.reason === 'login_needed')
      ) ??
      blocked(
        'not_runnable',
        mine.filter((check) => check.reason === 'not_runnable')
      ) ??
      blocked(
        'nzbget_too_old',
        mine.filter((check) => check.reason === 'nzbget_too_old')
      )
    );
  }

  if (kind === 'nzbgetFileNames') {
    const options = [
      ...new Set(
        doable.flatMap((check) =>
          check.items.filter((item) => !item.ok).map((item) => item.key)
        )
      ),
    ];
    return {
      ...extra(doable),
      options,
      // The other two are on unless somebody turned them off
      suggested: options.every((option) => option === 'DirectRename'),
    };
  }

  const missing = doable.every((check) => check.reason === 'not_installed');
  const version = doable[0].items.find(
    (item) => item.key === 'installed'
  )?.value;
  return {
    ...extra(doable),
    installed: !missing,
    version: typeof version === 'string' ? version : undefined,
    // Installed and off is something somebody chose
    suggested: missing,
  };
};

/**
 * The extras worth offering: what is off or missing, in the order the page
 * lists them. An app that was left out is not touched by any of them. The
 * changes come newest first.
 */
export const extrasOf = (
  apps: DiscoveredApp[],
  checks: StackCheck[],
  details: Record<string, AppDetails> = {},
  choices: Record<string, AppChoice> = {},
  changes: Pick<PublicStackChange, 'kind' | 'state' | 'app'>[] = []
): StackExtra[] => {
  const app = (id: string | undefined) =>
    apps.find((entry) => entry.id === id && !choices[entry.id]?.leaveOut);
  const sync = checks.find((check) => check.kind === 'prowlarrSync');
  // Without its password NZBGet cannot be asked, but what was turned on here
  // and not undone since needs no password to be done again
  const open = checks.filter(
    (check) =>
      check.reason !== 'login_needed' ||
      changes.find(
        ({ kind, app: of }) =>
          kind === check.kind && !!of && of.url === check.app?.url
      )?.state !== 'applied'
  );
  const prowlarrId = sync?.app?.appId;

  // Prowlarr and one app each
  const linked = (
    kind: 'prowlarrLink' | 'prowlarrFullSync',
    wanted: (level: unknown) => boolean
  ): StackExtra | undefined => {
    const found = (sync?.items ?? []).flatMap((item) => {
      const target = wanted(item.value) ? app(item.appId) : undefined;
      return target ? [{ target, level: item.value }] : [];
    });
    const targets = found.map(({ target }) => target);
    const off = found.filter(({ level }) => level === 'disabled').length;
    return prowlarrId && targets.length > 0
      ? {
          kind,
          apps: targets.map((target) => target.name),
          items: targets.map((target) => ({
            kind,
            appId: prowlarrId,
            targetId: target.id,
          })),
          suggested: kind === 'prowlarrLink',
          indexers: details[prowlarrId]?.indexers?.total,
          ...(kind === 'prowlarrFullSync'
            ? {
                sync:
                  off === 0
                    ? 'addOnly'
                    : off === found.length
                      ? 'disabled'
                      : 'mixed',
              }
            : {}),
        }
      : undefined;
  };

  const extras: (StackExtra | undefined)[] = [
    sync?.reason === 'key_needed' &&
    apps.some((entry) => !!requestsOf(entry.kind))
      ? {
          kind: 'prowlarrLink',
          apps: [],
          items: [],
          suggested: false,
          blocked: 'prowlarr_key',
        }
      : linked('prowlarrLink', (level) => level === 'not_linked'),
    nzbgetExtra('nzbgetFakeDetector', open),
    nzbgetExtra('nzbgetFileNames', open),
  ];

  const retry = checks.filter(
    (check) =>
      check.kind === 'failedDownloadHandling' &&
      isOff(check) &&
      !!app(check.app?.appId)
  );
  if (retry.length > 0) {
    extras.push({
      kind: 'failedDownloadHandling',
      apps: retry.flatMap((check) => app(check.app?.appId)?.name ?? []),
      items: retry.map((check) => ({
        kind: 'failedDownloadHandling',
        appId: check.app?.appId,
      })),
      suggested: false,
      partly: retry.some((check) => check.state === 'partial'),
    });
  }

  extras.push(
    linked(
      'prowlarrFullSync',
      (level) => level !== 'not_linked' && level !== 'fullSync'
    )
  );

  const directory = checks.find(
    (check) => check.kind === 'nobookendsDirectory' && check.state === 'off'
  );
  if (directory) {
    extras.push({
      kind: 'nobookendsDirectory',
      apps: [],
      items: [{ kind: 'nobookendsDirectory' }],
      suggested: false,
      blocked: directory.notes.includes('application_url_missing')
        ? 'application_url'
        : directory.notes.includes('plex_token_missing')
          ? 'plex'
          : undefined,
    });
  }

  return extras.filter((extra): extra is StackExtra => !!extra);
};

/** Whether an extra is done with the button, given what the admin ticked */
export const isTicked = (
  extra: StackExtra,
  ticks: Partial<Record<ExtraKind, boolean>>
): boolean => !extra.blocked && (ticks[extra.kind] ?? extra.suggested);

/**
 * The extras whose last change was undone. Somebody did not want them, so
 * they are offered again without a tick. The changes come newest first.
 */
export const undoneExtras = (
  changes: Pick<PublicStackChange, 'kind' | 'state'>[]
): Partial<Record<ExtraKind, boolean>> => {
  const ticks: Partial<Record<ExtraKind, boolean>> = {};
  const seen = new Set<PublicStackChange['kind']>();
  for (const { kind, state } of changes) {
    if (
      kind !== 'connect' &&
      kind !== 'install' &&
      !seen.has(kind) &&
      state === 'undone'
    ) {
      ticks[kind] = false;
    }
    seen.add(kind);
  }
  return ticks;
};

/** What was picked for an app, as the server takes it */
const pickedFor = (choice: AppChoice = {}): Pick<StackApplyItem, 'choices'> => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { leaveOut, ...choices } = choice;
  return Object.keys(choices).length > 0 ? { choices } : {};
};

/** The list the button sends: the apps to connect, then the ticked extras */
export const itemsOf = (
  apps: DiscoveredApp[],
  details: Record<string, AppDetails>,
  choices: Record<string, AppChoice>,
  extras: StackExtra[]
): StackApplyItem[] => [
  ...apps
    .filter(
      (app) =>
        statusOf(app, details[app.id], choices[app.id]) === 'will_connect'
    )
    .map(
      (app): StackApplyItem => ({
        kind: 'connect',
        appId: app.id,
        ...pickedFor(choices[app.id]),
      })
    ),
  ...extras.flatMap((extra) => extra.items),
];

/**
 * The steps of a run as a list to send again. An app has another id after
 * every search, so it is found by its address. Undefined when one is gone,
 * or needs its key or password first.
 */
export const againOf = (
  steps: StackApplyStep[],
  apps: DiscoveredApp[],
  choices: Record<string, AppChoice>
): StackApplyItem[] | undefined => {
  const open = apps.filter(
    (app) => app.state === 'connected' || app.state === 'ready'
  );
  const idOf = (about: StackApplyStep['app']) =>
    open.find((app) => app.url === about?.url)?.id;
  const items = steps.map((step): StackApplyItem | undefined => {
    const appId = idOf(step.app);
    const targetId = idOf(step.target);
    return (step.app && !appId) || (step.target && !targetId)
      ? undefined
      : {
          kind: step.kind,
          ...(appId ? { appId } : {}),
          ...(targetId ? { targetId } : {}),
          ...(step.kind === 'connect' && appId
            ? pickedFor(choices[appId])
            : {}),
        };
  });
  return items.every((item): item is StackApplyItem => !!item)
    ? items
    : undefined;
};

/**
 * The order of the list: the apps requests go to that are not connected yet,
 * then the connected ones, then what works behind them
 */
export const inOrder = (apps: DiscoveredApp[]): DiscoveredApp[] => {
  const place = (app: DiscoveredApp) =>
    requestsOf(app.kind)
      ? app.state === 'connected'
        ? 1
        : 0
      : app.kind === 'prowlarr'
        ? 2
        : 3;
  const kind = (app: DiscoveredApp) =>
    STACK_APPS.findIndex((definition) => definition.kind === app.kind);
  return [...apps].sort((a, b) => place(a) - place(b) || kind(a) - kind(b));
};

/**
 * What a full stack would have that was not found. One book server and one
 * download client are enough, so the others are not called missing.
 */
export const missingOf = (apps: DiscoveredApp[]): StackAppKind[] => {
  const has = (...kinds: StackAppKind[]) =>
    apps.some((app) => kinds.includes(app.kind));
  const missing: StackAppKind[] = [];

  for (const kind of ['sonarr', 'radarr', 'lidarr', 'prowlarr'] as const) {
    if (!has(kind)) {
      missing.push(kind);
    }
  }
  if (!has('talearr', 'chaptarr', 'readarr')) {
    missing.push('talearr');
  }
  if (!has('nzbget', 'sabnzbd')) {
    missing.push('nzbget', 'sabnzbd');
  }
  if (!has('cleanuparr')) {
    missing.push('cleanuparr');
  }
  return missing;
};

/**
 * Where the admin's own browser can open an app. Allseerr may know it by a
 * container name or as "this machine", which mean nothing to a browser on
 * another device. The machine Allseerr was opened at is the best guess then,
 * and there is none when Allseerr was opened by a public address.
 */
export const browserUrl = (
  url: string,
  pageHost: string
): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const isAddress = (host: string) =>
    /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[');
  // "localhost", "tower" and "tower.local" are names of a home network
  const isLocalName = (host: string) =>
    !host.includes('.') ||
    /\.(local|localhost|lan|home|internal|localdomain|home\.arpa)$/i.test(host);
  const host = parsed.hostname;
  const onlyHere =
    host === 'localhost' ||
    host === 'host.docker.internal' ||
    host === '[::1]' ||
    host.startsWith('127.') ||
    !(host.includes('.') || isAddress(host));

  if (onlyHere) {
    if (!isAddress(pageHost) && !isLocalName(pageHost)) {
      return undefined;
    }
    parsed.hostname = pageHost;
  }
  return parsed.toString().replace(/\/+$/, '');
};
