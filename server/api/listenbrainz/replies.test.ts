import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeListenBrainzError, requireListenBrainzPayload } from '.';

describe('requireListenBrainzPayload', () => {
  it('passes an answer with a payload through', () => {
    const answer = { payload: { release_groups: [] } };
    assert.equal(requireListenBrainzPayload(answer), answer);
  });

  it('explains an empty answer', () => {
    assert.throws(
      () => requireListenBrainzPayload('' as unknown as { payload?: unknown }),
      /empty answer/
    );
    assert.throws(
      () =>
        requireListenBrainzPayload(
          undefined as unknown as { payload?: unknown }
        ),
      /empty answer/
    );
  });

  it('explains a web page in place of data', () => {
    assert.throws(
      () =>
        requireListenBrainzPayload(
          '<html>blocked</html>' as unknown as { payload?: unknown }
        ),
      /web page instead of data/
    );
  });

  it('rejects an object without a payload', () => {
    assert.throws(
      () => requireListenBrainzPayload({} as { payload?: unknown }),
      /could not read/
    );
  });
});

describe('describeListenBrainzError', () => {
  const wrap = (reason: string) =>
    new Error(`[ListenBrainz] Failed to fetch top albums: ${reason}`);

  it('names DNS failures', () => {
    assert.match(
      describeListenBrainzError(
        wrap('getaddrinfo ENOTFOUND api.listenbrainz.org')
      ),
      /DNS/
    );
  });

  it('names connection failures', () => {
    assert.match(
      describeListenBrainzError(wrap('timeout of 20000ms exceeded')),
      /could not reach/
    );
  });

  it('names rate limits and outages', () => {
    assert.match(
      describeListenBrainzError(wrap('Request failed with status code 429')),
      /limiting/
    );
    assert.match(
      describeListenBrainzError(wrap('Request failed with status code 503')),
      /having problems/
    );
  });

  it('keeps the explanation of a bad answer without the prefix', () => {
    assert.equal(
      describeListenBrainzError(
        wrap('ListenBrainz sent an empty answer. Try again.')
      ),
      'ListenBrainz sent an empty answer. Try again.'
    );
  });
});
