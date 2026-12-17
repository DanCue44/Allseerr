import type { LidarrAlbum } from '@server/api/servarr/lidarr';
import LidarrAPI from '@server/api/servarr/lidarr';
import type {
  RunnableScanner,
  StatusBase,
} from '@server/lib/scanners/baseScanner';
import BaseScanner from '@server/lib/scanners/baseScanner';
import type { LidarrAlbumListing } from '@server/lib/scanners/lidarr/availability';
import {
  syncLidarrAvailability,
  toLidarrAlbumListing,
} from '@server/lib/scanners/lidarr/availability';
import type { LidarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { requestErrorLogFields } from '@server/utils/requestError';
import { uniqWith } from 'lodash';

const BUNDLE_SIZE = 50;

type SyncStatus = StatusBase & {
  currentServer: LidarrSettings;
  servers: LidarrSettings[];
};

export type LidarrAlbumState = 'available' | 'processing' | 'skip';

/**
 * An album is available once Lidarr has a file for every track of its
 * selected release. Monitored albums still missing tracks are processing,
 * and unmonitored albums without every track are left alone.
 */
export const getLidarrAlbumState = (album: LidarrAlbum): LidarrAlbumState => {
  const { trackFileCount = 0, trackCount = 0 } = album.statistics ?? {};

  if (trackCount > 0 && trackFileCount >= trackCount) {
    return 'available';
  }

  return album.monitored ? 'processing' : 'skip';
};

class LidarrScanner
  extends BaseScanner<LidarrAlbum>
  implements RunnableScanner<SyncStatus>
{
  private servers: LidarrSettings[];
  private currentServer: LidarrSettings;
  private lidarrApi: LidarrAPI;
  // Albums listed by the server being scanned, and how many are handled
  private listed = 0;
  private handled = 0;

  constructor() {
    super('Lidarr Scan', {
      bundleSize: BUNDLE_SIZE,
      jobId: 'lidarr-scan',
      service: 'lidarr',
    });
  }

  public status(): SyncStatus {
    return {
      running: this.running,
      progress: this.handled,
      total: this.listed,
      currentServer: this.currentServer,
      servers: this.servers,
    };
  }

  public async run(): Promise<void> {
    const settings = getSettings();
    const sessionId = this.startRun();

    try {
      this.servers = uniqWith(settings.lidarr, (lidarrA, lidarrB) => {
        return (
          lidarrA.hostname === lidarrB.hostname &&
          lidarrA.port === lidarrB.port &&
          lidarrA.baseUrl === lidarrB.baseUrl
        );
      });

      for (const server of this.servers) {
        this.currentServer = server;
        if (server.syncEnabled) {
          this.log(
            `Beginning to process Lidarr server: ${server.name}`,
            'info'
          );

          this.lidarrApi = new LidarrAPI({
            apiKey: server.apiKey,
            url: LidarrAPI.buildUrl(server, '/api/v1'),
          });

          const { library, complete } = await this.scanAlbums(sessionId);

          // Resets albums Lidarr no longer has, for albums linked to any
          // entry of this server
          this.checkSession(sessionId);

          if (!complete) {
            this.log(
              'Some artists could not be read, skipping the availability check of this server',
              'warn',
              { server: server.name }
            );
            continue;
          }

          await syncLidarrAvailability(
            this.lidarrApi,
            settings.lidarr
              .filter(
                (other) =>
                  other.hostname === server.hostname &&
                  other.port === server.port &&
                  other.baseUrl === server.baseUrl
              )
              .map((other) => other.id),
            library,
            () => this.running && this.sessionId === sessionId
          );
        } else {
          this.log(`Sync not enabled. Skipping Lidarr server: ${server.name}`);
        }
      }

      this.log('Lidarr scan complete', 'info');
      this.scanSucceeded();
    } catch (e) {
      this.scanFailed(e);
    } finally {
      this.endRun(sessionId);
    }
  }

  /**
   * Reads the server's albums one artist at a time and saves the albums
   * worth saving in bundles as they arrive, so a library of any size is
   * never held in one response or in memory at once. Returns the library
   * listing the availability check needs, and whether every artist could
   * be read.
   */
  private async scanAlbums(
    sessionId: string
  ): Promise<{ library: LidarrAlbumListing[]; complete: boolean }> {
    const library: LidarrAlbumListing[] = [];
    let pending: LidarrAlbum[] = [];
    this.listed = 0;
    this.handled = 0;

    const processBundle = async (bundle: LidarrAlbum[]) => {
      this.items = bundle;
      await this.loop(this.processLidarrAlbum.bind(this), { sessionId });
      this.handled += bundle.length;
      this.items = [];
    };

    const { failedArtists } = await this.lidarrApi.forEachArtistAlbums(
      async (albums) => {
        this.checkSession(sessionId);

        for (const album of albums) {
          library.push(toLidarrAlbumListing(album));
          this.listed++;

          // Albums the scan leaves alone need no bundle of their own
          if (getLidarrAlbumState(album) === 'skip') {
            this.handled++;
          } else {
            pending.push(album);
          }
        }

        while (pending.length >= BUNDLE_SIZE) {
          const bundle = pending.slice(0, BUNDLE_SIZE);
          pending = pending.slice(BUNDLE_SIZE);
          await processBundle(bundle);
        }
      },
      {
        onArtistError: (artist, e) => {
          this.log('Failed to read the albums of a Lidarr artist', 'warn', {
            ...requestErrorLogFields(e),
            artist: artist.artistName,
            artistId: artist.id,
          });
        },
      }
    );

    if (pending.length > 0) {
      await processBundle(pending);
    }

    return { library, complete: failedArtists === 0 };
  }

  private async processLidarrAlbum(lidarrAlbum: LidarrAlbum): Promise<void> {
    try {
      const state = getLidarrAlbumState(lidarrAlbum);

      if (state === 'skip') {
        return;
      }

      if (!lidarrAlbum.foreignAlbumId) {
        this.log(
          'No MusicBrainz ID found for this title. Skipping item.',
          'debug',
          { title: lidarrAlbum.title }
        );
        return;
      }

      await this.processMusic(lidarrAlbum.foreignAlbumId, {
        serviceId: this.currentServer.id,
        externalServiceId: lidarrAlbum.id,
        externalServiceSlug: lidarrAlbum.foreignAlbumId,
        title: lidarrAlbum.title,
        processing: state === 'processing',
      });
    } catch (e) {
      this.log('Failed to process Lidarr media', 'error', {
        ...requestErrorLogFields(e),
        title: lidarrAlbum.title,
      });
    }
  }
}

export const lidarrScanner = new LidarrScanner();
