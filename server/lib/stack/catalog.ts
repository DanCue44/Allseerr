import type { StackAppKind } from '@server/lib/stack/apps';

/**
 * The apps Allseerr can install. The installer is written from this list and
 * nothing else: what is not in here cannot be installed, whatever is sent to
 * the server. This file has no side effects, so the page can use it too.
 */

export type InstallKind = Extract<
  StackAppKind,
  'radarr' | 'sonarr' | 'lidarr' | 'talearr' | 'prowlarr' | 'nzbget'
>;

/**
 * `unraid`: normal apps on Unraid's Docker page, made from a template.
 * `docker`: any other Linux server with Docker, from a compose file.
 */
export type InstallPlatform = 'unraid' | 'docker';

export interface InstallableApp {
  kind: InstallKind;
  label: string;
  /** What it lets people request; none for the apps that work behind it */
  requests?: 'movies' | 'series' | 'music' | 'books';
  /** The port it listens on, inside its container and by default outside */
  port: number;
  unraid: {
    /** The container's name */
    name: string;
    image: string;
    /** Its settings folder inside appdata */
    folder: string;
    umask: string;
    category: string;
    project: string;
    /** The original template, so Unraid keeps the rest of it up to date */
    templateUrl: string;
    icon: string;
    extraParams: string;
    /** Where its settings file is in that folder, when not at the top */
    settingsFile?: string;
    /**
     * Settings the app reads when it first starts, changed beforehand: what
     * it comes with would leave folders of its own among the media.
     */
    changedSettings?: {
      file: string;
      /** The one it comes with, inside the image */
      from: string;
      values: Record<string, string>;
    };
  };
  docker: { name: string; image: string };
  /** Whether it starts from a `config.xml` with its key in it */
  hasFirstSettings: boolean;
  /** Its folders below the media folder */
  mediaFolders: string[];
  /** What its downloads are filed under in the download app */
  category?: string;
  overview: string;
}

const BINHEX = 'https://raw.githubusercontent.com/binhex/templates/main/unraid';

const binhex = (
  app: string,
  category: string
): Omit<InstallableApp['unraid'], 'project'> => ({
  name: `binhex-${app}`,
  image: `ghcr.io/binhex/arch-${app}`,
  folder: `binhex-${app}`,
  umask: '000',
  category,
  templateUrl: `${BINHEX}/binhex/templates/${app}.xml`,
  icon: `${BINHEX}/binhex/images/${app}-icon.png`,
  extraParams: '--restart=unless-stopped',
});

const linuxserver = (app: string): InstallableApp['docker'] => ({
  name: app,
  image: `lscr.io/linuxserver/${app}:latest`,
});

/**
 * In the order they are installed in: what the others are linked to comes
 * first.
 */
export const INSTALLABLE_APPS: InstallableApp[] = [
  {
    kind: 'prowlarr',
    label: 'Prowlarr',
    port: 9696,
    unraid: {
      ...binhex('prowlarr', 'Downloaders:'),
      settingsFile: 'prowlarr/config.xml',
      project: 'https://github.com/Prowlarr/Prowlarr',
    },
    docker: linuxserver('prowlarr'),
    hasFirstSettings: true,
    mediaFolders: [],
    overview: 'Keeps your indexers in one place and hands them to every app.',
  },
  {
    kind: 'nzbget',
    label: 'NZBGet',
    port: 6789,
    unraid: {
      ...binhex('nzbget', 'Downloaders:'),
      changedSettings: {
        file: 'nzbget.conf',
        from: '/usr/local/share/nzbget/nzbget.conf',
        values: {
          MainDir: '/config',
          DestDir: '/data/usenet/complete',
          InterDir: '/data/usenet/incomplete',
        },
      },
      project: 'https://github.com/nzbgetcom/nzbget',
    },
    docker: linuxserver('nzbget'),
    hasFirstSettings: false,
    mediaFolders: ['usenet/incomplete', 'usenet/complete'],
    overview: 'Does the downloading, from usenet.',
  },
  {
    kind: 'radarr',
    label: 'Radarr',
    requests: 'movies',
    port: 7878,
    unraid: {
      ...binhex('radarr', 'MediaApp:Video Downloaders:'),
      project: 'https://github.com/Radarr/Radarr',
    },
    docker: linuxserver('radarr'),
    hasFirstSettings: true,
    mediaFolders: ['media/movies'],
    category: 'movies',
    overview: 'Finds and organizes movies.',
  },
  {
    kind: 'sonarr',
    label: 'Sonarr',
    requests: 'series',
    port: 8989,
    unraid: {
      ...binhex('sonarr', 'MediaApp:Video Downloaders:'),
      project: 'https://github.com/Sonarr/Sonarr',
    },
    docker: linuxserver('sonarr'),
    hasFirstSettings: true,
    mediaFolders: ['media/tv'],
    category: 'tv',
    overview: 'Finds and organizes series.',
  },
  {
    kind: 'lidarr',
    label: 'Lidarr',
    requests: 'music',
    port: 8686,
    unraid: {
      ...binhex('lidarr', 'MediaApp:Music Downloaders:'),
      project: 'https://github.com/Lidarr/Lidarr',
    },
    docker: linuxserver('lidarr'),
    hasFirstSettings: true,
    mediaFolders: ['media/music'],
    category: 'music',
    overview: 'Finds and organizes music.',
  },
  {
    kind: 'talearr',
    label: 'Talearr',
    requests: 'books',
    port: 8789,
    unraid: {
      name: 'Talearr',
      image: 'ghcr.io/dancue44/talearr:latest',
      folder: 'talearr',
      umask: '002',
      category: 'MediaApp:Books Downloaders:',
      project: 'https://github.com/DanCue44/Talearr',
      templateUrl:
        'https://raw.githubusercontent.com/DanCue44/Talearr/main/unraid/talearr.xml',
      icon: 'https://raw.githubusercontent.com/DanCue44/Talearr/main/Logo/talearr.png',
      extraParams: '--restart=unless-stopped',
    },
    docker: { name: 'talearr', image: 'ghcr.io/dancue44/talearr:latest' },
    hasFirstSettings: true,
    mediaFolders: ['media/books', 'media/audiobooks'],
    category: 'books',
    overview: 'Finds and organizes books and audiobooks.',
  },
];

export const installableApp = (kind: InstallKind): InstallableApp | undefined =>
  INSTALLABLE_APPS.find((app) => app.kind === kind);

export const isInstallKind = (kind: unknown): kind is InstallKind =>
  INSTALLABLE_APPS.some((app) => app.kind === kind);

/**
 * What these apps need below the media folder, the media ones first. The
 * downloader only makes its folder for a category with the first download, and
 * until then the other apps would report it as missing.
 */
export const foldersFor = (apps: InstallableApp[]): string[] => {
  const downloader = apps.some(({ kind }) => kind === 'nzbget');
  return [
    ...new Set([
      ...[...apps]
        .sort((a, b) => Number(!a.requests) - Number(!b.requests))
        .flatMap((app) => app.mediaFolders),
      ...(downloader
        ? apps.flatMap(({ category }) =>
            category ? [`usenet/complete/${category}`] : []
          )
        : []),
    ]),
  ];
};
