import LidarrAPI from '@server/api/servarr/lidarr';
import {
  addLidarrServer,
  removeServiceServer,
} from '@server/lib/serviceSettings';
import type { LidarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { Router } from 'express';

const lidarrRoutes = Router();

lidarrRoutes.get('/', (_req, res) => {
  const settings = getSettings();

  res.status(200).json(settings.lidarr);
});

lidarrRoutes.post('/', async (req, res) => {
  const newLidarr = await addLidarrServer(req.body as LidarrSettings);

  return res.status(201).json(newLidarr);
});

lidarrRoutes.post('/test', async (req, res, next) => {
  try {
    const lidarr = new LidarrAPI({
      apiKey: req.body.apiKey,
      url: LidarrAPI.buildUrl(req.body, '/api/v1'),
    });

    const urlBase = await lidarr
      .getSystemStatus()
      .then((value) => value.urlBase);
    const profiles = await lidarr.getProfiles();
    const metadataProfiles = await lidarr.getMetadataProfiles();
    const folders = await lidarr.getRootFolders();
    const tags = await lidarr.getTags();

    return res.status(200).json({
      profiles,
      metadataProfiles,
      rootFolders: folders.map((folder) => ({
        id: folder.id,
        path: folder.path,
      })),
      tags,
      urlBase,
    });
  } catch (e) {
    logger.error('Failed to test Lidarr', {
      label: 'Lidarr',
      message: e.message,
    });

    next({ status: 500, message: 'Failed to connect to Lidarr' });
  }
});

lidarrRoutes.put<{ id: string }>('/:id', async (req, res) => {
  const settings = getSettings();

  const lidarrIndex = settings.lidarr.findIndex(
    (r) => r.id === Number(req.params.id)
  );

  if (lidarrIndex === -1) {
    return res
      .status(404)
      .json({ status: '404', message: 'Settings instance not found' });
  }

  // If we are setting this as the default, clear any previous defaults first
  if (req.body.isDefault) {
    settings.lidarr.forEach((lidarrInstance) => {
      lidarrInstance.isDefault = false;
    });
  }

  settings.lidarr[lidarrIndex] = {
    ...req.body,
    id: Number(req.params.id),
  } as LidarrSettings;
  await settings.save();

  return res.status(200).json(settings.lidarr[lidarrIndex]);
});

lidarrRoutes.delete<{ id: string }>('/:id', async (req, res) => {
  const removed = await removeServiceServer('lidarr', Number(req.params.id));

  if (!removed) {
    return res
      .status(404)
      .json({ status: '404', message: 'Settings instance not found' });
  }

  return res.status(200).json(removed);
});

export default lidarrRoutes;
