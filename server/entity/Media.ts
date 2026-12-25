import LazyLibrarianAPI, {
  isLazyLibrarianConfigured,
} from '@server/api/lazylibrarian';
import ChaptarrAPI from '@server/api/servarr/chaptarr';
import LidarrAPI from '@server/api/servarr/lidarr';
import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import { usesChaptarr } from '@server/constants/bookService';
import type { ComicKind } from '@server/constants/media';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import { Blocklist } from '@server/entity/Blocklist';
import type { User } from '@server/entity/User';
import { Watchlist } from '@server/entity/Watchlist';
import type { DownloadingItem } from '@server/lib/downloadtracker';
import downloadTracker from '@server/lib/downloadtracker';
import { Permission } from '@server/lib/permissions';
import { mediaJsonForViewer } from '@server/lib/privateBooks/state';
import { getDefaultChaptarr, getSettings } from '@server/lib/settings';
import type { UserWatchedState } from '@server/lib/watchedState';
import logger from '@server/logger';
import { DbAwareColumn, resolveDbType } from '@server/utils/DbColumnHelper';
import { getHostname } from '@server/utils/getHostname';
import {
  AfterLoad,
  Column,
  Entity,
  In,
  Index,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import Issue from './Issue';
import { MediaRequest } from './MediaRequest';
import Season from './Season';
import WatchedItem from './WatchedItem';

@Entity()
@Index(['tmdbId', 'mediaType'])
class Media {
  public static async getRelatedMedia(
    user: User | undefined,
    items: { tmdbId: number; mediaType: string }[],
    { includeActiveRequest = false }: { includeActiveRequest?: boolean } = {}
  ): Promise<Media[]> {
    const mediaRepository = getRepository(Media);

    try {
      if (items.length === 0) {
        return [];
      }

      const finalIds = [...new Set(items.map((i) => i.tmdbId))];

      const media = await mediaRepository
        .createQueryBuilder('media')
        .leftJoinAndSelect(
          'media.watchlists',
          'watchlist',
          'media.id= watchlist.media and watchlist.requestedBy = :userId',
          { userId: user?.id }
        )
        .where(' media.tmdbId in (:...finalIds)', { finalIds })
        .getMany();

      const relatedMedia = media.filter((m) =>
        items.some((i) => i.tmdbId === m.tmdbId && i.mediaType === m.mediaType)
      );

      if (
        includeActiveRequest &&
        getSettings().main.hideRequested &&
        relatedMedia.length > 0
      ) {
        const activeRequestMediaIds = await mediaRepository
          .createQueryBuilder('media')
          .select('media.id', 'id')
          .distinct(true)
          .innerJoin('media.requests', 'request')
          .where('media.id IN (:...mediaIds)', {
            mediaIds: relatedMedia.map((m) => m.id),
          })
          .andWhere('request.status IN (:...statuses)', {
            statuses: [MediaRequestStatus.PENDING, MediaRequestStatus.APPROVED],
          })
          .getRawMany<{ id: number }>();

        const activeIds = new Set(activeRequestMediaIds.map((row) => row.id));

        relatedMedia.forEach((m) => {
          m.hasActiveRequest = activeIds.has(m.id);
        });
      }

      await WatchedItem.attach(user, relatedMedia);

      return relatedMedia;
    } catch (e) {
      logger.error(e.message);
      return [];
    }
  }

  /**
   * Music counterpart of getRelatedMedia, matching albums on their
   * MusicBrainz release group ids
   */
  public static async getRelatedMusic(mbIds: string[]): Promise<Media[]> {
    const mediaRepository = getRepository(Media);

    try {
      if (mbIds.length === 0) {
        return [];
      }

      return await mediaRepository.find({
        where: { mbId: In([...new Set(mbIds)]), mediaType: MediaType.MUSIC },
      });
    } catch (e) {
      logger.error(e.message);
      return [];
    }
  }

  /**
   * Book counterpart of getRelatedMedia, matching books on their OpenLibrary
   * work ids
   */
  public static async getRelatedBooks(olIds: string[]): Promise<Media[]> {
    const mediaRepository = getRepository(Media);

    try {
      if (olIds.length === 0) {
        return [];
      }

      return await mediaRepository.find({
        where: { olId: In([...new Set(olIds)]), mediaType: MediaType.BOOK },
      });
    } catch (e) {
      logger.error(e.message);
      return [];
    }
  }

  /**
   * Comic counterpart of getRelatedMedia, matching series on their comic ids
   */
  public static async getRelatedComics(comicIds: string[]): Promise<Media[]> {
    const mediaRepository = getRepository(Media);

    try {
      if (comicIds.length === 0) {
        return [];
      }

      return await mediaRepository.find({
        where: {
          comicId: In([...new Set(comicIds)]),
          mediaType: MediaType.COMIC,
        },
      });
    } catch (e) {
      logger.error(e.message);
      return [];
    }
  }

  public static async getMedia(
    id: number | string,
    mediaType: MediaType
  ): Promise<Media | undefined> {
    const mediaRepository = getRepository(Media);

    try {
      const media = await mediaRepository.findOne({
        where:
          mediaType === MediaType.MUSIC
            ? { mbId: String(id), mediaType }
            : mediaType === MediaType.BOOK
              ? { olId: String(id), mediaType }
              : mediaType === MediaType.COMIC
                ? { comicId: String(id), mediaType }
                : { tmdbId: Number(id), mediaType },
        relations: { requests: true, issues: true },
      });

      return media ?? undefined;
    } catch (e) {
      logger.error(e.message);
      return undefined;
    }
  }

  @PrimaryGeneratedColumn()
  public id: number;

  @Column({ type: 'varchar' })
  public mediaType: MediaType;

  // Music, books and comics have no TMDB id, they are keyed on mbId, olId
  // and comicId
  @Column({ type: 'int', nullable: true })
  @Index()
  public tmdbId: number;

  @Column({ unique: true, nullable: true })
  @Index()
  public tvdbId?: number;

  @Column({ nullable: true })
  @Index()
  public imdbId?: string;

  @Column({ type: 'varchar', nullable: true })
  @Index()
  public mbId?: string | null;

  // Books are keyed on their OpenLibrary work id, such as OL45804W, or for
  // books only the book service knows on its work id there, such as
  // hc:194793, see constants/bookIds
  @Column({ type: 'varchar', nullable: true })
  @Index()
  public olId?: string | null;

  // Comic and manga series are keyed on their AniList or Hardcover id, such
  // as al-30013 or hc-4521, see comicIds in lib/comics
  @Column({ type: 'varchar', nullable: true })
  @Index()
  public comicId?: string | null;

  // manga or comic, as Talearr files the series
  @Column({ type: 'varchar', nullable: true })
  public comicKind?: ComicKind | null;

  @Column({ type: 'int', default: MediaStatus.UNKNOWN })
  @Index()
  public status: MediaStatus;

  @Column({ type: 'int', default: MediaStatus.UNKNOWN })
  @Index()
  public status4k: MediaStatus;

  // A book tracks its ebook in `status` and its audiobook here
  @Column({ type: 'int', default: MediaStatus.UNKNOWN })
  @Index()
  public statusAudio: MediaStatus;

  @OneToMany(() => MediaRequest, (request) => request.media, {
    cascade: ['insert', 'remove'],
  })
  public requests: MediaRequest[];

  @OneToMany(() => Watchlist, (watchlist) => watchlist.media)
  public watchlists: null | Watchlist[];

  @OneToMany(() => Season, (season) => season.media, {
    cascade: true,
    eager: true,
  })
  public seasons: Season[];

  @OneToMany(() => Issue, (issue) => issue.media, { cascade: true })
  public issues: Issue[];

  @OneToOne(() => Blocklist, (blocklist) => blocklist.media)
  public blocklist: Promise<Blocklist>;

  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public createdAt: Date;

  @UpdateDateColumn({
    type: resolveDbType('datetime'),
    default: () => 'CURRENT_TIMESTAMP',
  })
  public updatedAt: Date;

  /**
   * The `lastSeasonChange` column stores the date and time when the media was added to the library.
   * It needs to be database-aware because SQLite supports `datetime` while PostgreSQL supports `timestamp with timezone (timestampz)`.
   */
  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public lastSeasonChange: Date;

  /**
   * The `mediaAddedAt` column stores the date and time when the media was added to the library.
   * It needs to be database-aware because SQLite supports `datetime` while PostgreSQL supports `timestamp with timezone (timestampz)`.
   * This column is nullable because it can be null when the media is not yet synced to the library.
   */
  @DbAwareColumn({
    type: 'datetime',
    default: () => 'CURRENT_TIMESTAMP',
    nullable: true,
  })
  public mediaAddedAt: Date;

  @Column({ nullable: true, type: 'int' })
  public serviceId?: number | null;

  @Column({ nullable: true, type: 'int' })
  public serviceId4k?: number | null;

  @Column({ nullable: true, type: 'int' })
  public externalServiceId?: number | null;

  @Column({ nullable: true, type: 'int' })
  public externalServiceId4k?: number | null;

  @Column({ nullable: true, type: 'varchar' })
  public externalServiceSlug?: string | null;

  // Chaptarr keeps the ebook and the audiobook of a book as two books. The
  // ebook's id is in externalServiceId, the audiobook's here.
  @Column({ nullable: true, type: 'int' })
  public externalServiceIdAudio?: number | null;

  // Work id of a book in Chaptarr, such as gr:3060926, shared by its formats
  @Column({ nullable: true, type: 'varchar' })
  @Index()
  public foreignBookId?: string | null;

  // Audiobookshelf library items of a book's formats, remembered when the
  // book is found in the library so an item can be traced back to its book
  @Column({ nullable: true, type: 'varchar' })
  @Index()
  public absEbookItemId?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  @Index()
  public absAudiobookItemId?: string | null;

  // A private book is seen only by the people who opened it, see
  // server/lib/privateBooks
  @Column({ type: 'boolean', default: false })
  public isPrivate: boolean;

  // Why it is private: a subject rule, an admin or the requester
  @Column({ nullable: true, type: 'varchar' })
  public privateSource?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public externalServiceSlug4k?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public ratingKey?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public ratingKey4k?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public jellyfinMediaId?: string | null;

  @Column({ nullable: true, type: 'varchar' })
  public jellyfinMediaId4k?: string | null;

  public serviceUrl?: string;
  public serviceUrl4k?: string;
  public hasActiveRequest?: boolean;
  /** The signed-in person's watched state on the media server (not a column) */
  public watched?: UserWatchedState;
  public downloadStatus?: DownloadingItem[] = [];
  public downloadStatus4k?: DownloadingItem[] = [];
  // A book's ebook downloads are in downloadStatus, its audiobook ones here
  public downloadStatusAudio?: DownloadingItem[] = [];

  public mediaUrl?: string;
  public mediaUrl4k?: string;

  public iOSPlexUrl?: string;
  public iOSPlexUrl4k?: string;

  public tautulliUrl?: string;
  public tautulliUrl4k?: string;

  constructor(init?: Partial<Media>) {
    Object.assign(this, init);
  }

  /**
   * A private book is written out as a book the server never had for
   * anyone who may not see it (server/lib/privateBooks)
   */
  public toJSON(): Record<string, unknown> {
    const plain = { ...this } as Record<string, unknown> & Partial<Media>;

    return this.isPrivate
      ? (mediaJsonForViewer(plain) as Record<string, unknown>)
      : plain;
  }

  public resetServiceData(is4k?: boolean): void {
    if (is4k === undefined || !is4k) {
      this.serviceId = null;
      this.externalServiceId = null;
      this.externalServiceSlug = null;
      this.ratingKey = null;
      this.jellyfinMediaId = null;
    }
    if (is4k === undefined || is4k) {
      this.serviceId4k = null;
      this.externalServiceId4k = null;
      this.externalServiceSlug4k = null;
      this.ratingKey4k = null;
      this.jellyfinMediaId4k = null;
    }
  }

  @AfterLoad()
  public setPlexUrls(): void {
    const { machineId, webAppUrl } = getSettings().plex;
    const { externalUrl: tautulliUrl } = getSettings().tautulli;

    if (getSettings().main.mediaServerType == MediaServerType.PLEX) {
      if (this.ratingKey) {
        this.mediaUrl = `${
          webAppUrl ? webAppUrl : 'https://app.plex.tv/desktop'
        }#!/server/${machineId}/details?key=%2Flibrary%2Fmetadata%2F${
          this.ratingKey
        }`;

        this.iOSPlexUrl = `plex://preplay/?metadataKey=%2Flibrary%2Fmetadata%2F${this.ratingKey}&server=${machineId}`;

        if (tautulliUrl) {
          this.tautulliUrl = `${tautulliUrl}/info?rating_key=${this.ratingKey}`;
        }
      }

      if (this.ratingKey4k) {
        this.mediaUrl4k = `${
          webAppUrl ? webAppUrl : 'https://app.plex.tv/desktop'
        }#!/server/${machineId}/details?key=%2Flibrary%2Fmetadata%2F${
          this.ratingKey4k
        }`;

        this.iOSPlexUrl4k = `plex://preplay/?metadataKey=%2Flibrary%2Fmetadata%2F${this.ratingKey4k}&server=${machineId}`;

        if (tautulliUrl) {
          this.tautulliUrl4k = `${tautulliUrl}/info?rating_key=${this.ratingKey4k}`;
        }
      }
    } else {
      const pageName =
        getSettings().main.mediaServerType == MediaServerType.EMBY
          ? 'item'
          : 'details';
      const { serverId, externalHostname } = getSettings().jellyfin;
      const jellyfinHost =
        externalHostname && externalHostname.length > 0
          ? externalHostname
          : getHostname();

      if (this.jellyfinMediaId) {
        this.mediaUrl = `${jellyfinHost}/web/index.html#!/${pageName}?id=${this.jellyfinMediaId}&context=home&serverId=${serverId}`;
      }
      if (this.jellyfinMediaId4k) {
        this.mediaUrl4k = `${jellyfinHost}/web/index.html#!/${pageName}?id=${this.jellyfinMediaId4k}&context=home&serverId=${serverId}`;
      }
    }
  }

  @AfterLoad()
  public setServiceUrl(): void {
    if (this.mediaType === MediaType.MOVIE) {
      if (this.serviceId !== null && this.externalServiceSlug !== null) {
        const settings = getSettings();
        const server = settings.radarr.find(
          (radarr) => radarr.id === this.serviceId
        );

        if (server) {
          this.serviceUrl = server.externalUrl
            ? `${server.externalUrl}/movie/${this.externalServiceSlug}`
            : RadarrAPI.buildUrl(server, `/movie/${this.externalServiceSlug}`);
        }
      }

      if (this.serviceId4k !== null && this.externalServiceSlug4k !== null) {
        const settings = getSettings();
        const server = settings.radarr.find(
          (radarr) => radarr.id === this.serviceId4k
        );

        if (server) {
          this.serviceUrl4k = server.externalUrl
            ? `${server.externalUrl}/movie/${this.externalServiceSlug4k}`
            : RadarrAPI.buildUrl(
                server,
                `/movie/${this.externalServiceSlug4k}`
              );
        }
      }
    }

    if (this.mediaType === MediaType.TV) {
      if (this.serviceId !== null && this.externalServiceSlug !== null) {
        const settings = getSettings();
        const server = settings.sonarr.find(
          (sonarr) => sonarr.id === this.serviceId
        );

        if (server) {
          this.serviceUrl = server.externalUrl
            ? `${server.externalUrl}/series/${this.externalServiceSlug}`
            : SonarrAPI.buildUrl(server, `/series/${this.externalServiceSlug}`);
        }
      }

      if (this.serviceId4k !== null && this.externalServiceSlug4k !== null) {
        const settings = getSettings();
        const server = settings.sonarr.find(
          (sonarr) => sonarr.id === this.serviceId4k
        );

        if (server) {
          this.serviceUrl4k = server.externalUrl
            ? `${server.externalUrl}/series/${this.externalServiceSlug4k}`
            : SonarrAPI.buildUrl(
                server,
                `/series/${this.externalServiceSlug4k}`
              );
        }
      }
    }

    if (this.mediaType === MediaType.MUSIC) {
      if (this.serviceId !== null && this.externalServiceSlug !== null) {
        const settings = getSettings();
        const server = settings.lidarr.find(
          (lidarr) => lidarr.id === this.serviceId
        );

        if (server) {
          this.serviceUrl = server.externalUrl
            ? `${server.externalUrl}/album/${this.externalServiceSlug}`
            : LidarrAPI.buildUrl(server, `/album/${this.externalServiceSlug}`);
        }
      }
    }

    if (
      this.mediaType === MediaType.BOOK &&
      usesChaptarr(getSettings().bookService)
    ) {
      this.setChaptarrServiceUrl();
      return;
    }

    // Books keep their LazyLibrarian book id in externalServiceSlug
    if (this.mediaType === MediaType.BOOK && this.externalServiceSlug) {
      const settings = getSettings().lazylibrarian;

      if (isLazyLibrarianConfigured(settings)) {
        const path = `/edit_book?bookid=${encodeURIComponent(
          this.externalServiceSlug
        )}`;

        this.serviceUrl = settings.externalUrl
          ? `${settings.externalUrl.replace(/\/+$/, '')}${path}`
          : LazyLibrarianAPI.buildUrl(settings, path);
      }
    }
  }

  /**
   * Links a book to its ebook in Chaptarr, or to its audiobook when only
   * that was requested
   */
  private setChaptarrServiceUrl(): void {
    const settings = getSettings();
    const server =
      settings.chaptarr.find((chaptarr) => chaptarr.id === this.serviceId) ??
      getDefaultChaptarr(settings.chaptarr);
    const [mediaType, bookId] = this.externalServiceId
      ? ['ebook', this.externalServiceId]
      : ['audiobook', this.externalServiceIdAudio];

    if (!server || !bookId) {
      return;
    }

    const path = `/${mediaType}/book/${bookId}`;
    this.serviceUrl = server.externalUrl
      ? `${server.externalUrl}${path}`
      : ChaptarrAPI.buildUrl(server, path);
  }

  @AfterLoad()
  public getDownloadingItem(): void {
    if (this.mediaType === MediaType.MOVIE) {
      if (
        this.externalServiceId !== undefined &&
        this.externalServiceId !== null &&
        this.serviceId !== undefined &&
        this.serviceId !== null
      ) {
        this.downloadStatus = downloadTracker.getMovieProgress(
          this.serviceId,
          this.externalServiceId
        );
      }

      if (
        this.externalServiceId4k !== undefined &&
        this.externalServiceId4k !== null &&
        this.serviceId4k !== undefined &&
        this.serviceId4k !== null
      ) {
        this.downloadStatus4k = downloadTracker.getMovieProgress(
          this.serviceId4k,
          this.externalServiceId4k,
          true
        );
      }
    }

    if (this.mediaType === MediaType.TV) {
      if (
        this.externalServiceId !== undefined &&
        this.externalServiceId !== null &&
        this.serviceId !== undefined &&
        this.serviceId !== null
      ) {
        this.downloadStatus = downloadTracker.getSeriesProgress(
          this.serviceId,
          this.externalServiceId
        );
      }

      if (
        this.externalServiceId4k !== undefined &&
        this.externalServiceId4k !== null &&
        this.serviceId4k !== undefined &&
        this.serviceId4k !== null
      ) {
        this.downloadStatus4k = downloadTracker.getSeriesProgress(
          this.serviceId4k,
          this.externalServiceId4k
        );
      }
    }

    if (this.mediaType === MediaType.MUSIC) {
      if (
        this.externalServiceId !== undefined &&
        this.externalServiceId !== null &&
        this.serviceId !== undefined &&
        this.serviceId !== null
      ) {
        this.downloadStatus = downloadTracker.getMusicProgress(
          this.serviceId,
          this.externalServiceId
        );
      }
    }

    // Each format of a book is its own book in Chaptarr
    if (
      this.mediaType === MediaType.BOOK &&
      this.serviceId !== undefined &&
      this.serviceId !== null
    ) {
      if (this.externalServiceId) {
        this.downloadStatus = downloadTracker.getBookProgress(
          this.serviceId,
          this.externalServiceId,
          'ebook'
        );
      }

      if (this.externalServiceIdAudio) {
        this.downloadStatusAudio = downloadTracker.getBookProgress(
          this.serviceId,
          this.externalServiceIdAudio,
          'audiobook'
        );
      }
    }
  }

  public filter(user?: User): Media {
    const canViewIssues =
      user?.hasPermission(
        [
          Permission.MANAGE_ISSUES,
          Permission.VIEW_ISSUES,
          Permission.CREATE_ISSUES,
        ],
        { type: 'or' }
      ) ?? false;

    const filtered = {
      ...this,
      requests: (this.requests ?? []).map((request) => ({
        ...request,
        requestedBy: request.requestedBy?.filter(),
        modifiedBy: request.modifiedBy?.filter(),
      })),
      // the detail pages call issues.filter() without a null check
      issues: canViewIssues
        ? (this.issues ?? []).map(
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            ({ comments, problemSeason, problemEpisode, ...issue }) => ({
              ...issue,
              createdBy: issue.createdBy?.filter(),
              modifiedBy: issue.modifiedBy?.filter(),
            })
          )
        : [],
    } as Media;

    // A plain copy has no toJSON, so a private book is masked here too
    return this.isPrivate
      ? (mediaJsonForViewer(
          filtered as unknown as Record<string, unknown>
        ) as unknown as Media)
      : filtered;
  }
}

export default Media;
