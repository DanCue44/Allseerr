import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

import { LIBRARY_TIMEOUT_MS } from '@server/api/servarr/base';
import type { LidarrAlbum, LidarrArtist } from '@server/api/servarr/lidarr';
import LidarrAPI from '@server/api/servarr/lidarr';
import { getSettings } from '@server/lib/settings';

const ALBUM_MBID = '1dc4c347-a1db-32aa-b14f-bc9cc507b843';

const fakeAlbum = (overrides: Partial<LidarrAlbum> = {}): LidarrAlbum => ({
  id: 42,
  mbId: ALBUM_MBID,
  title: 'OK Computer',
  monitored: true,
  artistId: 7,
  foreignAlbumId: ALBUM_MBID,
  titleSlug: 'ok-computer',
  profileId: 1,
  duration: 0,
  albumType: 'Album',
  ...overrides,
});

/**
 * A Lidarr client whose HTTP calls are recorded and answered from the given
 * albums of the artist
 */
const createApi = (artistAlbums: LidarrAlbum[]) => {
  const lidarr = new LidarrAPI({
    url: 'http://localhost:8686/api/v1',
    apiKey: 'test-key',
  });
  const calls: { method: string; url: string; data?: unknown }[] = [];
  const http = (lidarr as unknown as { axios: Record<string, unknown> }).axios;

  http.get = async (url: string, config?: { params?: unknown }) => {
    calls.push({ method: 'get', url, data: config?.params });
    if (url === '/trackfile') {
      return {
        data: [
          { id: 501, albumId: 42 },
          { id: 502, albumId: 42 },
        ],
      };
    }
    if (url === '/album') {
      return { data: artistAlbums };
    }
    return { data: {} };
  };
  http.delete = async (
    url: string,
    config?: { params?: unknown; data?: unknown }
  ) => {
    calls.push({
      method: 'delete',
      url,
      data: config?.data ?? config?.params,
    });
    return { data: {} };
  };
  http.put = async (url: string, data: unknown) => {
    calls.push({ method: 'put', url, data });
    return { data: {} };
  };

  return { lidarr, calls };
};

describe('LidarrAPI.removeAlbumFiles', () => {
  it('deletes the files and unmonitors the album, keeping an artist with other monitored albums', async () => {
    const { lidarr, calls } = createApi([
      fakeAlbum(),
      fakeAlbum({ id: 43, monitored: true }),
    ]);
    mock.method(lidarr, 'getAlbumByForeignAlbumId', async () => fakeAlbum());

    const result = await lidarr.removeAlbumFiles(ALBUM_MBID);

    assert.deepStrictEqual(result, { removed: true, artistRemoved: false });
    assert.deepStrictEqual(
      calls.map((call) => `${call.method} ${call.url}`),
      [
        'get /trackfile',
        'delete /trackfile/bulk',
        'put /album/monitor',
        'get /album',
      ]
    );
    assert.deepStrictEqual(calls[1].data, { trackFileIds: [501, 502] });
    assert.deepStrictEqual(calls[2].data, { albumIds: [42], monitored: false });
  });

  it('keeps an artist whose other albums have files', async () => {
    const { lidarr, calls } = createApi([
      fakeAlbum(),
      fakeAlbum({
        id: 43,
        monitored: false,
        statistics: {
          trackFileCount: 3,
          trackCount: 10,
          totalTrackCount: 10,
          sizeOnDisk: 1,
          percentOfTracks: 30,
        },
      }),
    ]);
    mock.method(lidarr, 'getAlbumByForeignAlbumId', async () => fakeAlbum());

    const result = await lidarr.removeAlbumFiles(ALBUM_MBID);

    assert.strictEqual(result.artistRemoved, false);
    assert.ok(!calls.some((call) => call.url.startsWith('/artist')));
  });

  it('removes the artist when nothing else of theirs is monitored', async () => {
    const { lidarr, calls } = createApi([
      fakeAlbum(),
      fakeAlbum({ id: 43, monitored: false }),
    ]);
    mock.method(lidarr, 'getAlbumByForeignAlbumId', async () => fakeAlbum());

    const result = await lidarr.removeAlbumFiles(ALBUM_MBID);

    assert.deepStrictEqual(result, { removed: true, artistRemoved: true });
    const artistCall = calls.find((call) => call.url === '/artist/7');
    assert.ok(artistCall);
    assert.strictEqual(artistCall.method, 'delete');
    assert.deepStrictEqual(artistCall.data, {
      deleteFiles: false,
      addImportListExclusion: false,
    });
  });

  it('does nothing for an album that is not in Lidarr', async () => {
    const { lidarr, calls } = createApi([]);
    mock.method(lidarr, 'getAlbumByForeignAlbumId', async () =>
      fakeAlbum({ id: 0 })
    );

    const result = await lidarr.removeAlbumFiles(ALBUM_MBID);

    assert.deepStrictEqual(result, { removed: false, artistRemoved: false });
    assert.strictEqual(calls.length, 0);
  });
});

describe('LidarrAPI.getArtists', () => {
  const timeoutOf = async (apiRequestTimeout: number) => {
    const settings = getSettings();
    const before = settings.network.apiRequestTimeout;
    settings.network.apiRequestTimeout = apiRequestTimeout;
    try {
      const lidarr = new LidarrAPI({
        url: 'http://localhost:8686/api/v1',
        apiKey: 'test-key',
      });
      let timeout: number | undefined;
      const http = (lidarr as unknown as { axios: Record<string, unknown> })
        .axios;
      http.get = async (_url: string, config?: { timeout?: number }) => {
        timeout = config?.timeout;
        return { data: [] };
      };
      await lidarr.getArtists();
      return timeout;
    } finally {
      settings.network.apiRequestTimeout = before;
    }
  };

  it('waits at least the library timeout for a big library', async () => {
    assert.equal(await timeoutOf(10_000), LIBRARY_TIMEOUT_MS);
  });

  it('keeps a longer API Request Timeout', async () => {
    assert.equal(await timeoutOf(600_000), 600_000);
  });

  it('keeps no limit when the timeout is 0', async () => {
    assert.equal(await timeoutOf(0), 0);
  });
});

describe('LidarrAPI.forEachArtistAlbums', () => {
  const artist = (id: number): LidarrArtist => ({
    id,
    artistName: `Artist ${id}`,
    foreignArtistId: `artist-${id}`,
    monitored: true,
  });

  /**
   * A Lidarr client listing the given artists, each holding one album per
   * artist id. Artists in `failing` answer with an error.
   */
  const libraryApi = (
    artists: LidarrArtist[] | Error,
    { failing = [] as number[] } = {}
  ) => {
    const lidarr = new LidarrAPI({
      url: 'http://localhost:8686/api/v1',
      apiKey: 'test-key',
    });
    const requests: { url: string; artistId?: number }[] = [];
    let open = 0;
    let mostOpen = 0;
    const http = (lidarr as unknown as { axios: Record<string, unknown> })
      .axios;

    http.get = async (
      url: string,
      config?: { params?: { artistId?: number } }
    ) => {
      requests.push({ url, artistId: config?.params?.artistId });
      if (url === '/artist') {
        if (artists instanceof Error) {
          throw artists;
        }
        return { data: artists };
      }
      if (url === '/album') {
        const artistId = config?.params?.artistId;
        open++;
        mostOpen = Math.max(mostOpen, open);
        await new Promise((resolve) => setImmediate(resolve));
        open--;
        if (artistId === undefined) {
          throw new Error('the whole library was asked for');
        }
        if (failing.includes(artistId)) {
          throw new Error(`artist ${artistId} failed`);
        }
        return {
          data: [fakeAlbum({ id: artistId * 100, artistId })],
        };
      }
      return { data: {} };
    };

    return { lidarr, requests, mostOpen: () => mostOpen };
  };

  it('reads albums artist by artist, never the whole library', async () => {
    const artists = Array.from({ length: 10 }, (_, i) => artist(i + 1));
    const { lidarr, requests, mostOpen } = libraryApi(artists);
    const seen: { artistId: number; albumIds: number[]; name?: string }[] = [];

    const result = await lidarr.forEachArtistAlbums(
      async (albums, owner) => {
        seen.push({
          artistId: owner.id,
          albumIds: albums.map((album) => album.id),
          name: albums[0]?.artist?.artistName,
        });
      },
      { concurrency: 3 }
    );

    assert.deepStrictEqual(result, { artists: 10, failedArtists: 0 });
    assert.deepStrictEqual(
      seen.map((entry) => entry.artistId),
      artists.map((a) => a.id)
    );
    assert.deepStrictEqual(seen[0], {
      artistId: 1,
      albumIds: [100],
      name: 'Artist 1',
    });
    assert.ok(
      requests
        .filter((r) => r.url === '/album')
        .every((r) => r.artistId !== undefined)
    );
    assert.ok(mostOpen() <= 3, `at most 3 at once, saw ${mostOpen()}`);
    assert.ok(mostOpen() > 1, 'artists are read side by side');
  });

  it('skips an artist that fails and goes on', async () => {
    const { lidarr } = libraryApi([artist(1), artist(2), artist(3)], {
      failing: [2],
    });
    const seen: number[] = [];
    const failed: number[] = [];

    const result = await lidarr.forEachArtistAlbums(
      async (_albums, owner) => {
        seen.push(owner.id);
      },
      { onArtistError: (owner) => failed.push(owner.id) }
    );

    assert.deepStrictEqual(seen, [1, 3]);
    assert.deepStrictEqual(failed, [2]);
    assert.deepStrictEqual(result, { artists: 3, failedArtists: 1 });
  });

  it('fails like before when Lidarr cannot list its library', async () => {
    const { lidarr } = libraryApi(new Error('connect ECONNREFUSED'));

    await assert.rejects(
      lidarr.forEachArtistAlbums(async () => undefined),
      /Failed to retrieve albums: connect ECONNREFUSED/
    );
  });

  it('stops when artist after artist fails', async () => {
    const artists = Array.from({ length: 40 }, (_, i) => artist(i + 1));
    const { lidarr, requests } = libraryApi(artists, {
      failing: artists.map((a) => a.id),
    });

    await assert.rejects(
      lidarr.forEachArtistAlbums(async () => undefined),
      /Failed to retrieve albums: 20 artists in a row failed/
    );
    assert.ok(requests.filter((r) => r.url === '/album').length < 40);
  });

  it('passes on what the handler throws', async () => {
    const { lidarr } = libraryApi([artist(1), artist(2)]);

    await assert.rejects(
      lidarr.forEachArtistAlbums(async () => {
        throw new Error('scan aborted');
      }),
      /scan aborted/
    );
  });
});
