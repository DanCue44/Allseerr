/**
 * The apps the "Connect your stack" flow knows how to find: what they are
 * called, where they usually listen and how their API is versioned.
 */

export type StackAppKind =
  | 'sonarr'
  | 'radarr'
  | 'lidarr'
  | 'prowlarr'
  | 'talearr'
  | 'chaptarr'
  | 'readarr'
  | 'nzbget'
  | 'sabnzbd'
  | 'cleanuparr';

export type StackAppFamily = 'servarr' | 'nzbget' | 'sabnzbd' | 'cleanuparr';

/** The list in Allseerr's settings an app of this kind is saved in */
export type StackSettingsKey = 'radarr' | 'sonarr' | 'lidarr' | 'chaptarr';

export interface StackAppDefinition {
  kind: StackAppKind;
  label: string;
  family: StackAppFamily;
  /** The port the app listens on unless it was changed */
  port: number;
  /** Servarr apps only */
  apiVersion?: 'v1' | 'v3';
  /**
   * Container names tried on the Docker network, in lower case. Host names
   * are not case sensitive, so "Sonarr" (Unraid's style) is the same lookup.
   */
  names: string[];
  settingsKey?: StackSettingsKey;
}

export const STACK_APPS: StackAppDefinition[] = [
  {
    kind: 'sonarr',
    label: 'Sonarr',
    family: 'servarr',
    port: 8989,
    apiVersion: 'v3',
    names: ['sonarr', 'binhex-sonarr'],
    settingsKey: 'sonarr',
  },
  {
    kind: 'radarr',
    label: 'Radarr',
    family: 'servarr',
    port: 7878,
    apiVersion: 'v3',
    names: ['radarr', 'binhex-radarr'],
    settingsKey: 'radarr',
  },
  {
    kind: 'lidarr',
    label: 'Lidarr',
    family: 'servarr',
    port: 8686,
    apiVersion: 'v1',
    names: ['lidarr', 'binhex-lidarr'],
    settingsKey: 'lidarr',
  },
  {
    kind: 'prowlarr',
    label: 'Prowlarr',
    family: 'servarr',
    port: 9696,
    apiVersion: 'v1',
    names: ['prowlarr', 'binhex-prowlarr'],
  },
  {
    kind: 'talearr',
    label: 'Talearr',
    family: 'servarr',
    port: 8789,
    apiVersion: 'v1',
    names: ['talearr'],
    settingsKey: 'chaptarr',
  },
  {
    kind: 'chaptarr',
    label: 'Chaptarr',
    family: 'servarr',
    port: 8789,
    apiVersion: 'v1',
    names: ['chaptarr'],
    settingsKey: 'chaptarr',
  },
  {
    kind: 'readarr',
    label: 'Readarr',
    family: 'servarr',
    port: 8787,
    apiVersion: 'v1',
    names: ['readarr', 'binhex-readarr'],
    settingsKey: 'chaptarr',
  },
  {
    kind: 'nzbget',
    label: 'NZBGet',
    family: 'nzbget',
    port: 6789,
    names: ['nzbget', 'binhex-nzbget', 'nzbgetvpn', 'binhex-nzbgetvpn'],
  },
  {
    kind: 'sabnzbd',
    label: 'SABnzbd',
    family: 'sabnzbd',
    port: 8080,
    names: ['sabnzbd', 'binhex-sabnzbd', 'sabnzbdvpn', 'binhex-sabnzbdvpn'],
  },
  {
    kind: 'cleanuparr',
    label: 'Cleanuparr',
    family: 'cleanuparr',
    port: 11011,
    names: ['cleanuparr'],
  },
];

export const stackApp = (
  kind: StackAppKind,
  catalog: StackAppDefinition[] = STACK_APPS
): StackAppDefinition | undefined => catalog.find((app) => app.kind === kind);

/**
 * The kind of a Servarr app from the name it gives itself, in its login page
 * title or its system status
 */
export const servarrKindFromName = (
  name: string | undefined
): StackAppKind | undefined => {
  switch ((name ?? '').trim().toLowerCase()) {
    case 'sonarr':
      return 'sonarr';
    case 'radarr':
      return 'radarr';
    case 'lidarr':
      return 'lidarr';
    case 'prowlarr':
      return 'prowlarr';
    case 'talearr':
      return 'talearr';
    case 'chaptarr':
      return 'chaptarr';
    case 'readarr':
      return 'readarr';
    default:
      return undefined;
  }
};

/**
 * The kind of a Servarr app from its system status. Talearr keeps Chaptarr's
 * app name for the apps that talk to Chaptarr, and always has its own name
 * in its instance name.
 */
export const servarrKindFromStatus = (
  appName: string | undefined,
  instanceName: string | undefined
): StackAppKind | undefined => {
  const kind = servarrKindFromName(appName);
  return kind === 'chaptarr' && /talearr/i.test(instanceName ?? '')
    ? 'talearr'
    : kind;
};
