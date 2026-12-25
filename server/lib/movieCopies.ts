import type {
  RadarrFourKConfig,
  RadarrMovie,
  RadarrQualityProfile,
} from '@server/api/servarr/radarr';
import type { RadarrSettings } from '@server/lib/settings';

/**
 * 4K on the server that has the HD copy too.
 *
 * Some Radarr servers can keep several copies of a movie, each with its own
 * quality profile and file. With "Also use this server for 4K" on, one such
 * server takes the HD requests and the 4K requests, and a movie on it has an
 * HD status and a 4K status, as with two servers.
 *
 * Which of the two a copy counts for is decided here and nowhere else, by
 * what the copy is for, which is its quality profile:
 *
 * 1. The 4K profile picked for the server, or a profile that takes nothing
 *    but 2160p: a 4K copy, whatever its file is. A 4K server of its own
 *    counts every file it has as well.
 * 2. A profile that takes no 2160p: an HD copy, whatever its file is.
 * 3. A profile that takes both, or one that is not known: the profile does
 *    not say, so the file does. 2160p is a 4K copy, everything else an HD
 *    copy, and so is one without a file.
 *
 * So every copy counts for exactly one status, and a missing HD copy never
 * says something about the 4K one, nor the other way round.
 */

type ServerSettings = Pick<
  RadarrSettings,
  'is4k' | 'isDefault' | 'serves4k' | 'active4kProfileId'
>;

const FOUR_K = 2160;

/**
 * Whether a server takes HD and 4K requests. A 4K server never does.
 */
export const servesBoth = (server?: ServerSettings): boolean =>
  !!server && !server.is4k && !!server.serves4k && !!server.active4kProfileId;

/**
 * Whether HD or 4K requests can go to a server
 */
export const takesRequests = (server: ServerSettings, is4k: boolean): boolean =>
  server.is4k === is4k || (is4k && servesBoth(server));

/**
 * The server for requests that name none. A default 4K server keeps the 4K
 * requests. Without one they go to the server that takes both, the default
 * server first.
 */
export const getDefaultRadarr = <T extends ServerSettings>(
  servers: T[],
  is4k: boolean
): T | undefined =>
  servers.find((server) => server.isDefault && server.is4k === is4k) ??
  (is4k
    ? (servers.find((server) => server.isDefault && servesBoth(server)) ??
      servers.find((server) => servesBoth(server)))
    : undefined);

/**
 * The quality profile a server uses for HD or 4K requests
 */
export const getRequestProfileId = (
  server: Pick<RadarrSettings, 'activeProfileId'> & ServerSettings,
  is4k: boolean
): number =>
  is4k && servesBoth(server)
    ? (server.active4kProfileId as number)
    : server.activeProfileId;

export type ProfileKind = 'hd' | '4k' | 'both';

/**
 * What a profile takes. One without a list of qualities can take both.
 */
export const getProfileKind = (profile?: RadarrQualityProfile): ProfileKind => {
  const resolutions = (profile?.items ?? [])
    .filter((item) => item.allowed)
    .flatMap((item) =>
      item.items?.length ? item.items.map((i) => i.quality) : [item.quality]
    )
    .map((quality) => quality?.resolution ?? 0);

  if (resolutions.length === 0) {
    return 'both';
  }
  if (resolutions.every((resolution) => resolution === FOUR_K)) {
    return '4k';
  }

  return resolutions.includes(FOUR_K) ? 'both' : 'hd';
};

/**
 * What can be picked for 4K on a server that can keep several copies of a
 * movie
 */
export interface FourKOptions {
  /** The profile the server itself uses for 4K copies, 0 for none */
  profileId: number;
  /** Where the server puts 4K copies, left out for next to the HD one */
  folder?: string;
  /** For the 4K copies */
  profiles: { id: number; name: string }[];
  /** The profile for HD requests has to be one of these */
  hdProfileIds: number[];
}

export const getFourKOptions = (
  config: RadarrFourKConfig,
  profiles: RadarrQualityProfile[]
): FourKOptions => ({
  profileId: config.qualityProfileId,
  ...(config.folder && { folder: config.folder }),
  profiles: profiles
    .filter((profile) => getProfileKind(profile) !== 'hd')
    .map(({ id, name }) => ({ id, name })),
  hdProfileIds: profiles
    .filter((profile) => getProfileKind(profile) === 'hd')
    .map(({ id }) => id),
});

/**
 * What the profiles of one server are for
 */
export class ProfileKinds {
  private kinds: Map<number, ProfileKind>;

  constructor(server: ServerSettings, profiles: RadarrQualityProfile[]) {
    this.kinds = new Map(
      profiles.map((profile) => [profile.id, getProfileKind(profile)])
    );

    if (servesBoth(server)) {
      this.kinds.set(server.active4kProfileId as number, '4k');
    }
  }

  public get(profileId: number): ProfileKind {
    return this.kinds.get(profileId) ?? 'both';
  }

  /**
   * Whether a request may ask for this profile. An HD request never gets one
   * that takes 4K, and a 4K request gets one that makes a 4K copy.
   */
  public allows(profileId: number, is4k: boolean): boolean {
    return this.get(profileId) === (is4k ? '4k' : 'hd');
  }
}

type MovieFile = NonNullable<RadarrMovie['movieFile']>;

export interface MovieCopy {
  // 0 for the first copy, which is the movie itself
  versionId: number;
  qualityProfileId: number;
  monitored: boolean;
  hasFile: boolean;
  file?: MovieFile;
  is4k: boolean;
}

export const isFile4k = (file?: {
  quality?: { quality?: { resolution?: number } };
  mediaInfo?: { resolution?: string };
}): boolean => {
  const resolution = file?.quality?.quality?.resolution;

  if (resolution) {
    return resolution >= FOUR_K;
  }

  // The width, as wide films are less than 2160 high
  return Number(file?.mediaInfo?.resolution?.split('x')[0] ?? 0) >= 2000;
};

/**
 * The copies of a movie, each counted for HD or for 4K by the rule above
 */
export const getMovieCopies = (
  movie: RadarrMovie,
  kinds: ProfileKinds
): MovieCopy[] => {
  const versions = movie.versions ?? [];
  // A movie whose first copy has no file shows the file of another one
  const ownFile =
    (movie.movieFile?.movieVersionId ?? 0) === 0 ? movie.movieFile : undefined;
  const copies = [
    {
      versionId: 0,
      qualityProfileId: movie.qualityProfileId,
      monitored: movie.monitored,
      hasFile: versions.length > 0 ? !!ownFile : !!movie.hasFile,
      file: ownFile,
    },
    ...versions.map((version) => ({
      versionId: version.id,
      qualityProfileId: version.qualityProfileId,
      monitored: version.monitored,
      hasFile: version.hasFile || !!version.movieFile,
      file: version.movieFile,
    })),
  ];

  return copies.map((copy) => {
    const kind = kinds.get(copy.qualityProfileId);

    return {
      ...copy,
      is4k: kind === 'both' ? isFile4k(copy.file) : kind === '4k',
    };
  });
};

export interface MovieCopyState {
  hasFile: boolean;
  monitored: boolean;
}

/**
 * What a server says about the HD or the 4K copy of a movie, in the way it
 * says it about a movie with one copy. Undefined when there is no such copy,
 * or only an empty place that nobody wants filled next to another copy.
 */
export const getMovieCopyState = (
  copies: MovieCopy[],
  is4k: boolean
): MovieCopyState | undefined => {
  const own = copies.filter((copy) => copy.is4k === is4k);
  const hasFile = own.some((copy) => copy.hasFile);
  const monitored = own.some((copy) => copy.monitored);

  if (own.length === 0 || (copies.length > 1 && !hasFile && !monitored)) {
    return undefined;
  }

  return { hasFile, monitored };
};

/**
 * The copy to act on when there is more than one for HD or 4K, such as two
 * cuts: one with a file first, then one that is monitored
 */
export const getMainMovieCopy = (
  copies: MovieCopy[],
  is4k: boolean
): MovieCopy | undefined => {
  const own = copies.filter((copy) => copy.is4k === is4k);

  return (
    own.find((copy) => copy.hasFile) ??
    own.find((copy) => copy.monitored) ??
    own[0]
  );
};
