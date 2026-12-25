import type { RadarrMovie } from '@server/api/servarr/radarr';
import RadarrAPI from '@server/api/servarr/radarr';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import type { MovieCopyState, ProfileKinds } from '@server/lib/movieCopies';
import {
  getMovieCopies,
  getMovieCopyState,
  servesBoth,
  takesRequests,
} from '@server/lib/movieCopies';
import { loadProfileKinds } from '@server/lib/movieCopyActions';
import type {
  RunnableScanner,
  StatusBase,
} from '@server/lib/scanners/baseScanner';
import BaseScanner from '@server/lib/scanners/baseScanner';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { requestErrorLogFields } from '@server/utils/requestError';
import { uniqWith } from 'lodash';

type SyncStatus = StatusBase & {
  currentServer: RadarrSettings;
  servers: RadarrSettings[];
};

class RadarrScanner
  extends BaseScanner<RadarrMovie>
  implements RunnableScanner<SyncStatus>
{
  protected declineRequestsOnStatusReset = true;
  private servers: RadarrSettings[];
  private currentServer: RadarrSettings;
  private radarrApi: RadarrAPI;
  // Only for a server that takes HD and 4K requests
  private profileKinds?: ProfileKinds;
  private scannedTmdbIds: Set<number> = new Set();
  private scanned4kTmdbIds: Set<number> = new Set();
  // Distinct from the scanned sets, which also include unmonitored titles.
  private processingTmdbIds: Set<number> = new Set();
  private processing4kTmdbIds: Set<number> = new Set();
  private didScanStandard = false;
  private didScan4k = false;
  private serverReturnedEmpty = false;
  private server4kReturnedEmpty = false;

  constructor() {
    super('Radarr Scan', {
      bundleSize: 50,
      jobId: 'radarr-scan',
      service: 'radarr',
    });
  }

  public status(): SyncStatus {
    return {
      running: this.running,
      progress: this.progress,
      total: this.items.length,
      currentServer: this.currentServer,
      servers: this.servers,
    };
  }

  public async run(): Promise<void> {
    const settings = getSettings();
    const sessionId = this.startRun();
    this.scannedTmdbIds.clear();
    this.scanned4kTmdbIds.clear();
    this.processingTmdbIds.clear();
    this.processing4kTmdbIds.clear();
    this.didScanStandard = false;
    this.didScan4k = false;
    this.serverReturnedEmpty = false;
    this.server4kReturnedEmpty = false;

    try {
      this.servers = uniqWith(settings.radarr, (radarrA, radarrB) => {
        return (
          radarrA.hostname === radarrB.hostname &&
          radarrA.port === radarrB.port &&
          radarrA.baseUrl === radarrB.baseUrl
        );
      });

      for (const server of this.servers) {
        this.currentServer = server;
        if (server.syncEnabled) {
          this.log(
            `Beginning to process Radarr server: ${server.name}`,
            'info'
          );

          this.radarrApi = new RadarrAPI({
            apiKey: server.apiKey,
            url: RadarrAPI.buildUrl(server, '/api/v3'),
          });

          this.profileKinds = servesBoth(server)
            ? await loadProfileKinds(this.radarrApi, server)
            : undefined;
          this.items = await this.radarrApi.getMovies();

          const scans4k = this.enable4kMovie && takesRequests(server, true);
          const scansStandard = !this.enable4kMovie || !server.is4k;
          if (scans4k) {
            this.didScan4k = true;
          }
          if (scansStandard) {
            this.didScanStandard = true;
          }

          if (this.items.length === 0) {
            if (scans4k) {
              this.server4kReturnedEmpty = true;
            }
            if (scansStandard) {
              this.serverReturnedEmpty = true;
            }
            this.log(
              `Radarr server ${server.name} returned no movies. Orphan cleanup for this profile type will be skipped.`,
              'warn'
            );
          }

          await this.loop(this.processRadarrMovie.bind(this), { sessionId });
        } else {
          this.log(`Sync not enabled. Skipping Radarr server: ${server.name}`);
        }
      }

      // Only run cleanup if all servers of this profile type have sync enabled.
      // If any server is skipped, we can't distinguish truly orphaned media from
      // media that exists on an unscanned server (e.g. separate instances for
      // anime, regional content, or different languages).
      const allStandardScanned = this.servers
        .filter((s) => !this.enable4kMovie || !s.is4k)
        .every((s) => s.syncEnabled);
      const all4kScanned = this.servers
        .filter((s) => this.enable4kMovie && takesRequests(s, true))
        .every((s) => s.syncEnabled);

      if (!allStandardScanned) {
        this.didScanStandard = false;
      }
      if (!all4kScanned) {
        this.didScan4k = false;
      }

      if (this.serverReturnedEmpty) {
        this.didScanStandard = false;
      }
      if (this.server4kReturnedEmpty) {
        this.didScan4k = false;
      }

      await this.resolveStatusResets((media, is4k) => {
        const scanComplete = is4k ? this.didScan4k : this.didScanStandard;
        const processingIds = is4k
          ? this.processing4kTmdbIds
          : this.processingTmdbIds;

        return scanComplete && !processingIds.has(media.tmdbId);
      });

      await this.cleanupOrphanedMovies();
      this.log('Radarr scan complete', 'info');
      this.scanSucceeded();
    } catch (e) {
      this.scanFailed(e);
    } finally {
      this.endRun(sessionId);
    }
  }

  private async processRadarrMovie(radarrMovie: RadarrMovie): Promise<void> {
    if (!this.profileKinds) {
      await this.processRadarrCopy(
        radarrMovie,
        this.enable4kMovie && this.currentServer.is4k,
        radarrMovie
      );
      return;
    }

    // One server for HD and 4K: a copy that is not there is not reported, as
    // the server it would be on does not report it either
    const copies = getMovieCopies(radarrMovie, this.profileKinds);

    for (const is4k of [false, true]) {
      const state = getMovieCopyState(copies, is4k);

      if (state) {
        await this.processRadarrCopy(radarrMovie, is4k, state);
      }
    }
  }

  private async processRadarrCopy(
    radarrMovie: RadarrMovie,
    server4k: boolean,
    { hasFile, monitored }: MovieCopyState
  ): Promise<void> {
    if (server4k) {
      this.scanned4kTmdbIds.add(radarrMovie.tmdbId);
    } else {
      this.scannedTmdbIds.add(radarrMovie.tmdbId);
    }

    const processing = !hasFile && monitored;
    if (processing) {
      if (server4k) {
        this.processing4kTmdbIds.add(radarrMovie.tmdbId);
      } else {
        this.processingTmdbIds.add(radarrMovie.tmdbId);
      }
    }

    try {
      await this.processMovie(radarrMovie.tmdbId, {
        is4k: server4k,
        serviceId: this.currentServer.id,
        externalServiceId: radarrMovie.id,
        externalServiceSlug: radarrMovie.titleSlug,
        title: radarrMovie.title,
        processing,
        hasFile,
      });
    } catch (e) {
      this.log('Failed to process Radarr media', 'error', {
        ...requestErrorLogFields(e),
        title: radarrMovie.title,
      });
    }
  }

  private async existsInAnyServer(
    media: Media,
    is4k: boolean
  ): Promise<boolean> {
    const { tmdbId } = media;
    const servers = this.servers.filter(
      (server) =>
        server.syncEnabled &&
        ((this.enable4kMovie && server.is4k) === is4k ||
          (is4k && servesBoth(server)))
    );

    for (const server of servers) {
      try {
        const api = new RadarrAPI({
          apiKey: server.apiKey,
          url: RadarrAPI.buildUrl(server, '/api/v3'),
        });
        const movie = (await api.getLibraryMoviesByTmdbId(tmdbId)).find(
          (movie) => movie.tmdbId === tmdbId
        );

        if (!movie) {
          continue;
        }
        if (!servesBoth(server)) {
          return true;
        }

        const copies = getMovieCopies(
          movie,
          await loadProfileKinds(api, server)
        );

        if (
          getMovieCopyState(copies, is4k) ||
          (!is4k && this.isOnlyCopyForHdRequest(media, copies.length))
        ) {
          return true;
        }
      } catch (e) {
        this.log(
          `Could not confirm movie ${tmdbId} against Radarr server ${server.name}. Skipping cleanup for it.`,
          'warn',
          requestErrorLogFields(e)
        );
        return true;
      }
    }

    return false;
  }

  /**
   * A request from before the server took 4K requests too can have a 4K
   * profile. The one copy that is there came from it, so it is not declined.
   */
  private isOnlyCopyForHdRequest(media: Media, copyCount: number): boolean {
    const isOpen = ({ status }: { status: MediaRequestStatus }) =>
      status === MediaRequestStatus.APPROVED;

    return (
      copyCount === 1 &&
      media.requests.some((request) => !request.is4k && isOpen(request)) &&
      !media.requests.some(
        (request) =>
          request.is4k && request.status !== MediaRequestStatus.DECLINED
      )
    );
  }

  private async cleanupOrphanedMovies(): Promise<void> {
    const mediaRepository = getRepository(Media);

    if (this.didScanStandard) {
      const processingMovies = await mediaRepository.find({
        where: { mediaType: MediaType.MOVIE, status: MediaStatus.PROCESSING },
        relations: { requests: true },
      });

      for (const media of processingMovies) {
        if (!this.scannedTmdbIds.has(media.tmdbId)) {
          if (await this.existsInAnyServer(media, false)) {
            continue;
          }

          media.status = MediaStatus.UNKNOWN;
          await mediaRepository.save(media);
          await this.declineOrphanedRequests(media, false);
          this.log(
            `Movie ${media.tmdbId} not found in any Radarr server. Status reset to UNKNOWN.`,
            'info'
          );
        }
      }
    } else {
      this.log(
        'Skipping orphaned movie cleanup: no standard Radarr servers were scanned.',
        'info'
      );
    }

    if (this.didScan4k) {
      const processing4kMovies = await mediaRepository.find({
        where: {
          mediaType: MediaType.MOVIE,
          status4k: MediaStatus.PROCESSING,
        },
        relations: { requests: true },
      });

      for (const media of processing4kMovies) {
        if (!this.scanned4kTmdbIds.has(media.tmdbId)) {
          if (await this.existsInAnyServer(media, true)) {
            continue;
          }

          media.status4k = MediaStatus.UNKNOWN;
          await mediaRepository.save(media);
          await this.declineOrphanedRequests(media, true);
          this.log(
            `Movie ${media.tmdbId} not found in any 4K Radarr server. 4K status reset to UNKNOWN.`,
            'info'
          );
        }
      }
    } else if (this.enable4kMovie) {
      this.log(
        'Skipping orphaned 4K movie cleanup: no 4K Radarr servers were scanned.',
        'info'
      );
    }
  }
}

export const radarrScanner = new RadarrScanner();
