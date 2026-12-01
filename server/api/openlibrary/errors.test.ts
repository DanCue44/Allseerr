import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeOpenLibraryError } from '.';

const wrap = (reason: string) =>
  new Error(`[OpenLibrary] Failed to fetch work: ${reason}`);

describe('describeOpenLibraryError', () => {
  it('keeps a real not found as 404', () => {
    assert.equal(
      describeOpenLibraryError(wrap('Request failed with status code 404'))
        .status,
      404
    );
  });

  it('says Open Library is down on 500 and 503, not that the book is missing', () => {
    for (const code of [500, 503]) {
      const r = describeOpenLibraryError(
        wrap(`Request failed with status code ${code}`)
      );
      assert.equal(r.status, 503);
      assert.match(r.message, /Open Library is having problems/);
    }
  });

  it('says when Allseerr asks again while Open Library is paused', () => {
    const r = describeOpenLibraryError(
      wrap('https://openlibrary.org is not answering, trying again in 18s')
    );
    assert.equal(r.status, 503);
    assert.match(r.message, /about 18 seconds/);
  });

  it('names DNS problems on this server', () => {
    assert.match(
      describeOpenLibraryError(wrap('getaddrinfo ENOTFOUND openlibrary.org'))
        .message,
      /DNS/
    );
  });
});
