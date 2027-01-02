import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import MusicBrainz from '@server/api/musicbrainz';
import type {
  MbAlbumDetails,
  MbArtistDetails,
} from '@server/api/musicbrainz/interfaces';
import TheAudioDb from '@server/api/theaudiodb';
import type { LidarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import express from 'express';
import request from 'supertest';
import searchRoutes from './search';

const busy = async () => {
  throw new Error('Request failed with status code 503');
};
const album = { id: 'r1', title: 'Golden Hour', 'primary-type': 'Album' };

const searchAlbum = mock.method(MusicBrainz.prototype, 'searchAlbum', busy);
const searchArtist = mock.method(MusicBrainz.prototype, 'searchArtist', busy);
mock.method(TheAudioDb.prototype, 'batchGetArtistImages', async () => ({}));

const app = express();
app.use('/search', searchRoutes);

const albumsFound = async () => [album] as unknown as MbAlbumDetails[];
const nothingFound = async () => [] as MbArtistDetails[];

describe('GET /search while MusicBrainz is busy', () => {
  setupTestDb();

  beforeEach(() => {
    getSettings().lidarr = [{ id: 0 } as LidarrSettings];
    searchAlbum.mock.mockImplementation(busy);
    searchArtist.mock.mockImplementation(busy);
  });

  it('says so in a music search', async () => {
    const { body } = await request(app).get('/search?type=music&query=golden');

    assert.deepEqual(body.results, []);
    assert.equal(body.musicUnavailable, true);
  });

  it('says so in the combined search', async () => {
    const { body } = await request(app).get(
      '/search?sources=extras&query=golden'
    );

    assert.equal(body.musicUnavailable, true);
  });

  it('keeps what did arrive when only the artists failed', async () => {
    searchAlbum.mock.mockImplementation(albumsFound);
    const { body } = await request(app).get('/search?type=music&query=golden');

    assert.equal(body.results.length, 1);
    assert.equal(body.musicUnavailable, true);
  });

  it('does not say so when nothing was found', async () => {
    searchAlbum.mock.mockImplementation(async () => []);
    searchArtist.mock.mockImplementation(nothingFound);
    const { body } = await request(app).get('/search?type=music&query=golden');

    assert.deepEqual(body.results, []);
    assert.equal(body.musicUnavailable, false);
  });

  it('does not say so in the combined search without Lidarr', async () => {
    getSettings().lidarr = [];
    const { body } = await request(app).get(
      '/search?sources=extras&query=golden'
    );

    assert.equal(body.musicUnavailable, false);
  });
});
