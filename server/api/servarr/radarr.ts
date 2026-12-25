import logger from '@server/logger';
import type { AxiosResponse } from 'axios';
import type {
  QualityProfile,
  ServarrHistoryRecord,
  ServarrRelease,
} from './base';
import ServarrBase, { getArrErrorMessage, libraryTimeout } from './base';

export interface RadarrMovieOptions {
  title: string;
  qualityProfileId: number;
  minimumAvailability: string;
  tags: number[];
  profileId: number;
  year: number;
  rootFolderPath: string;
  tmdbId: number;
  monitored?: boolean;
  searchNow?: boolean;
  // Further copies to add with the movie, on a server that can keep several
  versions?: { qualityProfileId: number; monitored: boolean }[];
}

/**
 * Another copy of a movie next to its first one, on a server that can keep
 * several copies of a movie. The movie itself is the first copy.
 */
export interface RadarrMovieVersion {
  id: number;
  movieId: number;
  edition?: string | null;
  qualityProfileId: number;
  monitored: boolean;
  hasFile: boolean;
  movieFileId?: number;
  movieFile?: RadarrMovie['movieFile'];
}

interface QualityProfileQuality {
  name?: string;
  resolution?: number;
}

export interface RadarrQualityProfile extends QualityProfile {
  items?: {
    allowed?: boolean;
    quality?: QualityProfileQuality;
    // A group of qualities, allowed or not as one
    items?: { quality?: QualityProfileQuality }[];
  }[];
}

/**
 * What a server that can keep several copies of a movie does for 4K ones
 */
export interface RadarrFourKConfig {
  // 0 when the server has no profile for 4K copies
  qualityProfileId: number;
  // Where 4K copies get a folder of their own, empty for next to the other
  folder?: string;
}

export interface RadarrQueueFields {
  movieId: number;
  // The copy a download was grabbed for, 0 for the first one. Left out when
  // the movie has one copy, or when nobody grabbed it there.
  movieVersionId?: number | null;
  quality?: { quality?: { name?: string; resolution?: number } };
}

export interface RadarrMovie {
  id: number;
  title: string;
  isAvailable: boolean;
  monitored: boolean;
  tmdbId: number;
  imdbId: string;
  titleSlug: string;
  folderName: string;
  path: string;
  profileId: number;
  qualityProfileId: number;
  added: string;
  hasFile: boolean;
  tags: number[];
  // The cut the first copy is limited to, empty for any
  edition?: string | null;
  // The copies next to the first one. Left out when there are none.
  versions?: RadarrMovieVersion[];
  movieFile?: {
    id: number;
    movieId: number;
    // The copy the file is of, 0 for the first one. When only another copy
    // has a file, the movie shows that one.
    movieVersionId?: number;
    relativePath?: string;
    path?: string;
    size: number;
    dateAdded: string;
    sceneName?: string;
    releaseGroup?: string;
    edition?: string;
    indexerFlags?: number;
    quality?: {
      quality: {
        id: number;
        name: string;
        resolution: number;
      };
    };
    languages?: {
      id: number;
      name: string;
    }[];
    mediaInfo: {
      id: number;
      audioBitrate: number;
      audioChannels: number;
      audioCodec?: string;
      audioLanguages?: string;
      audioStreamCount: number;
      videoBitDepth: number;
      videoBitrate: number;
      videoCodec?: string;
      videoFps: number;
      videoDynamicRange?: string;
      videoDynamicRangeType?: string;
      resolution?: string;
      runTime?: string;
      scanType?: string;
      subtitles?: string;
    };
    originalFilePath?: string;
    qualityCutoffNotMet: boolean;
  };
}

export interface RadarrCalendarMovie extends RadarrMovie {
  year: number;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
  images: {
    coverType: string;
    url?: string;
    remoteUrl?: string;
  }[];
}

class RadarrAPI extends ServarrBase<RadarrQueueFields> {
  constructor({ url, apiKey }: { url: string; apiKey: string }) {
    super({ url, apiKey, cacheName: 'radarr', apiName: 'Radarr' });
  }

  public getMovies = async (): Promise<RadarrMovie[]> => {
    try {
      const response = await this.axios.get<RadarrMovie[]>('/movie', {
        timeout: libraryTimeout(),
      });

      return response.data;
    } catch (e) {
      throw new Error(`[Radarr] Failed to retrieve movies: ${e.message}`, {
        cause: e,
      });
    }
  };

  public getCalendar = async ({
    start,
    end,
  }: {
    start: string;
    end: string;
  }): Promise<RadarrCalendarMovie[]> => {
    try {
      const data = await this.get<RadarrCalendarMovie[]>(
        '/calendar',
        {
          params: { start, end, unmonitored: false },
        },
        300
      );

      return data;
    } catch (e) {
      throw new Error(`[Radarr] Failed to retrieve calendar: ${e.message}`, {
        cause: e,
      });
    }
  };

  public getLibraryMoviesByTmdbId = async (
    tmdbId: number
  ): Promise<RadarrMovie[]> => {
    try {
      const response = await this.axios.get<RadarrMovie[]>('/movie', {
        params: { tmdbId },
      });

      return response.data;
    } catch (e) {
      throw new Error(
        `[Radarr] Failed to retrieve movies by TMDB ID: ${e.message}`,
        { cause: e }
      );
    }
  };

  public getMovie = async ({ id }: { id: number }): Promise<RadarrMovie> => {
    try {
      const response = await this.axios.get<RadarrMovie>(`/movie/${id}`);

      return response.data;
    } catch (e) {
      throw new Error(`[Radarr] Failed to retrieve movie: ${e.message}`, {
        cause: e,
      });
    }
  };

  public async getMovieByTmdbId(id: number): Promise<RadarrMovie> {
    let response: AxiosResponse<RadarrMovie[]>;
    try {
      response = await this.axios.get<RadarrMovie[]>('/movie/lookup', {
        params: {
          term: `tmdb:${id}`,
        },
      });
    } catch (e) {
      logger.error('Error retrieving movie by TMDB ID', {
        label: 'Radarr API',
        errorMessage: e.message,
        tmdbId: id,
      });
      throw e;
    }

    if (!response.data[0]) {
      throw new Error('Movie not found');
    }

    return response.data[0];
  }

  public addMovie = async (
    options: RadarrMovieOptions
  ): Promise<RadarrMovie> => {
    try {
      const movie = await this.getMovieByTmdbId(options.tmdbId);

      if (movie.hasFile) {
        logger.info(
          'Title already exists and is available. Skipping add and returning success',
          {
            label: 'Radarr',
            movie,
          }
        );
        return movie;
      }

      // movie exists in Radarr but is neither downloaded nor monitored
      if (movie.id && !movie.monitored) {
        const response = await this.axios.put<RadarrMovie>(`/movie`, {
          ...movie,
          title: options.title,
          qualityProfileId: options.qualityProfileId,
          profileId: options.profileId,
          titleSlug: options.tmdbId.toString(),
          minimumAvailability: options.minimumAvailability,
          tmdbId: options.tmdbId,
          year: options.year,
          tags: Array.from(new Set([...movie.tags, ...options.tags])),
          rootFolderPath: options.rootFolderPath,
          monitored: options.monitored,
          addOptions: {
            searchForMovie: options.searchNow,
          },
        });

        if (response.data.monitored) {
          logger.info(
            'Found existing title in Radarr and set it to monitored.',
            {
              label: 'Radarr',
              movieId: response.data.id,
              movieTitle: response.data.title,
            }
          );
          logger.debug('Radarr update details', {
            label: 'Radarr',
            movie: response.data,
          });

          if (options.searchNow && response.data.isAvailable) {
            logger.info('Movie is available, triggering Radarr search.', {
              label: 'Radarr',
              movieId: response.data.id,
              movieTitle: response.data.title,
            });
            this.searchMovie(response.data.id);
          }

          return response.data;
        } else {
          logger.error('Failed to update existing movie in Radarr.', {
            label: 'Radarr',
            options,
          });
          throw new Error('Failed to update existing movie in Radarr');
        }
      }

      if (movie.id) {
        // Movie exists and is already monitored
        logger.info('Movie is already monitored in Radarr.', {
          label: 'Radarr',
          movieId: movie.id,
          movieTitle: movie.title,
          hasFile: movie.hasFile,
        });

        // If searchNow is requested, movie doesn't have a file, and Radarr considers the movie 'available' then trigger search
        if (options.searchNow && !movie.hasFile && movie.isAvailable) {
          logger.info(
            'Triggering search for existing, available, monitored movie without file',
            {
              label: 'Radarr',
              movieId: movie.id,
              movieTitle: movie.title,
            }
          );
          this.searchMovie(movie.id);
        }

        return movie;
      }

      return await this.createMovie(options);
    } catch (e) {
      logger.error(
        'Failed to add movie to Radarr. This might happen if the movie already exists, in which case you can safely ignore this error.',
        {
          label: 'Radarr',
          errorMessage: e.message,
          options,
          response: e?.response?.data,
        }
      );
      throw new Error('Failed to add movie to Radarr', { cause: e });
    }
  };

  /**
   * Adds a movie that is not in the library yet
   */
  public async createMovie(options: RadarrMovieOptions): Promise<RadarrMovie> {
    const response = await this.axios.post<RadarrMovie>(`/movie`, {
      title: options.title,
      qualityProfileId: options.qualityProfileId,
      profileId: options.profileId,
      titleSlug: options.tmdbId.toString(),
      minimumAvailability: options.minimumAvailability,
      tmdbId: options.tmdbId,
      year: options.year,
      rootFolderPath: options.rootFolderPath,
      monitored: options.monitored,
      tags: options.tags,
      addOptions: {
        searchForMovie: options.searchNow,
      },
      ...(options.versions && { versions: options.versions }),
    });

    if (response.data.id) {
      logger.info('Radarr accepted request', { label: 'Radarr' });
      logger.debug('Radarr add details', {
        label: 'Radarr',
        movie: response.data,
      });
    } else {
      logger.error('Failed to add movie to Radarr', {
        label: 'Radarr',
        options,
      });
      throw new Error('Failed to add movie to Radarr');
    }
    return response.data;
  }

  /**
   * The quality profiles with the qualities they take, as they are now
   */
  public async getQualityProfiles(): Promise<RadarrQualityProfile[]> {
    try {
      const response =
        await this.axios.get<RadarrQualityProfile[]>('/qualityprofile');

      return response.data;
    } catch (e) {
      throw new Error(
        `[Radarr] Failed to retrieve quality profiles: ${e.message}`,
        { cause: e }
      );
    }
  }

  /**
   * How the server keeps a 4K copy next to another one, undefined for a
   * server with one copy per movie, which does not know the address
   */
  public async getFourKConfig(): Promise<RadarrFourKConfig | undefined> {
    try {
      const response = await this.axios.get<RadarrFourKConfig>('/config/fourk');

      return typeof response.data?.qualityProfileId === 'number'
        ? response.data
        : undefined;
    } catch (e) {
      if (e?.response?.status === 404) {
        return undefined;
      }
      throw new Error(
        `[Radarr] Failed to retrieve the 4K settings: ${getArrErrorMessage(e)}`,
        { cause: e }
      );
    }
  }

  /**
   * Adds a copy next to the ones a movie has and returns its id. A server
   * that has the same copy already answers with a conflict, then there is
   * nothing to add and the answer is undefined.
   */
  public async addMovieVersion(version: {
    movieId: number;
    qualityProfileId: number;
    edition?: string | null;
    monitored: boolean;
  }): Promise<number | undefined> {
    try {
      const response = await this.axios.post<RadarrMovieVersion>(
        '/movieversion',
        version
      );

      return response.data.id;
    } catch (e) {
      if (e?.response?.status === 409) {
        return undefined;
      }
      if (e?.response?.status === 404) {
        throw new Error('[Radarr] This server keeps one copy of a movie', {
          cause: e,
        });
      }
      throw new Error(
        `[Radarr] Failed to add another copy of the movie: ${getArrErrorMessage(e)}`,
        { cause: e }
      );
    }
  }

  /**
   * Turns monitoring of copies next to the first one on or off
   */
  public async setMovieVersionsMonitored(
    movieVersionIds: number[],
    monitored: boolean
  ): Promise<void> {
    if (movieVersionIds.length === 0) {
      return;
    }

    await this.axios.put('/movieversion/monitor', {
      movieVersionIds,
      monitored,
    });
  }

  /**
   * Removes one copy next to the first one, with its file
   */
  public async removeMovieVersion(movieVersionId: number): Promise<void> {
    try {
      await this.axios.delete(`/movieversion/${movieVersionId}`, {
        params: { deleteFiles: true },
      });
    } catch (e) {
      if (e?.response?.status !== 404) {
        throw e;
      }
    }
  }

  /**
   * Changes settings of the movie, which are those of its first copy, and
   * adds tags. The other copies keep theirs.
   */
  public async editMovie(
    movieId: number,
    changes: { monitored?: boolean; qualityProfileId?: number; tags?: number[] }
  ): Promise<void> {
    await this.axios.put('/movie/editor', {
      movieIds: [movieId],
      ...changes,
      ...(changes.tags && { applyTags: 'add' }),
    });
  }

  /**
   * Turns monitoring of movies on or off, so Radarr stops (or starts)
   * searching for them
   */
  public async setMoviesMonitored(
    movieIds: number[],
    monitored: boolean
  ): Promise<void> {
    if (movieIds.length === 0) {
      return;
    }

    await this.axios.put('/movie/editor', { movieIds, monitored });
  }

  // movieVersionId: only this copy of the movie, 0 for the first one
  public async searchMovie(
    movieId: number,
    movieVersionId?: number
  ): Promise<void> {
    logger.info('Executing movie search command', {
      label: 'Radarr API',
      movieId,
      ...(movieVersionId !== undefined && { movieVersionId }),
    });

    try {
      await this.runCommand('MoviesSearch', {
        movieIds: [movieId],
        ...(movieVersionId !== undefined && { movieVersionId }),
      });
    } catch (e) {
      logger.error(
        'Something went wrong while executing Radarr movie search.',
        {
          label: 'Radarr API',
          errorMessage: e.message,
          movieId,
        }
      );
    }
  }

  public removeMovie = async (tmdbId: number): Promise<void> => {
    const { id, title } = await this.getMovieByTmdbId(tmdbId);

    if (!id) {
      logger.info(`[Radarr] Movie not in library, nothing to remove`, {
        tmdbId,
      });
      return;
    }

    try {
      await this.axios.delete(`/movie/${id}`, {
        params: {
          deleteFiles: true,
          addImportExclusion: false,
        },
      });
      logger.info(`[Radarr] Removed movie ${title}`);
    } catch (e) {
      if (e?.response?.status === 404) {
        logger.info(`[Radarr] Movie already removed from Radarr`, {
          tmdbId,
        });
        return;
      }
      throw e;
    }
  };

  public async getReleases(
    movieId: number,
    movieVersionId?: number
  ): Promise<ServarrRelease[]> {
    return this.fetchReleases<ServarrRelease[]>({
      movieId,
      ...(movieVersionId !== undefined && { movieVersionId }),
    });
  }

  public async getMovieHistory(
    movieId: number
  ): Promise<ServarrHistoryRecord[]> {
    return this.fetchHistory('/history/movie', { movieId });
  }

  public async deleteMovieFile(movieFileId: number): Promise<void> {
    try {
      await this.axios.delete(`/moviefile/${movieFileId}`);
    } catch (e) {
      throw new Error(
        `[Radarr] Failed to delete the movie file: ${getArrErrorMessage(e)}`,
        { cause: e }
      );
    }
  }

  public clearCache = ({
    tmdbId,
    externalId,
  }: {
    tmdbId?: number | null;
    externalId?: number | null;
  }) => {
    if (tmdbId) {
      this.removeCache('/movie/lookup', {
        term: `tmdb:${tmdbId}`,
      });
    }
    if (externalId) {
      this.removeCache(`/movie/${externalId}`);
    }
  };
}

export default RadarrAPI;
