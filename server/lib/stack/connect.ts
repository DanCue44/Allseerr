import type { BookService } from '@server/constants/bookService';
import type { ServiceListKey } from '@server/lib/serviceSettings';
import {
  addChaptarrServer,
  addLidarrServer,
  addRadarrServer,
  addSonarrServer,
} from '@server/lib/serviceSettings';
import type {
  ChaptarrSettings,
  DVRSettings,
  LidarrSettings,
  RadarrSettings,
  SonarrSettings,
} from '@server/lib/settings';
import { getDefaultChaptarr, getSettings } from '@server/lib/settings';
import type { StackAppKind } from '@server/lib/stack/apps';
import type { StackChangeValue } from '@server/lib/stack/changes';
import type {
  ArrConnection,
  ArrInspection,
  StackProfile,
  StackRootFolder,
} from '@server/lib/stack/inspect';
import { ArrReader, jsonList } from '@server/lib/stack/inspect';
import { StackStepError } from '@server/lib/stack/outcome';
import type { BookFormat } from '@server/lib/stack/suggest';
import {
  forBookFormat,
  fourKProfileInUse,
  profileInUse,
} from '@server/lib/stack/suggest';

/**
 * Connecting an app: turning what the app itself has, and what the admin
 * picked, into the server that Settings > Services saves. The values that
 * are not asked for are the ones the Add Server dialogs start with.
 */

/**
 * What the admin picked. Anything left out uses the suggestion. For a book
 * server, `null` as a folder leaves that format out.
 */
export interface StackConnectChoices {
  /** Book servers: the ebook folder */
  rootFolder?: string | null;
  profileId?: number;
  /** Lidarr and the book servers */
  metadataProfileId?: number;
  /** Sonarr and Radarr */
  is4k?: boolean;
  /**
   * A Radarr that can keep several copies: the profile for 4K requests, and
   * `null` to send it HD requests only
   */
  fourKProfileId?: number | null;
  /** Book servers only */
  audiobookRootFolder?: string | null;
  audiobookProfileId?: number;
  audiobookMetadataProfileId?: number;
}

/**
 * Whether a connected app is scanned for what it already has, so nobody
 * requests it again. The documentation recommends it for every service.
 */
const SCAN_CONNECTED_APPS = true;

export type StackServer =
  | { service: 'radarr'; server: RadarrSettings }
  | { service: 'sonarr'; server: SonarrSettings }
  | { service: 'lidarr'; server: LidarrSettings }
  | { service: 'chaptarr'; server: ChaptarrSettings };

/** The list in the settings an app is saved in; none for the other apps */
export const serviceOf = (kind: StackAppKind): ServiceListKey | undefined => {
  switch (kind) {
    case 'radarr':
    case 'sonarr':
    case 'lidarr':
      return kind;
    case 'talearr':
    case 'chaptarr':
    case 'readarr':
      return 'chaptarr';
    default:
      return undefined;
  }
};

const pickFolder = (
  folders: StackRootFolder[],
  picked: string | undefined,
  suggested: string | undefined
): string => {
  const wanted = picked ?? suggested;
  if (!wanted) {
    throw new StackStepError('no_root_folder');
  }
  if (!folders.some((folder) => folder.path === wanted)) {
    throw new StackStepError('choice_gone', wanted);
  }
  return wanted;
};

const pickProfile = (
  profiles: StackProfile[],
  picked: number | undefined,
  suggested: number | undefined
): StackProfile => {
  const wanted = picked ?? suggested;
  if (wanted === undefined) {
    throw new StackStepError('no_profile');
  }
  const profile = profiles.find((entry) => entry.id === wanted);
  if (!profile) {
    throw new StackStepError('choice_gone');
  }
  return profile;
};

/** The name, or the name with a number behind it when it is taken */
export const freeName = (name: string, taken: string[]): string => {
  const isTaken = (candidate: string) =>
    taken.some((entry) => entry.toLowerCase() === candidate.toLowerCase());
  let candidate = name;
  for (let number = 2; isTaken(candidate); number++) {
    candidate = `${name} ${number}`;
  }
  return candidate;
};

/** Where an app answers, as the settings store it */
export const serverAddress = (
  url: string
): Pick<DVRSettings, 'hostname' | 'port' | 'useSsl' | 'baseUrl'> => {
  const parsed = new URL(url);
  const useSsl = parsed.protocol === 'https:';
  return {
    hostname: parsed.hostname,
    port: Number(parsed.port) || (useSsl ? 443 : 80),
    useSsl,
    baseUrl: parsed.pathname.replace(/\/+$/, '') || undefined,
  };
};

/** Sonarr 3 keeps the language apart from the quality; Sonarr 4 does not */
const languageProfileId = async (
  connection: ArrConnection,
  version: string | undefined
): Promise<number | undefined> => {
  if (!version || Number(version.split('.')[0]) > 3) {
    return undefined;
  }
  const profiles = jsonList(
    await new ArrReader(connection).getOptional<unknown>('languageprofile')
  );
  const id = (
    profiles.find((profile) => profile.name === 'English') ?? profiles[0]
  )?.id;
  return typeof id === 'number' ? id : undefined;
};

/**
 * The server to save for an app that was just read. Throws when the app has
 * nothing to save into, or no longer has what was picked.
 */
export const serverFor = async (
  connection: ArrConnection & { name: string; ownName?: string },
  inspection: ArrInspection,
  choices: StackConnectChoices = {}
): Promise<StackServer> => {
  const service = serviceOf(connection.kind);
  if (!service) {
    throw new StackStepError('not_supported');
  }

  const settings = getSettings();
  const { suggested } = inspection;
  const common = {
    id: 0,
    name: freeName(
      connection.ownName ?? connection.name,
      (settings[service] as DVRSettings[]).map((server) => server.name)
    ),
    ...serverAddress(connection.url),
    apiKey: connection.apiKey,
    tags: [],
    syncEnabled: SCAN_CONNECTED_APPS,
    preventSearch: false,
    tagRequests: false,
    overrideRule: [],
  };

  if (service === 'chaptarr') {
    return {
      service,
      server: {
        ...common,
        ...bookFormats(inspection, choices),
        is4k: false,
        isDefault: !getDefaultChaptarr(settings.chaptarr),
      },
    };
  }

  const activeDirectory = pickFolder(
    inspection.rootFolders,
    choices.rootFolder ?? undefined,
    suggested.rootFolder
  );

  if (service === 'lidarr') {
    const profile = pickProfile(
      inspection.qualityProfiles,
      choices.profileId,
      suggested.profileId
    );
    const metadataProfile = pickProfile(
      inspection.metadataProfiles ?? [],
      choices.metadataProfileId,
      suggested.metadataProfileId
    );
    return {
      service,
      server: {
        ...common,
        activeDirectory,
        activeProfileId: profile.id,
        activeProfileName: profile.name,
        activeMetadataProfileId: metadataProfile.id,
        activeMetadataProfileName: metadataProfile.name,
        is4k: false,
        isDefault: !settings.lidarr.some((server) => server.isDefault),
      },
    };
  }

  const is4k = choices.is4k ?? suggested.is4k;
  const profile = pickProfile(
    inspection.qualityProfiles,
    undefined,
    profileInUse(inspection, choices)
  );
  const video = {
    ...common,
    activeDirectory,
    activeProfileId: profile.id,
    activeProfileName: profile.name,
    is4k,
    // Never takes over from a default that is there already
    isDefault: !(settings[service] as DVRSettings[]).some(
      (server) => server.isDefault && server.is4k === is4k
    ),
  };

  return service === 'radarr'
    ? {
        service,
        server: {
          ...video,
          minimumAvailability: 'released',
          ...takes4kToo(inspection, choices, profile),
        },
      }
    : {
        service,
        server: {
          ...video,
          seriesType: 'standard',
          animeSeriesType: 'anime',
          animeTags: [],
          enableSeasonFolders: false,
          monitorNewItems: 'all',
          activeLanguageProfileId: await languageProfileId(
            connection,
            inspection.version
          ),
        },
      };
};

/** What makes an HD server take the 4K requests too; nothing for the others */
const takes4kToo = (
  inspection: ArrInspection,
  choices: StackConnectChoices,
  hdProfile: StackProfile
): Pick<
  RadarrSettings,
  'serves4k' | 'active4kProfileId' | 'active4kProfileName'
> => {
  const wanted = fourKProfileInUse(inspection, choices);
  if (wanted === undefined) {
    return {};
  }
  const profile = pickProfile(
    inspection.fourK?.profiles ?? [],
    undefined,
    wanted
  );
  // An HD request must never get a 4K copy
  if (!inspection.fourK?.hdProfileIds.includes(hdProfile.id)) {
    throw new StackStepError('choice_gone', hdProfile.name);
  }
  return {
    serves4k: true,
    active4kProfileId: profile.id,
    active4kProfileName: profile.name,
  };
};

/** The folders and profiles of a book server, for the formats it takes */
const bookFormats = (
  inspection: ArrInspection,
  choices: StackConnectChoices
) => {
  const { suggested } = inspection;
  const read = (
    format: BookFormat,
    folder: string | null | undefined,
    suggestedFolder: string | undefined,
    profileIds: [picked?: number, suggested?: number],
    metadataProfileIds: [picked?: number, suggested?: number]
  ) => {
    // Left out by the admin, or the app has no folder for this format
    if (folder === null || (!folder && !suggestedFolder)) {
      return undefined;
    }
    const mine = forBookFormat(
      format,
      inspection.rootFolders,
      inspection.qualityProfiles,
      inspection.metadataProfiles ?? []
    );
    return {
      directory: pickFolder(mine.rootFolders, folder, suggestedFolder),
      profile: pickProfile(mine.qualityProfiles, ...profileIds),
      metadataProfile: pickProfile(
        mine.metadataProfiles,
        ...metadataProfileIds
      ),
    };
  };

  const ebook = read(
    'ebook',
    choices.rootFolder,
    suggested.rootFolder,
    [choices.profileId, suggested.profileId],
    [choices.metadataProfileId, suggested.metadataProfileId]
  );
  const audiobook = read(
    'audiobook',
    choices.audiobookRootFolder,
    suggested.audiobookRootFolder,
    [choices.audiobookProfileId, suggested.audiobookProfileId],
    [choices.audiobookMetadataProfileId, suggested.audiobookMetadataProfileId]
  );
  if (!ebook && !audiobook) {
    throw new StackStepError('no_root_folder');
  }

  return {
    // The dialog saves 0 and empty for a format that is not set up
    activeDirectory: ebook?.directory ?? '',
    activeProfileId: ebook?.profile.id ?? 0,
    activeProfileName: ebook?.profile.name ?? '',
    activeMetadataProfileId: ebook?.metadataProfile.id ?? 0,
    activeMetadataProfileName: ebook?.metadataProfile.name ?? '',
    activeAudiobookDirectory: audiobook?.directory,
    activeAudiobookProfileId: audiobook?.profile.id,
    activeAudiobookProfileName: audiobook?.profile.name,
    activeAudiobookMetadataProfileId: audiobook?.metadataProfile.id,
    activeAudiobookMetadataProfileName: audiobook?.metadataProfile.name,
  };
};

/** What is worth showing of a server that was added. Never its key. */
export const serverValues = ({
  service,
  server,
}: StackServer): StackChangeValue[] => {
  const values: StackChangeValue[] = [{ key: 'name', after: server.name }];
  if (server.activeDirectory) {
    values.push(
      { key: 'rootFolder', after: server.activeDirectory },
      { key: 'profile', after: server.activeProfileName }
    );
  }
  if (service === 'chaptarr' && server.activeAudiobookDirectory) {
    values.push(
      { key: 'audiobookRootFolder', after: server.activeAudiobookDirectory },
      {
        key: 'audiobookProfile',
        after: server.activeAudiobookProfileName ?? '',
      }
    );
  }
  if (service === 'radarr' && server.serves4k) {
    values.push({ key: 'profile4k', after: server.active4kProfileName ?? '' });
  }
  values.push(
    { key: 'is4k', after: server.is4k },
    { key: 'isDefault', after: server.isDefault }
  );
  return values;
};

/**
 * The book service to switch to when a Talearr is connected, or undefined
 * when it stays as it is. Its extras only work when Talearr is the one that
 * is picked. Somebody who picked LazyLibrarian, or whose books go to another
 * server, keeps that.
 */
export const bookServiceChange = (
  kind: StackAppKind,
  server: StackServer
): { before: BookService | null; after: BookService } | undefined => {
  const settings = getSettings();
  const picked = settings.main.bookService;
  if (
    kind !== 'talearr' ||
    !server.server.isDefault ||
    picked === 'talearr' ||
    (picked === 'lazylibrarian' && settings.bookService === 'lazylibrarian')
  ) {
    return undefined;
  }
  return { before: picked ?? null, after: 'talearr' };
};

export const setBookService = async (
  bookService: BookService | null
): Promise<void> => {
  const settings = getSettings();
  // Set in place: assigning to `main` merges, which cannot empty a setting
  if (bookService) {
    settings.main.bookService = bookService;
  } else {
    delete settings.main.bookService;
  }
  await settings.save();
};

/** Saves a server through the code of Settings > Services */
export const saveServer = async (added: StackServer): Promise<number> => {
  switch (added.service) {
    case 'radarr':
      return (await addRadarrServer(added.server)).id;
    case 'sonarr':
      return (await addSonarrServer(added.server)).id;
    case 'lidarr':
      return (await addLidarrServer(added.server)).id;
    case 'chaptarr': {
      // The only book server is used without being marked as the default.
      // It has to be marked once there is a second one, or none would be.
      const inUse = getDefaultChaptarr(getSettings().chaptarr);
      if (inUse && !added.server.isDefault) {
        inUse.isDefault = true;
      }
      return (await addChaptarrServer(added.server)).id;
    }
  }
};
