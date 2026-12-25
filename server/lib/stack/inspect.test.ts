import {
  ArrReadError,
  inspectArr,
  inspectProwlarr,
} from '@server/lib/stack/inspect';
import {
  guessIs4k,
  suggestProfile,
  suggestRootFolder,
} from '@server/lib/stack/suggest';
import { startFakeArr } from '@server/test/fakeStack';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

describe('inspection', () => {
  it('reads Sonarr and excludes passwords', async () => {
    const server = await startFakeArr({
      app: 'Sonarr',
      apiVersion: 'v3',
      apiKey: 'key',
      rootFolders: [
        { id: 1, path: '/tv', freeSpace: 10 },
        { id: 2, path: '/tv2', freeSpace: 20 },
      ],
      qualityProfiles: [
        { id: 1, name: 'Any' },
        { id: 2, name: 'HD-1080p' },
        { id: 3, name: 'Ultra-HD' },
      ],
      tags: [{ id: 1, label: 'tag' }],
      downloadClients: [
        {
          id: 1,
          name: 'NZBGet',
          enable: true,
          protocol: 'usenet',
          implementation: 'Nzbget',
          removeFailedDownloads: true,
          removeCompletedDownloads: false,
          fields: [
            { name: 'host', value: 'localhost' },
            { name: 'port', value: 6789 },
            { name: 'useSsl', value: true },
            { name: 'username', value: 'user' },
            { name: 'password', value: 'secret' },
          ],
        },
        {
          id: 2,
          name: 'torrent',
          enable: false,
          protocol: 'torrent',
          implementation: 'Torrent',
          removeFailedDownloads: false,
          removeCompletedDownloads: true,
        },
      ],
      downloadConfig: {
        enableCompletedDownloadHandling: true,
        autoRedownloadFailed: true,
        autoRedownloadFailedFromInteractiveSearch: false,
      },
      health: [{ source: 'Test', type: 'warning', message: 'warning' }],
    });
    try {
      const result = await inspectArr({
        kind: 'sonarr',
        apiVersion: 'v3',
        url: server.url,
        apiKey: 'key',
      });
      assert.deepEqual(result, {
        kind: 'sonarr',
        appName: 'Sonarr',
        instanceName: 'Sonarr',
        version: '4.0.0.0',
        urlBase: '',
        authentication: 'forms',
        rootFolders: [
          { id: 1, path: '/tv', accessible: true, freeSpace: 10 },
          { id: 2, path: '/tv2', accessible: true, freeSpace: 20 },
        ],
        qualityProfiles: [
          { id: 1, name: 'Any' },
          { id: 2, name: 'HD-1080p' },
          { id: 3, name: 'Ultra-HD' },
        ],
        metadataProfiles: undefined,
        tags: [{ id: 1, label: 'tag' }],
        downloadClients: [
          {
            id: 1,
            name: 'NZBGet',
            enabled: true,
            protocol: 'usenet',
            implementation: 'Nzbget',
            removeFailedDownloads: true,
            removeCompletedDownloads: false,
            host: 'localhost',
            port: 6789,
            useSsl: true,
            urlBase: undefined,
            username: 'user',
          },
          {
            id: 2,
            name: 'torrent',
            enabled: false,
            protocol: 'torrent',
            implementation: 'Torrent',
            removeFailedDownloads: false,
            removeCompletedDownloads: true,
            host: undefined,
            port: undefined,
            useSsl: false,
            urlBase: undefined,
            username: undefined,
          },
        ],
        downloadConfig: {
          completedDownloadHandling: true,
          autoRedownloadFailed: true,
          autoRedownloadFailedFromInteractiveSearch: false,
        },
        health: [{ source: 'Test', type: 'warning', message: 'warning' }],
        suggested: {
          is4k: false,
          rootFolder: '/tv2',
          profileId: 2,
          profileName: 'HD-1080p',
          metadataProfileId: undefined,
          metadataProfileName: undefined,
          audiobookProfileId: undefined,
          audiobookProfileName: undefined,
        },
      });
      assert.ok(!JSON.stringify(result).includes('secret'));
      assert.ok(!JSON.stringify(result).includes('password'));
    } finally {
      await server.close();
    }
  });
  it('reads metadata and URL bases', async () => {
    const server = await startFakeArr({
      app: 'Lidarr',
      apiVersion: 'v1',
      apiKey: 'key',
      urlBase: '/music',
      metadataProfiles: [{ id: 7, name: 'Standard' }],
    });
    try {
      const result = await inspectArr({
        kind: 'lidarr',
        apiVersion: 'v1',
        url: `${server.url}/music`,
        apiKey: 'key',
      });
      assert.deepEqual(result.metadataProfiles, [{ id: 7, name: 'Standard' }]);
      assert.equal(result.suggested.metadataProfileName, 'Standard');
      assert.equal(result.suggested.metadataProfileId, 7);
      assert.equal(result.urlBase, '/music');
    } finally {
      await server.close();
    }
  });
  it('reports unauthorized and unreachable', async () => {
    const server = await startFakeArr({
      app: 'Sonarr',
      apiVersion: 'v3',
      apiKey: 'key',
    });
    const connection = {
      kind: 'sonarr',
      apiVersion: 'v3',
      url: server.url,
      apiKey: 'wrong',
    } as const;
    try {
      await assert.rejects(
        inspectArr(connection),
        (error: unknown) =>
          error instanceof ArrReadError && error.reason === 'unauthorized'
      );
    } finally {
      await server.close();
    }
    await assert.rejects(
      inspectArr(connection),
      (error: unknown) =>
        error instanceof ArrReadError && error.reason === 'unreachable'
    );
  });
  it('reads Prowlarr applications and indexers', async () => {
    const fields = [
      { name: 'baseUrl', value: 'http://127.0.0.1:8989' },
      { name: 'prowlarrUrl', value: 'http://127.0.0.1:9696' },
      { name: 'apiKey', value: 'secret' },
    ];
    const server = await startFakeArr({
      app: 'Prowlarr',
      apiVersion: 'v1',
      apiKey: 'key',
      applications: [
        {
          id: 1,
          name: 'Sonarr',
          implementation: 'Sonarr',
          syncLevel: 'fullSync',
          fields,
        },
        {
          id: 2,
          name: 'Radarr',
          implementation: 'Radarr',
          syncLevel: 'addOnly',
          fields,
        },
      ],
      indexers: [
        { id: 1, name: 'a', enable: true },
        { id: 2, name: 'b', enable: true },
        { id: 3, name: 'c', enable: false },
      ],
    });
    try {
      const result = await inspectProwlarr({ url: server.url, apiKey: 'key' });
      assert.deepEqual(result.applications, [
        {
          id: 1,
          name: 'Sonarr',
          implementation: 'Sonarr',
          syncLevel: 'fullSync',
          baseUrl: fields[0].value,
          prowlarrUrl: fields[1].value,
        },
        {
          id: 2,
          name: 'Radarr',
          implementation: 'Radarr',
          syncLevel: 'addOnly',
          baseUrl: fields[0].value,
          prowlarrUrl: fields[1].value,
        },
      ]);
      assert.deepEqual(result.indexers, { total: 3, enabled: 2 });
      assert.ok(!JSON.stringify(result).includes('secret'));
    } finally {
      await server.close();
    }
  });
  it('suggests folders and profiles', () => {
    assert.equal(guessIs4k('Sonarr 4K', []), true);
    assert.equal(guessIs4k('Sonarr', [{ path: '/movies/4K' }]), true);
    assert.equal(guessIs4k('Sonarr', [{ path: '/tv' }]), false);
    const folders = [
      { id: 1, path: '/a', accessible: true, freeSpace: 1 },
      { id: 2, path: '/b', accessible: true, freeSpace: 2 },
      { id: 3, path: '/c', accessible: false, freeSpace: 100 },
    ];
    assert.equal(suggestRootFolder([folders[0]]), '/a');
    assert.equal(suggestRootFolder(folders), '/b');
    assert.equal(suggestRootFolder([]), undefined);
    const profiles = ['Other', 'HD-1080p', 'Ultra-HD', 'Any', 'eBook'].map(
      (name, id) => ({ id, name })
    );
    for (const kind of ['sonarr', 'radarr'] as const) {
      assert.equal(suggestProfile(kind, profiles)?.name, 'HD-1080p');
      assert.equal(suggestProfile(kind, profiles, true)?.name, 'Ultra-HD');
    }
    assert.equal(suggestProfile('lidarr', profiles)?.name, 'Any');
    assert.equal(suggestProfile('readarr', profiles)?.name, 'eBook');
    assert.equal(suggestProfile('sonarr', [profiles[0]])?.name, 'Other');
    assert.equal(suggestProfile('sonarr', []), undefined);
  });
});
