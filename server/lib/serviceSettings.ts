import { startChaptarrFullScan } from '@server/lib/scanners/chaptarr';
import type {
  ChaptarrSettings,
  LidarrSettings,
  RadarrSettings,
  SonarrSettings,
} from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';

/**
 * Adding and removing the servers of Settings > Services. The settings
 * routes and the "Connect your stack" flow both save through here, so a
 * server the flow connects is exactly what the Add Server dialog saves.
 */

const nextId = (servers: { id: number }[]): number => {
  const last = servers[servers.length - 1];
  return last ? last.id + 1 : 0;
};

export const addRadarrServer = async (
  server: RadarrSettings
): Promise<RadarrSettings> => {
  const settings = getSettings();
  server.id = nextId(settings.radarr);

  // If we are setting this as the default, clear any previous defaults for the same type first
  // ex: if is4k is true, it will only remove defaults for other servers that have is4k set to true
  // and are the default
  if (server.isDefault) {
    settings.radarr
      .filter((radarrInstance) => radarrInstance.is4k === server.is4k)
      .forEach((radarrInstance) => {
        radarrInstance.isDefault = false;
      });
  }

  settings.radarr = [...settings.radarr, server];
  await settings.save();

  return server;
};

export const addSonarrServer = async (
  server: SonarrSettings
): Promise<SonarrSettings> => {
  const settings = getSettings();
  server.id = nextId(settings.sonarr);

  // If we are setting this as the default, clear any previous defaults for the same type first
  // ex: if is4k is true, it will only remove defaults for other servers that have is4k set to true
  // and are the default
  if (server.isDefault) {
    settings.sonarr
      .filter((sonarrInstance) => sonarrInstance.is4k === server.is4k)
      .forEach((sonarrInstance) => {
        sonarrInstance.isDefault = false;
      });
  }

  settings.sonarr = [...settings.sonarr, server];
  await settings.save();

  return server;
};

export const addLidarrServer = async (
  server: LidarrSettings
): Promise<LidarrSettings> => {
  const settings = getSettings();
  server.id = nextId(settings.lidarr);

  // If we are setting this as the default, clear any previous defaults first
  if (server.isDefault) {
    settings.lidarr.forEach((lidarrInstance) => {
      lidarrInstance.isDefault = false;
    });
  }

  settings.lidarr = [...settings.lidarr, server];
  await settings.save();

  return server;
};

export const addChaptarrServer = async (
  server: ChaptarrSettings
): Promise<ChaptarrSettings> => {
  const settings = getSettings();
  server.id = nextId(settings.chaptarr);

  // If we are setting this as the default, clear any previous defaults first
  if (server.isDefault) {
    settings.chaptarr.forEach((chaptarrInstance) => {
      chaptarrInstance.isDefault = false;
    });
  }

  settings.chaptarr = [...settings.chaptarr, server];
  await settings.save();

  // Brings the library in now instead of at the nightly scan
  if (server.syncEnabled) {
    startChaptarrFullScan('a server was added');
  }

  return server;
};

export type ServiceListKey = 'radarr' | 'sonarr' | 'lidarr' | 'chaptarr';

/** Takes a server out of its list. Undefined when there is none with that id. */
export const removeServiceServer = async <K extends ServiceListKey>(
  service: K,
  id: number
): Promise<ReturnType<typeof getSettings>[K][number] | undefined> => {
  const settings = getSettings();
  const servers = settings[service] as { id: number }[];
  const index = servers.findIndex((server) => server.id === id);

  if (index === -1) {
    return undefined;
  }

  const removed = servers.splice(index, 1);
  await settings.save();

  return removed[0] as ReturnType<typeof getSettings>[K][number];
};
