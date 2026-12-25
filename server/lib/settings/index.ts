import type { AudiobookVersionsMode } from '@server/constants/audiobookVersion';
import { getAudiobookVersionsMode } from '@server/constants/audiobookVersion';
import type { BookLanguage } from '@server/constants/bookLanguages';
import { getEffectiveBookLanguage } from '@server/constants/bookLanguages';
import type { BookService } from '@server/constants/bookService';
import { usesChaptarr } from '@server/constants/bookService';
import type { BookFormatChoice } from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import type {
  ReadingAppChoices,
  UserAccessApp,
} from '@server/constants/userAccess';
import {
  USER_ACCESS_APPS,
  defaultReadingAppChoices,
} from '@server/constants/userAccess';
import type { BlockedGenres } from '@server/lib/genreBlock';
import {
  emptyBlockedGenres,
  normalizeBlockedGenres,
} from '@server/lib/genreBlock';
import { getDefaultRadarr } from '@server/lib/movieCopies';
import { Permission } from '@server/lib/permissions';
import type { PrivateBooksSettings } from '@server/lib/privateBooks/rules';
import { normalizePrivateBooksSettings } from '@server/lib/privateBooks/rules';
import { runMigrations } from '@server/lib/settings/migrator';
import type { AvailableLocale } from '@server/types/languages';
import { DEFAULT_ACCENT_COLOR } from '@server/utils/accentColor';
import { randomBytes, randomUUID } from 'crypto';
import fs from 'fs/promises';
import { mergeWith } from 'lodash';
import path from 'path';
import webpush from 'web-push';

// Prevents stale array entries when incoming data has fewer elements
const mergeSettings = <T>(current: T, incoming: Partial<T>): T =>
  mergeWith({}, current, incoming, (_objValue, srcValue) =>
    Array.isArray(srcValue) ? srcValue : undefined
  ) as T;

export interface Library {
  id: string;
  name: string;
  enabled: boolean;
  type: 'show' | 'movie' | 'music';
  lastScan?: number;
}

export interface Region {
  iso_3166_1: string;
  english_name: string;
  name?: string;
}

export interface Language {
  iso_639_1: string;
  english_name: string;
  name: string;
}

export interface PlexSettings {
  name: string;
  machineId?: string;
  ip: string;
  port: number;
  useSsl?: boolean;
  libraries: Library[];
  webAppUrl?: string;
}

export interface JellyfinSettings {
  name: string;
  ip: string;
  port: number;
  useSsl?: boolean;
  urlBase?: string;
  externalHostname?: string;
  jellyfinForgotPasswordUrl?: string;
  libraries: Library[];
  serverId: string;
  apiKey: string;
}
export interface TautulliSettings {
  hostname?: string;
  port?: number;
  useSsl?: boolean;
  urlBase?: string;
  apiKey?: string;
  externalUrl?: string;
}

// Tracearr, an optional watch history source next to Tautulli that also
// covers Jellyfin and Emby. Off until both fields are set.
export interface TracearrSettings {
  url?: string;
  apiKey?: string;
}

export interface BazarrSettings {
  hostname?: string;
  port?: number;
  useSsl?: boolean;
  urlBase?: string;
  apiKey?: string;
  externalUrl?: string;
}

export interface LazyLibrarianSettings {
  hostname?: string;
  port?: number;
  useSsl?: boolean;
  urlBase?: string;
  apiKey?: string;
  externalUrl?: string;
  /** @deprecated Moved to AudiobookshelfSettings.url, still read when unset */
  audiobookshelfUrl?: string;
  /** @deprecated Moved to AudiobookshelfSettings.libraryId */
  audiobookshelfLibraryId?: string;
}

/**
 * How Allseerr reaches an app to manage its accounts. The address is the
 * one the server can reach, which may differ from the public one. The admin
 * credentials are never sent back to the settings page.
 */
export interface UserAccessAppConnection {
  url?: string;
  // The address people open the app at, used in emails and the settings
  publicUrl?: string;
  // An API key of an admin of the app
  apiKey?: string;
  // Or the admin's sign in, for apps where an API key is not enough
  username?: string;
  password?: string;
  // The admin removed the app here, so the address saved for it under
  // Services (Audiobookshelf, Grimmory) no longer stands in for it
  removed?: boolean;
}

/**
 * An app signing people in with Allseerr through OpenID Connect
 */
export interface OidcClientSettings {
  // audiobookshelf, kavita, komga or nobookends
  app: string;
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
  enabled: boolean;
}

/**
 * The apps everyone with access to the Plex server gets without being picked
 * one by one. A choice made for one person always wins over it.
 */
export interface PlexDefaultAccessSettings {
  enabled: boolean;
  apps: {
    audiobookshelf: { enabled: boolean; libraryIds: string[] | null };
    kavita: { enabled: boolean; libraryIds: string[] | null };
    komga: { enabled: boolean; libraryIds: string[] | null };
    grimmory: { enabled: boolean; libraryIds: string[] | null };
  };
  // none (null) means no age limit
  ageLimit: string | null;
  includeUnrated: boolean;
}

export const defaultPlexDefaultAccess = (): PlexDefaultAccessSettings => ({
  enabled: false,
  apps: {
    audiobookshelf: { enabled: true, libraryIds: null },
    kavita: { enabled: true, libraryIds: null },
    komga: { enabled: true, libraryIds: null },
    // Off, so servers that set this up before Grimmory was supported do not
    // hand it out to everyone on upgrade
    grimmory: { enabled: false, libraryIds: null },
  },
  ageLimit: null,
  includeUnrated: false,
});

export interface UserAccessSettings {
  audiobookshelf: UserAccessAppConnection;
  kavita: UserAccessAppConnection;
  komga: UserAccessAppConnection;
  grimmory: UserAccessAppConnection;
  // Sends new app passwords to people by email when email is set up
  emailPasswords: boolean;
  oidc: {
    enabled: boolean;
    clients: OidcClientSettings[];
  };
  plexDefault: PlexDefaultAccessSettings;
  // The app each kind of book is read or heard in, for the Reading apps
  // settings and the prompt after a request, the defaults when missing
  readingApps?: ReadingAppChoices;
  // Keeps every linked app username the same as the person's Plex
  // username, on when missing
  matchPlexUsernames?: boolean;
  // App accounts an admin marked as a service, not a person, and accounts
  // Allseerr would take for one that an admin marked as a person, by app
  serviceAccounts?: Partial<Record<UserAccessApp, string[]>>;
  personAccounts?: Partial<Record<UserAccessApp, string[]>>;
  // The latest renames, so the admin can tell people their new usernames
  renames?: AppAccountRename[];
  // Lists this server in the NoBookEnds directory, so people who sign in
  // to NoBookEnds with Plex find it without its address. Off when missing.
  nobookendsDirectory?: boolean;
  // How the last registration with the directory went
  nobookendsDirectoryResult?: NoBookEndsDirectoryResult | null;
}

// Every field is always written, as saved settings are merged into
export interface NoBookEndsDirectoryResult {
  date: string;
  // The Plex servers listed, when it worked
  registered: number | null;
  error: string | null;
}

export interface AppAccountRename {
  userId: number;
  displayName: string;
  app: UserAccessApp;
  from: string;
  to: string;
  date: string;
}

export interface AudiobookshelfSettings {
  // Public Audiobookshelf address, linked from available books
  url?: string;
  // Audiobookshelf library searched for a book's title, when set
  libraryId?: string;
  // Library holding the ebooks, when they are kept apart from the audiobooks
  ebookLibraryId?: string;
  // Lists the libraries in the settings and finds books in them, so links
  // open the book itself. Never sent to users.
  apiKey?: string;
  // Offers to open available books in the NoBookEnds app. On unless turned
  // off, so only false hides it.
  showNoBookEnds?: boolean;
  // Key of an Audiobookshelf user allowed to update, only used to match
  // authors so they get a photo. Matching is skipped without it. Never sent
  // to users or back to the settings page.
  adminApiKey?: string;
  // Audible region authors are matched in, us when unset
  authorMatchRegion?: string;
}

/**
 * The Audiobookshelf link settings. They used to live in the LazyLibrarian
 * settings, which are still read while the Audiobookshelf block is empty.
 */
export const resolveAudiobookshelfSettings = ({
  audiobookshelf,
  lazylibrarian,
}: Partial<
  Pick<AllSettings, 'audiobookshelf' | 'lazylibrarian'>
>): AudiobookshelfSettings => {
  if (audiobookshelf?.url) {
    return audiobookshelf;
  }

  return {
    ...audiobookshelf,
    url: lazylibrarian?.audiobookshelfUrl || audiobookshelf?.url,
    libraryId:
      audiobookshelf?.libraryId || lazylibrarian?.audiobookshelfLibraryId,
  };
};

/**
 * Grimmory (formerly BookLore), a library for ebooks and audiobooks. For the
 * formats it serves, book pages link to the book there and its scan marks
 * requested books available once Grimmory has them.
 */
export interface GrimmorySettings {
  // Address this server reaches Grimmory at
  url?: string;
  // Address people open Grimmory at, when it differs from url
  publicUrl?: string;
  // Grimmory has no API keys, Allseerr signs in as this user. The password
  // is never sent back to the settings page.
  username?: string;
  password?: string;
  // Libraries the formats are kept in, any library when unset
  ebookLibraryId?: string;
  audiobookLibraryId?: string;
  // The formats Grimmory serves in place of Audiobookshelf
  ebooks?: boolean;
  audiobooks?: boolean;
}

export interface NoBookEndsSyncSettings {
  // Queues audiobook and ebook pairs for Listen and Read alignment
  enabled?: boolean;
  // Public address of the NoBookEnds Sync server, handed to the apps
  url?: string;
  // Address this server reaches it at, when the public one does not work
  // from here (http://NoBookEnds-Sync:8000 on a Docker network, say)
  internalUrl?: string;
  // The Sync server's ADMIN_TOKEN. Never returned by the API.
  adminToken?: string;
  // Phones reach the Sync server through Allseerr, under
  // /api/v1/nbe-sync, so it needs no public address of its own
  proxy?: boolean;
  // The read only Audiobookshelf account Allseerr made for the Sync server
  absAccount?: NoBookEndsSyncAbsAccount;
  // The container Allseerr installed through the Docker socket
  container?: NoBookEndsSyncContainer;
  // The ADMIN_TOKEN made for a Sync server being set up. It becomes
  // adminToken once that server is connected. Never returned by the API
  // except in the install instructions.
  setupAdminToken?: string;
  // Admins who closed the notice about the NoBookEnds Sync page
  noticeDismissedBy?: number[];
}

export interface NoBookEndsSyncAbsAccount {
  userId: string;
  username: string;
  // The API key's id, so it can be removed again. Empty for the token of
  // Audiobookshelf before 2.26
  keyId?: string;
  // ABS_API_KEY for the Sync server. Only shown to admins in the install
  // instructions, never logged.
  apiKey: string;
  // Made by Allseerr, so Allseerr may remove it again
  created: boolean;
}

export interface NoBookEndsSyncContainer {
  id: string;
  name: string;
  image: string;
  dataPath: string;
  network: string;
  // Where Allseerr reaches it, to tell whether it is the connected server
  internalUrl?: string;
}

export interface DVRSettings {
  id: number;
  name: string;
  hostname: string;
  port: number;
  apiKey: string;
  useSsl: boolean;
  baseUrl?: string;
  activeProfileId: number;
  activeProfileName: string;
  activeDirectory: string;
  tags: number[];
  is4k: boolean;
  isDefault: boolean;
  externalUrl?: string;
  syncEnabled: boolean;
  preventSearch: boolean;
  tagRequests: boolean;
  overrideRule: number[];
}

export interface RadarrSettings extends DVRSettings {
  minimumAvailability: string;
  // A server that can keep several copies of a movie takes the 4K requests
  // too. Left out for every other server, and is4k stays false, so a version
  // without this setting sees a normal server. See lib/movieCopies.
  serves4k?: boolean;
  active4kProfileId?: number;
  active4kProfileName?: string;
}

export interface LidarrSettings extends DVRSettings {
  activeMetadataProfileId: number;
  activeMetadataProfileName: string;
}

/**
 * A Chaptarr server, or another Readarr compatible server. Chaptarr keeps
 * ebooks and audiobooks apart, so each format has its own quality profile,
 * metadata profile and root folder. The DVR fields hold the ebook settings.
 */
export interface ChaptarrSettings extends DVRSettings {
  activeMetadataProfileId: number;
  activeMetadataProfileName: string;
  activeAudiobookProfileId?: number;
  activeAudiobookProfileName?: string;
  activeAudiobookMetadataProfileId?: number;
  activeAudiobookMetadataProfileName?: string;
  activeAudiobookDirectory?: string;
}

export type { BookService } from '@server/constants/bookService';

export interface SonarrSettings extends DVRSettings {
  seriesType: 'standard' | 'daily' | 'anime';
  animeSeriesType: 'standard' | 'daily' | 'anime';
  activeAnimeProfileId?: number;
  activeAnimeProfileName?: string;
  activeAnimeDirectory?: string;
  activeAnimeLanguageProfileId?: number;
  activeLanguageProfileId?: number;
  animeTags?: number[];
  enableSeasonFolders: boolean;
  monitorNewItems: 'all' | 'none';
}

interface Quota {
  quotaLimit?: number;
  quotaDays?: number;
}

export enum MetadataProviderType {
  TMDB = 'tmdb',
  TVDB = 'tvdb',
}

export interface MetadataSettings {
  tv: MetadataProviderType;
  anime: MetadataProviderType;
}

export type RequestNotFoundMediaType =
  | 'movie'
  | 'tv'
  | 'music'
  | 'book'
  | 'comic';

export interface RequestNotFoundSettings {
  enabled: boolean;
  // Days an approved request may find nothing before it is marked not
  // found, per media type. 0 leaves that media type out.
  days: Record<RequestNotFoundMediaType, number>;
  // Also tell the arr (or Talearr) to stop searching for it
  unmonitor: boolean;
}

export const DEFAULT_REQUEST_NOT_FOUND: RequestNotFoundSettings = {
  enabled: false,
  days: { movie: 30, tv: 30, music: 30, book: 30, comic: 30 },
  unmonitor: false,
};

export interface ProxySettings {
  enabled: boolean;
  hostname: string;
  port: number;
  useSsl: boolean;
  user: string;
  password: string;
  bypassFilter: string;
  bypassLocalAddresses: boolean;
}

export interface MainSettings {
  apiKey: string;
  applicationTitle: string;
  applicationUrl: string;
  applicationLogoVersion: string;
  accentColor: string;
  cacheImages: boolean;
  defaultPermissions: number;
  defaultQuotas: {
    movie: Quota;
    tv: Quota;
    music: Quota;
    book: Quota;
    // Off unless a limit is set: new movie and series requests are held
    // while more than quotaLimit of the user's requested titles have been
    // available and unwatched for quotaDays days
    unwatched?: Quota;
  };
  // Admin list of requested titles every requester has watched; off by
  // default, and it never removes anything by itself
  watchedCleanup?: {
    enabled: boolean;
    days: number;
  };
  hideAvailable: boolean;
  hideBlocklisted: boolean;
  hideRequested: boolean;
  localLogin: boolean;
  mediaServerLogin: boolean;
  newPlexLogin: boolean;
  discoverRegion: string;
  streamingRegion: string;
  originalLanguage: string;
  blocklistRegion: string;
  blocklistLanguage: string;
  blocklistedTags: string;
  blocklistedTagsLimit: number;
  blockedWatchProviders: string;
  // Genres that cannot be requested, per media type, unless a user has
  // their own list
  blockedGenres: BlockedGenres;
  mediaServerType: number;
  partialRequestsEnabled: boolean;
  allowCurrentSeasonRequests: boolean;
  // Media types a user cannot request leave their navigation and search
  hideUnrequestable: boolean;
  // Users may remove media only they requested without waiting for approval
  selfRemoval: boolean;
  // ...unless someone else has watched it on the media server
  selfRemovalUnwatchedOnly: boolean;
  defaultBookFormat: BookFormatChoice;
  // Language books are requested in, unless a user picks their own
  bookLanguage: BookLanguage;
  // Service book requests go to, picked automatically when not set
  bookService?: BookService;
  // Talearr only: which readings of an audiobook a request asks for, or
  // 'requester' to let the requester pick one per request
  audiobookVersions?: AudiobookVersionsMode;
  // Google Books API key, used to check whether books have ebook editions
  googleBooksApiKey: string;
  currentSeasonRolloverDelayDays: number;
  // Approved requests that found nothing for a while are marked not found
  requestNotFound?: RequestNotFoundSettings;
  // Books only the people who request them can see
  privateBooks?: PrivateBooksSettings;
  enableSpecialEpisodes: boolean;
  locale: string;
  youtubeUrl: string;
  versionCheck: boolean;
}

export interface ProxySettings {
  enabled: boolean;
  hostname: string;
  port: number;
  useSsl: boolean;
  user: string;
  password: string;
  bypassFilter: string;
  bypassLocalAddresses: boolean;
}

export interface DnsCacheSettings {
  enabled: boolean;
  forceMinTtl?: number;
  forceMaxTtl?: number;
}

export interface NetworkSettings {
  csrfProtection: boolean;
  forceIpv4First: boolean;
  trustProxy: boolean;
  proxy: ProxySettings;
  dnsCache: DnsCacheSettings;
  apiRequestTimeout: number;
}

interface PublicSettings {
  initialized: boolean;
}

// Signing in to Allseerr with an outside OpenID Connect provider, such as
// Authentik, Authelia, Keycloak or Pocket ID. Not to be confused with
// userAccess.oidc, where Allseerr is the provider other apps sign in with.
export interface OidcLoginSettings {
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  buttonLabel: string;
  // Make an account for people the provider signs in who have none yet
  autoCreateUsers: boolean;
  // Link a first sign in to the account with the same email address
  matchByEmail: boolean;
  // Leave the email and password form off the sign in page
  hideLocalLogin: boolean;
}

export const defaultOidcLoginSettings = (): OidcLoginSettings => ({
  enabled: false,
  issuerUrl: '',
  clientId: '',
  clientSecret: '',
  scopes: 'openid profile email',
  buttonLabel: '',
  autoCreateUsers: false,
  matchByEmail: true,
  hideLocalLogin: false,
});

/**
 * Whether people can sign in with the outside OpenID Connect provider: it is
 * turned on and has an issuer and a client id
 */
export const isOidcLoginReady = (oidcLogin: OidcLoginSettings): boolean =>
  oidcLogin.enabled && !!oidcLogin.issuerUrl.trim() && !!oidcLogin.clientId;

/**
 * The Chaptarr server book requests are sent to: the default one, or the
 * only one when none is marked as default
 */
export const getDefaultChaptarr = (
  servers: ChaptarrSettings[] = []
): ChaptarrSettings | undefined =>
  servers.find((server) => server.isDefault) ??
  (servers.length === 1 ? servers[0] : undefined);

export const resolveBookService = ({
  main,
  chaptarr,
  lazylibrarian,
}: Pick<AllSettings, 'main' | 'chaptarr' | 'lazylibrarian'>):
  | BookService
  | undefined => {
  const hasChaptarr = !!getDefaultChaptarr(chaptarr);
  const hasLazyLibrarian = !!lazylibrarian?.hostname && !!lazylibrarian.apiKey;

  // Talearr is a Chaptarr server too, so it uses the Chaptarr servers
  if (usesChaptarr(main.bookService) && hasChaptarr) {
    return main.bookService;
  }

  if (main.bookService === 'lazylibrarian' && hasLazyLibrarian) {
    return 'lazylibrarian';
  }

  return hasChaptarr
    ? 'chaptarr'
    : hasLazyLibrarian
      ? 'lazylibrarian'
      : undefined;
};

interface FullPublicSettings extends PublicSettings {
  applicationTitle: string;
  applicationUrl: string;
  applicationLogoVersion: string;
  accentColor: string;
  hideAvailable: boolean;
  hideBlocklisted: boolean;
  hideRequested: boolean;
  localLogin: boolean;
  mediaServerLogin: boolean;
  // Sign in with an outside OpenID Connect provider, when it is set up
  oidcLogin?: { buttonLabel: string; hideLocalLogin: boolean };
  movie4kEnabled: boolean;
  series4kEnabled: boolean;
  booksEnabled: boolean;
  bookService?: BookService;
  discoverRegion: string;
  streamingRegion: string;
  blockedWatchProviders: string;
  blockedGenres: BlockedGenres;
  musicEnabled: boolean;
  subtitlesEnabled: boolean;
  audiobookshelfEnabled: boolean;
  // Whether Allseerr manages accounts in any reading app
  readingAppsEnabled: boolean;
  originalLanguage: string;
  mediaServerType: number;
  jellyfinExternalHost?: string;
  jellyfinForgotPasswordUrl?: string;
  jellyfinServerName?: string;
  partialRequestsEnabled: boolean;
  allowCurrentSeasonRequests: boolean;
  hideUnrequestable: boolean;
  selfRemoval: boolean;
  requestNotFoundEnabled: boolean;
  defaultBookFormat: BookFormatChoice;
  bookLanguage: BookLanguage;
  // Talearr only, the Audiobook Versions setting in effect
  audiobookVersions?: AudiobookVersionsMode;
  // Requesters may keep a book request private
  privateBookRequests: boolean;
  enableSpecialEpisodes: boolean;
  cacheImages: boolean;
  vapidPublic: string;
  enablePushRegistration: boolean;
  locale: string;
  emailEnabled: boolean;
  userEmailRequired: boolean;
  newPlexLogin: boolean;
  youtubeUrl: string;
  versionCheck: boolean;
  plexClientIdentifier: string;
}

export interface NotificationAgentConfig {
  enabled: boolean;
  embedPoster: boolean;
  types?: number;
  options: Record<string, unknown>;
}
export interface NotificationAgentDiscord extends NotificationAgentConfig {
  options: {
    botUsername?: string;
    botAvatarUrl?: string;
    webhookUrl: string;
    webhookRoleId?: string;
    webhookThreadId?: string;
    enableMentions: boolean;
    locale: AvailableLocale;
    useUserLocale: boolean;
  };
}

export interface NotificationAgentSlack extends NotificationAgentConfig {
  options: {
    webhookUrl: string;
    locale: AvailableLocale;
  };
}

export interface NotificationAgentEmail extends NotificationAgentConfig {
  options: {
    userEmailRequired: boolean;
    emailFrom: string;
    smtpHost: string;
    smtpPort: number;
    secure: boolean;
    ignoreTls: boolean;
    requireTls: boolean;
    authUser?: string;
    authPass?: string;
    allowSelfSigned: boolean;
    senderName: string;
    usePublicLogo: boolean;
    pgpPrivateKey?: string;
    pgpPassword?: string;
    newsletterEnabled: boolean;
    newsletterDay: number;
    newsletterHour: number;
    newsletterInclude4k: boolean;
  };
}

export interface NotificationAgentTelegram extends NotificationAgentConfig {
  options: {
    botUsername?: string;
    botAPI: string;
    chatId: string;
    messageThreadId: string;
    sendSilently: boolean;
  };
}

export interface NotificationAgentPushbullet extends NotificationAgentConfig {
  options: {
    accessToken: string;
    channelTag?: string;
  };
}

export interface NotificationAgentPushover extends NotificationAgentConfig {
  options: {
    accessToken: string;
    userToken: string;
    sound: string;
  };
}

export interface NotificationAgentWebhook extends NotificationAgentConfig {
  // Shown in the list of webhooks
  name?: string;
  options: {
    webhookUrl: string;
    jsonPayload: string;
    authHeader?: string;
    customHeaders?: { key: string; value: string }[];
    supportVariables?: boolean;
  };
}

export interface NotificationAgentGotify extends NotificationAgentConfig {
  options: {
    url: string;
    token: string;
    priority: number;
    locale: AvailableLocale;
  };
}

export interface NotificationAgentNtfy extends NotificationAgentConfig {
  options: {
    url: string;
    topic: string;
    tags?: string;
    authMethodUsernamePassword?: boolean;
    username?: string;
    password?: string;
    authMethodToken?: boolean;
    token?: string;
    priority?: number;
    locale: AvailableLocale;
  };
}

export enum NotificationAgentKey {
  DISCORD = 'discord',
  EMAIL = 'email',
  GOTIFY = 'gotify',
  NTFY = 'ntfy',
  PUSHBULLET = 'pushbullet',
  PUSHOVER = 'pushover',
  SLACK = 'slack',
  TELEGRAM = 'telegram',
  WEBHOOK = 'webhook',
  WEBPUSH = 'webpush',
}

interface NotificationAgents {
  discord: NotificationAgentDiscord;
  email: NotificationAgentEmail;
  gotify: NotificationAgentGotify;
  ntfy: NotificationAgentNtfy;
  pushbullet: NotificationAgentPushbullet;
  pushover: NotificationAgentPushover;
  slack: NotificationAgentSlack;
  telegram: NotificationAgentTelegram;
  webhook: NotificationAgentWebhook;
  webpush: NotificationAgentConfig;
}

// A webhook after the first, each with its own address, headers, payload
// and notification types
export interface WebhookInstance extends NotificationAgentWebhook {
  id: number;
  name: string;
}

interface NotificationSettings {
  agents: NotificationAgents;
  // Webhooks after the first one, which stays in agents.webhook
  webhooks?: WebhookInstance[];
}

interface JobSettings {
  schedule: string;
}

interface NewsletterSettings {
  lastSentAt?: string;
}

export type JobId =
  | 'plex-recently-added-scan'
  | 'plex-full-scan'
  | 'plex-watchlist-sync'
  | 'plex-watched-sync'
  | 'plex-refresh-token'
  | 'radarr-scan'
  | 'sonarr-scan'
  | 'lidarr-scan'
  | 'lazylibrarian-scan'
  | 'grimmory-scan'
  | 'chaptarr-scan'
  | 'chaptarr-full-scan'
  | 'download-sync'
  | 'download-sync-reset'
  | 'jellyfin-recently-added-scan'
  | 'jellyfin-full-scan'
  | 'jellyfin-watched-sync'
  | 'image-cache-cleanup'
  | 'availability-sync'
  | 'process-blocklisted-tags'
  | 'recently-added-newsletter'
  | 'followed-releases'
  | 'user-access-sync'
  | 'nobookends-directory'
  | 'request-not-found'
  | 'private-books-sync';

export interface AllSettings {
  clientId: string;
  sessionSecret?: string;
  // Seals the keys apps make for people, such as NoBookEnds sign in keys
  appKeySecret?: string;
  vapidPublic: string;
  vapidPrivate: string;
  main: MainSettings;
  plex: PlexSettings;
  jellyfin: JellyfinSettings;
  tautulli: TautulliSettings;
  tracearr: TracearrSettings;
  bazarr: BazarrSettings;
  lazylibrarian: LazyLibrarianSettings;
  audiobookshelf: AudiobookshelfSettings;
  grimmory: GrimmorySettings;
  nobookendsSync: NoBookEndsSyncSettings;
  userAccess: UserAccessSettings;
  oidcLogin: OidcLoginSettings;
  // Private keys Allseerr signs OpenID Connect tokens with, as JWKs
  oidcJwks?: { keys: Record<string, unknown>[] };
  radarr: RadarrSettings[];
  sonarr: SonarrSettings[];
  lidarr: LidarrSettings[];
  chaptarr: ChaptarrSettings[];
  public: PublicSettings;
  notifications: NotificationSettings;
  jobs: Record<JobId, JobSettings>;
  newsletter: NewsletterSettings;
  network: NetworkSettings;
  metadataSettings: MetadataSettings;
  migrations: string[];
}

const SETTINGS_PATH = process.env.CONFIG_DIRECTORY
  ? `${process.env.CONFIG_DIRECTORY}/settings.json`
  : path.join(__dirname, '../../../config/settings.json');

class Settings {
  private data: AllSettings;
  private saveLock: Promise<void> = Promise.resolve();

  constructor(initialSettings?: AllSettings) {
    this.data = {
      clientId: randomUUID(),
      sessionSecret: '',
      appKeySecret: '',
      vapidPrivate: '',
      vapidPublic: '',
      main: {
        apiKey: '',
        applicationTitle: 'Allseerr',
        applicationUrl: '',
        applicationLogoVersion: '',
        accentColor: DEFAULT_ACCENT_COLOR,
        cacheImages: false,
        defaultPermissions: Permission.REQUEST,
        defaultQuotas: {
          movie: {},
          tv: {},
          music: {},
          book: {},
          unwatched: {},
        },
        watchedCleanup: {
          enabled: false,
          days: 0,
        },
        hideAvailable: false,
        hideBlocklisted: false,
        hideRequested: false,
        localLogin: true,
        mediaServerLogin: true,
        newPlexLogin: true,
        discoverRegion: '',
        streamingRegion: '',
        originalLanguage: '',
        blocklistRegion: '',
        blocklistLanguage: '',
        blocklistedTags: '',
        blocklistedTagsLimit: 50,
        blockedWatchProviders: '',
        blockedGenres: emptyBlockedGenres(),
        mediaServerType: MediaServerType.NOT_CONFIGURED,
        partialRequestsEnabled: true,
        allowCurrentSeasonRequests: false,
        hideUnrequestable: false,
        selfRemoval: false,
        selfRemovalUnwatchedOnly: true,
        defaultBookFormat: 'both',
        bookLanguage: 'en',
        audiobookVersions: 'both',
        googleBooksApiKey: '',
        currentSeasonRolloverDelayDays: 3,
        requestNotFound: {
          ...DEFAULT_REQUEST_NOT_FOUND,
          days: { ...DEFAULT_REQUEST_NOT_FOUND.days },
        },
        enableSpecialEpisodes: false,
        locale: 'en',
        youtubeUrl: '',
        versionCheck: true,
      },
      plex: {
        name: '',
        ip: '',
        port: 32400,
        useSsl: false,
        libraries: [],
      },
      jellyfin: {
        name: '',
        ip: '',
        port: 8096,
        useSsl: false,
        urlBase: '',
        externalHostname: '',
        jellyfinForgotPasswordUrl: '',
        libraries: [],
        serverId: '',
        apiKey: '',
      },
      tautulli: {},
      tracearr: {},
      bazarr: {},
      lazylibrarian: {},
      audiobookshelf: {},
      grimmory: {},
      nobookendsSync: {
        enabled: false,
        url: '',
        internalUrl: '',
        adminToken: '',
        proxy: false,
      },
      userAccess: {
        audiobookshelf: {},
        kavita: {},
        komga: {},
        grimmory: {},
        emailPasswords: true,
        oidc: {
          enabled: false,
          clients: [],
        },
        plexDefault: defaultPlexDefaultAccess(),
        readingApps: defaultReadingAppChoices(),
        nobookendsDirectory: false,
      },
      oidcLogin: defaultOidcLoginSettings(),
      metadataSettings: {
        tv: MetadataProviderType.TMDB,
        anime: MetadataProviderType.TMDB,
      },
      radarr: [],
      sonarr: [],
      lidarr: [],
      chaptarr: [],
      public: {
        initialized: false,
      },
      notifications: {
        agents: {
          email: {
            enabled: false,
            embedPoster: true,
            options: {
              userEmailRequired: false,
              emailFrom: '',
              smtpHost: '',
              smtpPort: 587,
              secure: false,
              ignoreTls: false,
              requireTls: false,
              allowSelfSigned: false,
              senderName: 'Seerr',
              usePublicLogo: false,
              newsletterEnabled: false,
              newsletterDay: 0,
              newsletterHour: 9,
              newsletterInclude4k: false,
            },
          },
          discord: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              webhookUrl: '',
              webhookRoleId: '',
              enableMentions: true,
              locale: 'en',
              useUserLocale: true,
            },
          },
          slack: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              webhookUrl: '',
              locale: 'en',
            },
          },
          telegram: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              botAPI: '',
              chatId: '',
              messageThreadId: '',
              sendSilently: false,
            },
          },
          pushbullet: {
            enabled: false,
            embedPoster: false,
            types: 0,
            options: {
              accessToken: '',
            },
          },
          pushover: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              accessToken: '',
              userToken: '',
              sound: '',
            },
          },
          webhook: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              webhookUrl: '',
              jsonPayload:
                'IntcbiAgXCJub3RpZmljYXRpb25fdHlwZVwiOiBcInt7bm90aWZpY2F0aW9uX3R5cGV9fVwiLFxuICBcImV2ZW50XCI6IFwie3tldmVudH19XCIsXG4gIFwic3ViamVjdFwiOiBcInt7c3ViamVjdH19XCIsXG4gIFwibWVzc2FnZVwiOiBcInt7bWVzc2FnZX19XCIsXG4gIFwiaW1hZ2VcIjogXCJ7e2ltYWdlfX1cIixcbiAgXCJ7e21lZGlhfX1cIjoge1xuICAgIFwibWVkaWFfdHlwZVwiOiBcInt7bWVkaWFfdHlwZX19XCIsXG4gICAgXCJ0bWRiSWRcIjogXCJ7e21lZGlhX3RtZGJpZH19XCIsXG4gICAgXCJ0dmRiSWRcIjogXCJ7e21lZGlhX3R2ZGJpZH19XCIsXG4gICAgXCJzdGF0dXNcIjogXCJ7e21lZGlhX3N0YXR1c319XCIsXG4gICAgXCJzdGF0dXM0a1wiOiBcInt7bWVkaWFfc3RhdHVzNGt9fVwiXG4gIH0sXG4gIFwie3tyZXF1ZXN0fX1cIjoge1xuICAgIFwicmVxdWVzdF9pZFwiOiBcInt7cmVxdWVzdF9pZH19XCIsXG4gICAgXCJyZXF1ZXN0ZWRCeV9lbWFpbFwiOiBcInt7cmVxdWVzdGVkQnlfZW1haWx9fVwiLFxuICAgIFwicmVxdWVzdGVkQnlfdXNlcm5hbWVcIjogXCJ7e3JlcXVlc3RlZEJ5X3VzZXJuYW1lfX1cIixcbiAgICBcInJlcXVlc3RlZEJ5X2F2YXRhclwiOiBcInt7cmVxdWVzdGVkQnlfYXZhdGFyfX1cIixcbiAgICBcInJlcXVlc3RlZEJ5X3NldHRpbmdzX2Rpc2NvcmRJZFwiOiBcInt7cmVxdWVzdGVkQnlfc2V0dGluZ3NfZGlzY29yZElkfX1cIixcbiAgICBcInJlcXVlc3RlZEJ5X3NldHRpbmdzX3RlbGVncmFtQ2hhdElkXCI6IFwie3tyZXF1ZXN0ZWRCeV9zZXR0aW5nc190ZWxlZ3JhbUNoYXRJZH19XCJcbiAgfSxcbiAgXCJ7e2lzc3VlfX1cIjoge1xuICAgIFwiaXNzdWVfaWRcIjogXCJ7e2lzc3VlX2lkfX1cIixcbiAgICBcImlzc3VlX3R5cGVcIjogXCJ7e2lzc3VlX3R5cGV9fVwiLFxuICAgIFwiaXNzdWVfc3RhdHVzXCI6IFwie3tpc3N1ZV9zdGF0dXN9fVwiLFxuICAgIFwicmVwb3J0ZWRCeV9lbWFpbFwiOiBcInt7cmVwb3J0ZWRCeV9lbWFpbH19XCIsXG4gICAgXCJyZXBvcnRlZEJ5X3VzZXJuYW1lXCI6IFwie3tyZXBvcnRlZEJ5X3VzZXJuYW1lfX1cIixcbiAgICBcInJlcG9ydGVkQnlfYXZhdGFyXCI6IFwie3tyZXBvcnRlZEJ5X2F2YXRhcn19XCIsXG4gICAgXCJyZXBvcnRlZEJ5X3NldHRpbmdzX2Rpc2NvcmRJZFwiOiBcInt7cmVwb3J0ZWRCeV9zZXR0aW5nc19kaXNjb3JkSWR9fVwiLFxuICAgIFwicmVwb3J0ZWRCeV9zZXR0aW5nc190ZWxlZ3JhbUNoYXRJZFwiOiBcInt7cmVwb3J0ZWRCeV9zZXR0aW5nc190ZWxlZ3JhbUNoYXRJZH19XCJcbiAgfSxcbiAgXCJ7e2NvbW1lbnR9fVwiOiB7XG4gICAgXCJjb21tZW50X21lc3NhZ2VcIjogXCJ7e2NvbW1lbnRfbWVzc2FnZX19XCIsXG4gICAgXCJjb21tZW50ZWRCeV9lbWFpbFwiOiBcInt7Y29tbWVudGVkQnlfZW1haWx9fVwiLFxuICAgIFwiY29tbWVudGVkQnlfdXNlcm5hbWVcIjogXCJ7e2NvbW1lbnRlZEJ5X3VzZXJuYW1lfX1cIixcbiAgICBcImNvbW1lbnRlZEJ5X2F2YXRhclwiOiBcInt7Y29tbWVudGVkQnlfYXZhdGFyfX1cIixcbiAgICBcImNvbW1lbnRlZEJ5X3NldHRpbmdzX2Rpc2NvcmRJZFwiOiBcInt7Y29tbWVudGVkQnlfc2V0dGluZ3NfZGlzY29yZElkfX1cIixcbiAgICBcImNvbW1lbnRlZEJ5X3NldHRpbmdzX3RlbGVncmFtQ2hhdElkXCI6IFwie3tjb21tZW50ZWRCeV9zZXR0aW5nc190ZWxlZ3JhbUNoYXRJZH19XCJcbiAgfSxcbiAgXCJ7e2V4dHJhfX1cIjogW11cbn0i',
            },
          },
          webpush: {
            enabled: false,
            embedPoster: true,
            options: {},
          },
          gotify: {
            enabled: false,
            embedPoster: false,
            types: 0,
            options: {
              url: '',
              token: '',
              priority: 0,
              locale: 'en',
            },
          },
          ntfy: {
            enabled: false,
            embedPoster: true,
            types: 0,
            options: {
              url: '',
              topic: '',
              tags: '',
              priority: 3,
              locale: 'en',
            },
          },
        },
      },
      jobs: {
        'plex-recently-added-scan': {
          schedule: '0 */5 * * * *',
        },
        'plex-full-scan': {
          schedule: '0 0 3 * * *',
        },
        'plex-watchlist-sync': {
          schedule: '0 */3 * * * *',
        },
        'plex-watched-sync': {
          schedule: '0 */10 * * * *',
        },
        'plex-refresh-token': {
          schedule: '0 0 5 * * *',
        },
        'radarr-scan': {
          schedule: '0 0 4 * * *',
        },
        'sonarr-scan': {
          schedule: '0 30 4 * * *',
        },
        'lidarr-scan': {
          schedule: '0 45 4 * * *',
        },
        'lazylibrarian-scan': {
          schedule: '0 */30 * * * *',
        },
        'grimmory-scan': {
          schedule: '0 10,40 * * * *',
        },
        'chaptarr-scan': {
          schedule: '0 */15 * * * *',
        },
        'chaptarr-full-scan': {
          schedule: '0 15 3 * * *',
        },
        'availability-sync': {
          schedule: '0 0 5 * * *',
        },
        'download-sync': {
          schedule: '0 * * * * *',
        },
        'download-sync-reset': {
          schedule: '0 0 1 * * *',
        },
        'jellyfin-recently-added-scan': {
          schedule: '0 */5 * * * *',
        },
        'jellyfin-full-scan': {
          schedule: '0 0 3 * * *',
        },
        'jellyfin-watched-sync': {
          schedule: '0 */10 * * * *',
        },
        'image-cache-cleanup': {
          schedule: '0 0 5 * * *',
        },
        'process-blocklisted-tags': {
          schedule: '0 30 1 */7 * *',
        },
        'recently-added-newsletter': {
          schedule: '0 0 9 * * 0',
        },
        'followed-releases': {
          schedule: '0 15 6 * * *',
        },
        'user-access-sync': {
          schedule: '0 */30 * * * *',
        },
        'nobookends-directory': {
          schedule: '0 40 4 * * *',
        },
        'request-not-found': {
          schedule: '0 20 7 * * *',
        },
        'private-books-sync': {
          schedule: '0 */10 * * * *',
        },
      },
      newsletter: {},
      network: {
        csrfProtection: false,
        forceIpv4First: false,
        trustProxy: false,
        proxy: {
          enabled: false,
          hostname: '',
          port: 8080,
          useSsl: false,
          user: '',
          password: '',
          bypassFilter: '',
          bypassLocalAddresses: true,
        },
        dnsCache: {
          enabled: false,
          forceMinTtl: 0,
          forceMaxTtl: -1,
        },
        apiRequestTimeout: 10000,
      },
      migrations: [],
    };
    if (initialSettings) {
      this.data = mergeSettings(this.data, initialSettings);
    }
  }

  get main(): MainSettings {
    return this.data.main;
  }

  set main(data: MainSettings) {
    this.data.main = mergeSettings(this.data.main, data);
  }

  get plex(): PlexSettings {
    return this.data.plex;
  }

  set plex(data: PlexSettings) {
    this.data.plex = mergeSettings(this.data.plex, data);
  }

  get jellyfin(): JellyfinSettings {
    return this.data.jellyfin;
  }

  set jellyfin(data: JellyfinSettings) {
    this.data.jellyfin = mergeSettings(this.data.jellyfin, data);
  }

  get tautulli(): TautulliSettings {
    return this.data.tautulli;
  }

  set tautulli(data: TautulliSettings) {
    this.data.tautulli = mergeSettings(this.data.tautulli, data);
  }

  get tracearr(): TracearrSettings {
    return this.data.tracearr ?? {};
  }

  set tracearr(data: TracearrSettings) {
    this.data.tracearr = data;
  }

  get bazarr(): BazarrSettings {
    return this.data.bazarr;
  }

  set bazarr(data: BazarrSettings) {
    this.data.bazarr = mergeSettings(this.data.bazarr, data);
  }

  get lazylibrarian(): LazyLibrarianSettings {
    return this.data.lazylibrarian;
  }

  set lazylibrarian(data: LazyLibrarianSettings) {
    this.data.lazylibrarian = mergeSettings(this.data.lazylibrarian, data);
  }

  get audiobookshelf(): AudiobookshelfSettings {
    return resolveAudiobookshelfSettings(this.data);
  }

  set audiobookshelf(data: AudiobookshelfSettings) {
    this.data.audiobookshelf = mergeSettings(
      resolveAudiobookshelfSettings(this.data),
      data
    );

    // The block is the only home of these settings from now on
    if (this.data.lazylibrarian) {
      delete this.data.lazylibrarian.audiobookshelfUrl;
      delete this.data.lazylibrarian.audiobookshelfLibraryId;
    }
  }

  get grimmory(): GrimmorySettings {
    return this.data.grimmory ?? {};
  }

  set grimmory(data: GrimmorySettings) {
    this.data.grimmory = mergeSettings(this.data.grimmory ?? {}, data);
  }

  get userAccess(): UserAccessSettings {
    return mergeSettings<UserAccessSettings>(
      {
        audiobookshelf: {},
        kavita: {},
        komga: {},
        grimmory: {},
        emailPasswords: true,
        oidc: { enabled: false, clients: [] },
        plexDefault: defaultPlexDefaultAccess(),
        readingApps: defaultReadingAppChoices(),
        nobookendsDirectory: false,
      },
      this.data.userAccess ?? {}
    );
  }

  set userAccess(data: UserAccessSettings) {
    this.data.userAccess = mergeSettings(this.userAccess, data);
  }

  get oidcLogin(): OidcLoginSettings {
    return {
      ...defaultOidcLoginSettings(),
      ...(this.data.oidcLogin ?? {}),
    };
  }

  set oidcLogin(data: OidcLoginSettings) {
    this.data.oidcLogin = { ...this.oidcLogin, ...data };
  }

  get oidcJwks(): { keys: Record<string, unknown>[] } | undefined {
    return this.data.oidcJwks;
  }

  set oidcJwks(data: { keys: Record<string, unknown>[] } | undefined) {
    this.data.oidcJwks = data;
  }

  get nobookendsSync(): NoBookEndsSyncSettings {
    return this.data.nobookendsSync ?? {};
  }

  set nobookendsSync(data: NoBookEndsSyncSettings) {
    this.data.nobookendsSync = mergeSettings(this.data.nobookendsSync, data);
  }

  get metadataSettings(): MetadataSettings {
    return this.data.metadataSettings;
  }

  set metadataSettings(data: MetadataSettings) {
    this.data.metadataSettings = mergeSettings(
      this.data.metadataSettings,
      data
    );
  }

  get radarr(): RadarrSettings[] {
    return this.data.radarr;
  }

  set radarr(data: RadarrSettings[]) {
    this.data.radarr = data;
  }

  get sonarr(): SonarrSettings[] {
    return this.data.sonarr;
  }

  set sonarr(data: SonarrSettings[]) {
    this.data.sonarr = data;
  }

  get lidarr(): LidarrSettings[] {
    return this.data.lidarr;
  }

  set lidarr(data: LidarrSettings[]) {
    this.data.lidarr = data;
  }

  get chaptarr(): ChaptarrSettings[] {
    return this.data.chaptarr;
  }

  set chaptarr(data: ChaptarrSettings[]) {
    this.data.chaptarr = data;
  }

  /**
   * The service book requests are sent to: the one picked in the settings
   * when it is configured, otherwise Chaptarr when it is configured, then
   * LazyLibrarian
   */
  get bookService(): BookService | undefined {
    return resolveBookService(this.data);
  }

  get public(): PublicSettings {
    return this.data.public;
  }

  set public(data: PublicSettings) {
    this.data.public = mergeSettings(this.data.public, data);
  }

  get fullPublicSettings(): FullPublicSettings {
    return {
      ...this.data.public,
      applicationTitle: this.data.main.applicationTitle,
      applicationUrl: this.data.main.applicationUrl,
      applicationLogoVersion: this.data.main.applicationLogoVersion ?? '',
      accentColor: this.data.main.accentColor || DEFAULT_ACCENT_COLOR,
      hideAvailable: this.data.main.hideAvailable,
      hideBlocklisted: this.data.main.hideBlocklisted,
      hideRequested: this.data.main.hideRequested,
      localLogin: this.data.main.localLogin,
      mediaServerLogin: this.data.main.mediaServerLogin,
      oidcLogin: isOidcLoginReady(this.oidcLogin)
        ? {
            buttonLabel: this.oidcLogin.buttonLabel,
            hideLocalLogin: this.oidcLogin.hideLocalLogin,
          }
        : undefined,
      jellyfinExternalHost: this.data.jellyfin.externalHostname,
      jellyfinForgotPasswordUrl: this.data.jellyfin.jellyfinForgotPasswordUrl,
      movie4kEnabled: !!getDefaultRadarr(this.data.radarr, true),
      series4kEnabled: this.data.sonarr.some(
        (sonarr) => sonarr.is4k && sonarr.isDefault
      ),
      booksEnabled: !!this.bookService,
      bookService: this.bookService,
      discoverRegion: this.data.main.discoverRegion,
      streamingRegion: this.data.main.streamingRegion,
      blockedWatchProviders: this.data.main.blockedWatchProviders,
      blockedGenres:
        normalizeBlockedGenres(this.data.main.blockedGenres ?? {}) ??
        emptyBlockedGenres(),
      musicEnabled: this.data.lidarr.length > 0,
      subtitlesEnabled: !!(
        this.data.bazarr?.hostname &&
        this.data.bazarr?.port &&
        this.data.bazarr?.apiKey
      ),
      audiobookshelfEnabled: !!this.audiobookshelf.url,
      readingAppsEnabled: USER_ACCESS_APPS.some((app) => {
        const connection = this.userAccess[app];
        // Audiobookshelf is often only linked for book links, unless the
        // admin removed it from the apps
        const url =
          connection.url ||
          (app === 'audiobookshelf' && !connection.removed
            ? this.audiobookshelf.url
            : undefined);

        return (
          !!url &&
          (!!connection.apiKey ||
            (!!connection.username && !!connection.password))
        );
      }),
      originalLanguage: this.data.main.originalLanguage,
      mediaServerType: this.main.mediaServerType,
      partialRequestsEnabled: this.data.main.partialRequestsEnabled,
      allowCurrentSeasonRequests:
        this.data.main.allowCurrentSeasonRequests ?? false,
      hideUnrequestable: this.data.main.hideUnrequestable ?? false,
      selfRemoval: this.data.main.selfRemoval ?? false,
      requestNotFoundEnabled: !!this.data.main.requestNotFound?.enabled,
      defaultBookFormat: this.data.main.defaultBookFormat ?? 'both',
      bookLanguage: getEffectiveBookLanguage(
        undefined,
        this.data.main.bookLanguage
      ),
      audiobookVersions: getAudiobookVersionsMode(
        this.bookService,
        this.data.main.audiobookVersions
      ),
      privateBookRequests: normalizePrivateBooksSettings(
        this.data.main.privateBooks
      ).requesterChoice,
      enableSpecialEpisodes: this.data.main.enableSpecialEpisodes,
      cacheImages: this.data.main.cacheImages,
      vapidPublic: this.vapidPublic,
      enablePushRegistration: this.data.notifications.agents.webpush.enabled,
      locale: this.data.main.locale,
      emailEnabled: this.data.notifications.agents.email.enabled,
      userEmailRequired:
        this.data.notifications.agents.email.options.userEmailRequired,
      newPlexLogin: this.data.main.newPlexLogin,
      youtubeUrl: this.data.main.youtubeUrl,
      versionCheck: this.data.main.versionCheck,
      plexClientIdentifier: this.data.clientId,
    };
  }

  get notifications(): NotificationSettings {
    return this.data.notifications;
  }

  set notifications(data: NotificationSettings) {
    this.data.notifications = mergeSettings(this.data.notifications, data);
  }

  get jobs(): Record<JobId, JobSettings> {
    return this.data.jobs;
  }

  set jobs(data: Record<JobId, JobSettings>) {
    this.data.jobs = mergeSettings(this.data.jobs, data);
  }

  get newsletter(): NewsletterSettings {
    return this.data.newsletter;
  }

  set newsletter(data: NewsletterSettings) {
    this.data.newsletter = mergeSettings(this.data.newsletter, data);
  }

  get network(): NetworkSettings {
    return this.data.network;
  }

  set network(data: NetworkSettings) {
    this.data.network = mergeSettings(this.data.network, data);
  }

  get migrations(): string[] {
    return this.data.migrations;
  }

  set migrations(data: string[]) {
    this.data.migrations = data;
  }

  get clientId(): string {
    return this.data.clientId;
  }

  get sessionSecret(): string {
    return this.data.sessionSecret!;
  }

  /**
   * Made once and kept with the other secrets. Settings loaded without one,
   * as in tests, get one that is saved with the next save.
   */
  get appKeySecret(): string {
    if (!this.data.appKeySecret) {
      this.data.appKeySecret = randomBytes(32).toString('hex');
    }
    return this.data.appKeySecret;
  }

  get vapidPublic(): string {
    return this.data.vapidPublic;
  }

  get vapidPrivate(): string {
    return this.data.vapidPrivate;
  }

  public async regenerateApiKey(): Promise<MainSettings> {
    this.main.apiKey = this.generateApiKey();
    await this.save();
    return this.main;
  }

  private generateApiKey(): string {
    if (process.env.API_KEY) {
      return process.env.API_KEY;
    } else {
      return Buffer.from(`${Date.now()}${randomUUID()}`).toString('base64');
    }
  }

  /**
   * Settings Load
   *
   * This will load settings from file unless an optional argument of the object structure
   * is passed in.
   * @param overrideSettings If passed in, will override all existing settings with these
   * @param raw If true, will load the settings without running migrations or generating missing
   * values
   */
  public async load(
    overrideSettings?: AllSettings,
    raw = false
  ): Promise<Settings> {
    if (overrideSettings) {
      this.data = overrideSettings;
      return this;
    }

    let data;
    try {
      data = await fs.readFile(SETTINGS_PATH, 'utf-8');
    } catch {
      await this.save();
    }

    let change = false;
    if (data && !raw) {
      const parsedJson = JSON.parse(data);
      const migratedData = await runMigrations(parsedJson, SETTINGS_PATH);
      const merged = mergeSettings(this.data, migratedData);

      if (JSON.stringify(merged) !== JSON.stringify(migratedData)) {
        change = true;
      }

      this.data = merged;
    } else if (data) {
      this.data = JSON.parse(data);
    }

    // generate keys and ids if it's missing
    if (!this.data.main.apiKey) {
      this.data.main.apiKey = this.generateApiKey();
      change = true;
    } else if (process.env.API_KEY) {
      if (this.main.apiKey != process.env.API_KEY) {
        this.main.apiKey = process.env.API_KEY;
      }
    }
    if (!this.data.clientId) {
      this.data.clientId = randomUUID();
      change = true;
    }
    if (!this.data.sessionSecret) {
      this.data.sessionSecret = randomBytes(32).toString('hex');
      change = true;
    }
    if (!this.data.appKeySecret) {
      this.data.appKeySecret = randomBytes(32).toString('hex');
      change = true;
    }
    if (!this.data.vapidPublic || !this.data.vapidPrivate) {
      const vapidKeys = webpush.generateVAPIDKeys();
      this.data.vapidPrivate = vapidKeys.privateKey;
      this.data.vapidPublic = vapidKeys.publicKey;
      change = true;
    }
    if (change) {
      await this.save();
    }

    return this;
  }

  public async save(): Promise<void> {
    const savePromise = this.saveLock.then(async () => {
      const tmp = SETTINGS_PATH + '.tmp';
      await fs.writeFile(tmp, JSON.stringify(this.data, undefined, ' '));
      await fs.rename(tmp, SETTINGS_PATH);
    });

    this.saveLock = savePromise.catch(() => {
      // Keep the chain alive so future saves aren't blocked by past failures
    });

    return savePromise;
  }
}

let settings: Settings | undefined;

export const getSettings = (initialSettings?: AllSettings): Settings => {
  if (!settings) {
    settings = new Settings(initialSettings);
  }

  return settings;
};

export default Settings;
