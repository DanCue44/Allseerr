import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeMusicBrainzError } from '.';

const wrap = (reason: string) =>
  new Error(`[MusicBrainz] Failed to fetch album: ${reason}`);

describe('describeMusicBrainzError', () => {
  it('keeps a real not found as 404', () => {
    assert.deepEqual(
      describeMusicBrainzError(
        wrap('Request failed with status code 404'),
        'album'
      ),
      { status: 404, message: 'MusicBrainz has no album with this id.' }
    );
  });

  it('says MusicBrainz is busy on 503 and 429, not that the album is missing', () => {
    for (const code of [503, 429]) {
      const r = describeMusicBrainzError(
        wrap(`Request failed with status code ${code}`),
        'album'
      );
      assert.equal(r.status, 503);
      assert.match(r.message, /busy/);
    }
  });

  it('says when Allseerr asks again while MusicBrainz is paused', () => {
    const r = describeMusicBrainzError(
      wrap('https://musicbrainz.org is not answering, trying again in 237s'),
      'artist'
    );
    assert.equal(r.status, 503);
    assert.match(r.message, /artist could not be loaded/);
    assert.match(r.message, /about 4 minutes/);
    assert.match(
      describeMusicBrainzError(
        wrap('x is not answering, trying again in 30s'),
        'album'
      ).message,
      /about 30 seconds/
    );
  });

  it('names DNS and connection problems on this server', () => {
    assert.match(
      describeMusicBrainzError(
        wrap('getaddrinfo ENOTFOUND musicbrainz.org'),
        'album'
      ).message,
      /DNS/
    );
    assert.match(
      describeMusicBrainzError(wrap('timeout of 20000ms exceeded'), 'album')
        .message,
      /could not reach/
    );
  });
});
