import type {
  RadarrMovie,
  RadarrMovieOptions,
  RadarrQueueFields,
} from '@server/api/servarr/radarr';
import RadarrAPI from '@server/api/servarr/radarr';
import type { MovieCopy } from '@server/lib/movieCopies';
import {
  ProfileKinds,
  getMainMovieCopy,
  getMovieCopies,
  getRequestProfileId,
  isFile4k,
} from '@server/lib/movieCopies';
import type { RadarrSettings } from '@server/lib/settings';
import logger from '@server/logger';
import AsyncLock from '@server/utils/asyncLock';

/**
 * What Allseerr does on a server that takes HD and 4K requests. Everything
 * here changes the copy it is asked about and leaves the other one alone.
 * Which copy is which is decided in lib/movieCopies.
 */

const LOG_LABEL = 'Movie Copies';

// Queued movies that are looked up one by one before the whole library is
// read instead
const MOST_SINGLE_LOOKUPS = 20;

// An HD and a 4K request approved together would both find no movie and
// both add it
const requestLock = new AsyncLock();

export const createRadarr = (server: RadarrSettings): RadarrAPI =>
  new RadarrAPI({
    apiKey: server.apiKey,
    url: RadarrAPI.buildUrl(server, '/api/v3'),
  });

export const loadProfileKinds = async (
  radarr: RadarrAPI,
  server: RadarrSettings
): Promise<ProfileKinds> =>
  new ProfileKinds(server, await radarr.getQualityProfiles());

const findMovie = async (
  radarr: RadarrAPI,
  tmdbId: number
): Promise<RadarrMovie | undefined> =>
  (await radarr.getLibraryMoviesByTmdbId(tmdbId)).find(
    (movie) => movie.tmdbId === tmdbId
  );

/**
 * Searches for one copy. A movie with one copy is searched for as always.
 */
const searchCopy = (
  radarr: RadarrAPI,
  movie: RadarrMovie,
  versionId: number,
  copyCount: number
) => radarr.searchMovie(movie.id, copyCount > 1 ? versionId : undefined);

const addNewMovie = async (
  radarr: RadarrAPI,
  server: RadarrSettings,
  options: RadarrMovieOptions,
  is4k: boolean
): Promise<RadarrMovie> => {
  const ownFolder = is4k ? (await radarr.getFourKConfig())?.folder : undefined;

  if (!ownFolder) {
    return radarr.createMovie(options);
  }

  // The server keeps 4K copies in a folder of their own, and only copies
  // next to the first one go there. So the first one stays empty and
  // unmonitored until somebody asks for HD.
  return radarr.createMovie({
    ...options,
    profileId: server.activeProfileId,
    qualityProfileId: server.activeProfileId,
    monitored: false,
    versions: [{ qualityProfileId: options.qualityProfileId, monitored: true }],
  });
};

const addCopy = async (
  radarr: RadarrAPI,
  movie: RadarrMovie,
  copies: MovieCopy[],
  options: RadarrMovieOptions,
  is4k: boolean
): Promise<void> => {
  const versionId = await radarr.addMovieVersion({
    movieId: movie.id,
    // The same cut as the copy that is there
    edition: movie.edition || undefined,
    qualityProfileId: options.qualityProfileId,
    monitored: true,
  });

  if (versionId === undefined) {
    logger.info('Radarr has this copy of the movie already', {
      label: LOG_LABEL,
      movieId: movie.id,
      movieTitle: movie.title,
      is4k,
    });
    return;
  }

  logger.info('Added another copy of a movie in Radarr', {
    label: LOG_LABEL,
    movieId: movie.id,
    movieTitle: movie.title,
    movieVersionId: versionId,
    is4k,
  });

  if (options.searchNow && movie.isAvailable) {
    await searchCopy(radarr, movie, versionId, copies.length + 1);
  }
};

const resumeCopy = async (
  radarr: RadarrAPI,
  movie: RadarrMovie,
  copies: MovieCopy[],
  copy: MovieCopy,
  options: RadarrMovieOptions
): Promise<void> => {
  if (!copy.monitored) {
    if (copy.versionId === 0) {
      await radarr.editMovie(movie.id, {
        monitored: true,
        qualityProfileId: options.qualityProfileId,
      });
    } else {
      await radarr.setMovieVersionsMonitored([copy.versionId], true);
    }
  }

  if (options.searchNow && movie.isAvailable) {
    await searchCopy(radarr, movie, copy.versionId, copies.length);
  }
};

/**
 * Sends a request to a server that takes HD and 4K requests: adds the movie,
 * or a copy next to the ones it has, or goes on with the copy that is there
 * for this kind of request. The other copies keep their profile, their
 * folder and their file.
 */
export const requestMovieCopy = async (
  radarr: RadarrAPI,
  server: RadarrSettings,
  requested: RadarrMovieOptions,
  is4k: boolean
): Promise<RadarrMovie> =>
  requestLock.dispatch(
    `${RadarrAPI.buildUrl(server, '')}-${requested.tmdbId}`,
    async () => {
      const kinds = await loadProfileKinds(radarr, server);
      const options = { ...requested };

      if (!kinds.allows(options.qualityProfileId, is4k)) {
        const profileId = getRequestProfileId(server, is4k);

        if (options.qualityProfileId !== profileId) {
          logger.warn(
            `The quality profile of the request is not one for ${
              is4k ? '4K' : 'HD'
            }, using the one of the server`,
            {
              label: LOG_LABEL,
              tmdbId: options.tmdbId,
              requestedProfileId: options.qualityProfileId,
              profileId,
            }
          );
        }
        options.qualityProfileId = profileId;
        options.profileId = profileId;
      }

      // Never a 4K copy for somebody who asked for HD. The settings do not
      // take such a profile, but it can change on the server later.
      if (!kinds.allows(options.qualityProfileId, is4k)) {
        throw new Error(
          `The quality profile of ${server.name} for HD requests takes 4K too`
        );
      }

      const movie = await findMovie(radarr, options.tmdbId);

      if (!movie) {
        return addNewMovie(radarr, server, options, is4k);
      }

      const copies = getMovieCopies(movie, kinds);
      const copy = getMainMovieCopy(copies, is4k);

      if (copy?.hasFile) {
        logger.info('Radarr has a file for this copy of the movie already', {
          label: LOG_LABEL,
          movieId: movie.id,
          movieTitle: movie.title,
          is4k,
        });
        return movie;
      }

      // The movie has this one copy only, as on a server of its own
      if (copy && copies.length === 1) {
        return radarr.addMovie(options);
      }

      if (copy) {
        await resumeCopy(radarr, movie, copies, copy, options);
      } else {
        await addCopy(radarr, movie, copies, options, is4k);
      }

      // Tags belong to the movie, so the other copy has them too
      const newTags = options.tags.filter((tag) => !movie.tags.includes(tag));
      if (newTags.length > 0) {
        await radarr.editMovie(movie.id, { tags: newTags }).catch((e) =>
          logger.warn('Could not add the tags of the request to the movie', {
            label: LOG_LABEL,
            movieId: movie.id,
            errorMessage: e.message,
          })
        );
      }

      return movie;
    }
  );

/**
 * Whether a server keeps more than one copy of a movie, also when it does
 * not take 4K requests (any more)
 */
export const hasSeveralCopies = async (
  server: RadarrSettings,
  tmdbId: number
): Promise<boolean> =>
  !!(await findMovie(createRadarr(server), tmdbId))?.versions?.length;

/**
 * Removes the HD or the 4K copy of a movie with its file. The movie goes too
 * when nothing else of it is left: no other copy that has a file or is
 * monitored.
 */
export const removeMovieCopy = async (
  radarr: RadarrAPI,
  server: RadarrSettings,
  tmdbId: number,
  is4k: boolean
): Promise<void> => {
  const movie = await findMovie(radarr, tmdbId);

  if (!movie) {
    logger.info('Movie not in Radarr, nothing to remove', {
      label: LOG_LABEL,
      tmdbId,
      is4k,
    });
    return;
  }

  const copies = getMovieCopies(movie, await loadProfileKinds(radarr, server));
  const own = copies.filter((copy) => copy.is4k === is4k);
  const others = copies.filter(
    (copy) => copy.is4k !== is4k && (copy.hasFile || copy.monitored)
  );

  if (own.length === 0) {
    logger.info('Radarr has no such copy of the movie, nothing to remove', {
      label: LOG_LABEL,
      tmdbId,
      is4k,
    });
    return;
  }

  if (others.length === 0) {
    await radarr.removeMovie(tmdbId);
    return;
  }

  for (const copy of own) {
    if (copy.versionId > 0) {
      await radarr.removeMovieVersion(copy.versionId);
      continue;
    }

    // The first copy is the movie itself, so it stays without a file.
    // Unmonitored first, or Radarr could download it again.
    await radarr.setMoviesMonitored([movie.id], false);
    if (copy.file) {
      await radarr.deleteMovieFile(copy.file.id);
    }
  }

  logger.info('Removed a copy of a movie from Radarr', {
    label: LOG_LABEL,
    movieId: movie.id,
    movieTitle: movie.title,
    is4k,
  });
};

/**
 * Stops the search for the HD or the 4K copy of a movie. Returns whether
 * there was one.
 */
export const stopMovieCopy = async (
  radarr: RadarrAPI,
  server: RadarrSettings,
  movieId: number,
  is4k: boolean
): Promise<boolean> => {
  const own = await getCopiesOf(radarr, server, movieId, is4k);

  if (own.some((copy) => copy.versionId === 0)) {
    await radarr.setMoviesMonitored([movieId], false);
  }
  await radarr.setMovieVersionsMonitored(
    own.map((copy) => copy.versionId).filter((id) => id > 0),
    false
  );

  return own.length > 0;
};

/**
 * The HD or the 4K copies of a movie
 */
export const getCopiesOf = async (
  radarr: RadarrAPI,
  server: RadarrSettings,
  movieId: number,
  is4k: boolean
): Promise<MovieCopy[]> => {
  const [movie, kinds] = await Promise.all([
    radarr.getMovie({ id: movieId }),
    loadProfileKinds(radarr, server),
  ]);

  return getMovieCopies(movie, kinds).filter((copy) => copy.is4k === is4k);
};

/**
 * Says for each download whether it is for the HD or the 4K copy: the copy
 * it was grabbed for, or else the resolution of the release, which is what
 * decides at the import.
 */
export const markDownloads = async <T extends Partial<RadarrQueueFields>>(
  radarr: RadarrAPI,
  server: RadarrSettings,
  downloads: T[]
): Promise<(T & { is4k: boolean })[]> => {
  const movieIds = [
    ...new Set(downloads.flatMap(({ movieId }) => (movieId ? [movieId] : []))),
  ];

  if (movieIds.length === 0) {
    return downloads.map((download) => ({
      ...download,
      is4k: isFile4k(download),
    }));
  }

  const [kinds, movies] = await Promise.all([
    loadProfileKinds(radarr, server),
    movieIds.length > MOST_SINGLE_LOOKUPS
      ? radarr.getMovies()
      : Promise.all(
          movieIds.map((id) => radarr.getMovie({ id }).catch(() => undefined))
        ),
  ]);
  const copiesOf = new Map(
    movies.flatMap((movie) =>
      movie ? [[movie.id, getMovieCopies(movie, kinds)] as const] : []
    )
  );

  return downloads.map((download) => {
    const copies = copiesOf.get(download.movieId ?? 0) ?? [];
    const copy =
      copies.length === 1
        ? copies[0]
        : copies.find(({ versionId }) => versionId === download.movieVersionId);

    return {
      ...download,
      is4k:
        copy && kinds.get(copy.qualityProfileId) !== 'both'
          ? copy.is4k
          : isFile4k(download),
    };
  });
};
