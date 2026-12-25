import type { FourKOptions } from '@server/lib/movieCopies';
import type { StackAppKind } from '@server/lib/stack/apps';
import type { StackConnectChoices } from '@server/lib/stack/connect';
import type {
  ArrInspection,
  StackProfile,
  StackRootFolder,
  StackSuggestion,
} from '@server/lib/stack/inspect';

/**
 * What the stack flow preselects when it connects an app, always from what
 * the app already has. The page uses the same rules when something else is
 * picked, so this file must stay free of anything that only runs on the
 * server.
 */

export type BookFormat = 'ebook' | 'audiobook';

const FOUR_K = /(^|[^a-z0-9])(4k|uhd|2160p?)([^a-z0-9]|$)/i;

/** Whether an instance looks like the 4K one, from its name and folders */
export const guessIs4k = (
  instanceName: string | undefined,
  rootFolders: Pick<StackRootFolder, 'path'>[]
): boolean =>
  FOUR_K.test(instanceName ?? '') ||
  (rootFolders.length > 0 &&
    rootFolders.every((folder) => FOUR_K.test(folder.path)));

/**
 * The root folder to preselect: the only one, otherwise the reachable one
 * with the most free space
 */
export const suggestRootFolder = (
  rootFolders: StackRootFolder[]
): string | undefined => {
  const reachable = rootFolders.filter((folder) => folder.accessible);
  const candidates = reachable.length > 0 ? reachable : rootFolders;
  return [...candidates].sort((a, b) => b.freeSpace - a.freeSpace)[0]?.path;
};

const byName = (
  profiles: StackProfile[],
  patterns: RegExp[]
): StackProfile | undefined => {
  for (const pattern of patterns) {
    const match = profiles.find((profile) => pattern.test(profile.name));
    if (match) {
      return match;
    }
  }
  return undefined;
};

/**
 * The quality profile to preselect, always one the app already has. The
 * flow never creates or edits profiles.
 */
export const suggestProfile = (
  kind: StackAppKind,
  profiles: StackProfile[],
  is4k = false
): StackProfile | undefined => {
  if (kind === 'sonarr' || kind === 'radarr') {
    return (
      byName(
        profiles,
        is4k
          ? [/^ultra-hd$/i, /ultra|uhd|4k|2160/i]
          : [/^hd-1080p$/i, /1080/i, /^any$/i]
      ) ?? profiles[0]
    );
  }
  if (kind === 'lidarr') {
    return byName(profiles, [/^any$/i, /^standard$/i]) ?? profiles[0];
  }
  // Book servers: the ebook profile
  return byName(profiles, [/e-?book/i]) ?? profiles[0];
};

// How Chaptarr and Talearr number the format of a root folder or of a
// metadata profile
const BOOK_FORMAT_TYPE: Record<BookFormat, number> = { audiobook: 1, ebook: 2 };
const BOTH_FORMATS = 0;

/** The root folders, quality profiles and metadata profiles of one format */
export const forBookFormat = (
  format: BookFormat,
  rootFolders: StackRootFolder[],
  qualityProfiles: StackProfile[],
  metadataProfiles: StackProfile[]
): {
  rootFolders: StackRootFolder[];
  qualityProfiles: StackProfile[];
  metadataProfiles: StackProfile[];
} => {
  const matches = (type: string | number | undefined): boolean =>
    type === undefined ||
    type === BOTH_FORMATS ||
    type === BOOK_FORMAT_TYPE[format];

  return {
    rootFolders: rootFolders.filter((folder) => matches(folder.folderType)),
    qualityProfiles: qualityProfiles.filter(
      (profile) => !profile.profileType || profile.profileType === format
    ),
    metadataProfiles: metadataProfiles.filter((profile) =>
      matches(profile.profileType)
    ),
  };
};

/**
 * What to preselect for one format of a book server: a folder of that
 * format, and the profiles that folder is itself set to use when it names
 * any. A server that knows no formats (Readarr) has everything under ebooks.
 */
const suggestBookFormat = (
  format: BookFormat,
  rootFolders: StackRootFolder[],
  qualityProfiles: StackProfile[],
  metadataProfiles: StackProfile[]
): {
  rootFolder?: string;
  profile?: StackProfile;
  metadataProfile?: StackProfile;
} => {
  const knowsFormats =
    rootFolders.some((folder) => folder.folderType !== undefined) ||
    qualityProfiles.some((profile) => profile.profileType !== undefined);
  if (!knowsFormats && format === 'audiobook') {
    return {};
  }

  const mine = forBookFormat(
    format,
    rootFolders,
    qualityProfiles,
    metadataProfiles
  );
  const rootFolder = suggestRootFolder(mine.rootFolders);
  const defaults = mine.rootFolders.find(
    (folder) => folder.path === rootFolder
  )?.[format];
  if (!rootFolder) {
    return {};
  }

  return {
    rootFolder,
    profile:
      mine.qualityProfiles.find(
        (profile) => profile.id === defaults?.qualityProfileId
      ) ??
      byName(
        mine.qualityProfiles,
        format === 'ebook' ? [/e-?book/i] : [/spoken|audio/i]
      ) ??
      (knowsFormats || format === 'ebook'
        ? mine.qualityProfiles[0]
        : undefined),
    metadataProfile:
      mine.metadataProfiles.find(
        (profile) => profile.id === defaults?.metadataProfileId
      ) ??
      byName(mine.metadataProfiles, [/^standard$/i]) ??
      mine.metadataProfiles[0],
  };
};

/** Everything the page preselects for an app that was just read */
export const suggestDefaults = (
  kind: StackAppKind,
  instanceName: string | undefined,
  rootFolders: StackRootFolder[],
  qualityProfiles: StackProfile[],
  metadataProfiles: StackProfile[] | undefined,
  fourK?: FourKOptions
): StackSuggestion => {
  if (kind === 'talearr' || kind === 'chaptarr' || kind === 'readarr') {
    const [ebook, audiobook] = (['ebook', 'audiobook'] as const).map((format) =>
      suggestBookFormat(
        format,
        rootFolders,
        qualityProfiles,
        metadataProfiles ?? []
      )
    );

    return {
      is4k: false,
      rootFolder: ebook.rootFolder,
      profileId: ebook.profile?.id,
      profileName: ebook.profile?.name,
      metadataProfileId: ebook.metadataProfile?.id,
      metadataProfileName: ebook.metadataProfile?.name,
      audiobookProfileId: audiobook.profile?.id,
      audiobookProfileName: audiobook.profile?.name,
      audiobookRootFolder: audiobook.rootFolder,
      audiobookMetadataProfileId: audiobook.metadataProfile?.id,
      audiobookMetadataProfileName: audiobook.metadataProfile?.name,
    };
  }

  const is4k =
    (kind === 'sonarr' || kind === 'radarr') &&
    guessIs4k(instanceName, rootFolders);
  const profile = suggestProfile(kind, qualityProfiles, is4k);
  const metadata = metadataProfiles
    ? (byName(metadataProfiles, [/^standard$/i]) ?? metadataProfiles[0])
    : undefined;

  // Only what the server is set up for already: a profile for 4K copies, and
  // one without 4K for the HD ones
  const takes4kToo =
    !is4k &&
    !!fourK &&
    fourK.profiles.some(({ id }) => id === fourK.profileId) &&
    fourK.hdProfileIds.includes(profile?.id ?? 0);

  return {
    is4k,
    ...(takes4kToo && { fourKProfileId: fourK.profileId }),
    rootFolder: suggestRootFolder(rootFolders),
    profileId: profile?.id,
    profileName: profile?.name,
    metadataProfileId: metadata?.id,
    metadataProfileName: metadata?.name,
    audiobookProfileId: undefined,
    audiobookProfileName: undefined,
  };
};

type Choice = Pick<
  StackConnectChoices,
  'is4k' | 'profileId' | 'fourKProfileId'
>;
type Inspected = Pick<
  ArrInspection,
  'kind' | 'qualityProfiles' | 'fourK' | 'suggested'
>;

/** The quality profile that is used unless the admin picks another one */
export const profileInUse = (
  arr: Inspected,
  choice: Choice = {}
): number | undefined => {
  if (choice.profileId !== undefined) {
    return choice.profileId;
  }
  // The suggestion was made for the instance as it was guessed to be
  const is4k = choice.is4k ?? arr.suggested.is4k;
  return is4k === arr.suggested.is4k
    ? arr.suggested.profileId
    : suggestProfile(arr.kind, arr.qualityProfiles, is4k)?.id;
};

/**
 * The profile for 4K when an HD server takes the 4K requests too, undefined
 * when it does not. What was only suggested gives way to an HD profile that
 * takes 4K as well: the two could not be told apart then.
 */
export const fourKProfileInUse = (
  arr: Inspected,
  choice: Choice = {}
): number | undefined => {
  if (!arr.fourK || (choice.is4k ?? arr.suggested.is4k)) {
    return undefined;
  }
  if (choice.fourKProfileId !== undefined) {
    return choice.fourKProfileId ?? undefined;
  }
  return arr.fourK.hdProfileIds.includes(profileInUse(arr, choice) ?? 0)
    ? arr.suggested.fourKProfileId
    : undefined;
};
