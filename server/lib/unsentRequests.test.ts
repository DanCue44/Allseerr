import RadarrAPI from '@server/api/servarr/radarr';
import TheMovieDb from '@server/api/themoviedb';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import { User } from '@server/entity/User';
import notificationManager, { Notification } from '@server/lib/notifications';
import { getSettings } from '@server/lib/settings';
import {
  MOST_TRIES,
  clearUnsentRequests,
  countUnsentRequests,
  noteFailedSend,
  resendUnsentRequests,
  serverNotReached,
} from '@server/lib/unsentRequests';
import { settleTestBackgroundTasks, setupTestDb } from '@server/test/db';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

const config = { baseURL: 'http://127.0.0.1:7878/api/v3' };
const refused = { config, code: 'ECONNREFUSED' };
const response = (status: number) => ({ config, response: { status } });
let failing = false;
const addMovie = mock.fn(async () => {
  if (failing) throw Object.assign(new Error('Connection refused'), refused);
  return { id: 42, titleSlug: 'movie' };
});
// Both methods are assigned on the instance when the client is made.
Object.defineProperty(TheMovieDb.prototype, 'getMovie', {
  configurable: true,
  set() {},
  get() {
    return async () => ({
      id: 123,
      title: 'Movie',
      release_date: '2025-01-01',
      genres: [],
    });
  },
});
Object.defineProperty(RadarrAPI.prototype, 'addMovie', {
  configurable: true,
  set() {},
  get() {
    return addMovie;
  },
});
const notifications = mock.method(
  notificationManager,
  'sendNotification',
  () => undefined
).mock;

async function movie() {
  const users = getRepository(User);
  const requestedBy = await users.findOneByOrFail({ email: 'demo@seerr.dev' });
  const modifiedBy = await users.findOneByOrFail({ email: 'admin@seerr.dev' });
  const media = await getRepository(Media).save(
    new Media({
      mediaType: MediaType.MOVIE,
      tmdbId: 123,
      status: MediaStatus.PENDING,
    })
  );
  const request = await getRepository(MediaRequest).save(
    new MediaRequest({
      type: MediaType.MOVIE,
      media,
      requestedBy,
      modifiedBy,
      status: MediaRequestStatus.FAILED,
      is4k: false,
    })
  );
  await settleTestBackgroundTasks();
  return request;
}
async function waiting() {
  const request = await movie();
  noteFailedSend(request.id, refused);
  await settleTestBackgroundTasks();
  return request;
}
const load = (id: number) =>
  getRepository(MediaRequest).findOneOrFail({
    where: { id },
    relations: { modifiedBy: true },
  });
async function resend(now = Date.now(), server = 'radarr:0') {
  await resendUnsentRequests([server], now);
  await settleTestBackgroundTasks();
}

setupTestDb();
beforeEach(async () => {
  await clearUnsentRequests();
  failing = false;
  addMovie.mock.resetCalls();
  notifications.resetCalls();
  getSettings().radarr = [
    {
      id: 0,
      name: 'Movies',
      hostname: '127.0.0.1',
      port: 7878,
      apiKey: 'test-key',
      useSsl: false,
      activeProfileId: 1,
      activeProfileName: 'HD-1080p',
      activeDirectory: '/movies',
      tags: [],
      is4k: false,
      isDefault: true,
      syncEnabled: false,
      preventSearch: false,
      tagRequests: false,
      overrideRule: [],
      minimumAvailability: 'released',
    },
  ];
});
afterEach(async () => {
  getSettings().radarr = [];
  await clearUnsentRequests();
});
describe('unsent requests', () => {
  it('recognizes only failures to reach the saved server', () => {
    assert.equal(serverNotReached({ cause: { cause: refused } }), 'radarr:0');
    assert.equal(
      serverNotReached({ config, code: 'ECONNABORTED' }),
      'radarr:0'
    );
    assert.equal(serverNotReached(response(502)), 'radarr:0');
    for (const status of [503, 400, 401])
      assert.equal(serverNotReached(response(status)), undefined);
    assert.equal(
      serverNotReached({
        ...refused,
        config: { baseURL: 'https://api.themoviedb.org/3' },
      }),
      undefined
    );
  });
  it('counts a failed movie and sends it when Radarr answers', async () => {
    const { id } = await waiting();
    assert.equal((await countUnsentRequests()).get('radarr:0'), 1);
    await resend(Date.now(), 'sonarr:0');
    assert.equal(addMovie.mock.callCount(), 0);
    assert.equal((await load(id)).status, MediaRequestStatus.FAILED);
    await resend();
    assert.equal((await load(id)).status, MediaRequestStatus.APPROVED);
    assert.equal(addMovie.mock.callCount(), 1);
  });
  it('stops after three tries even if Radarr keeps refusing the connection', async () => {
    await waiting();
    failing = true;
    const now = Date.now();
    for (let round = 0; round < 6; round++)
      await resend(now + round * 10 * 60000);
    assert.equal(MOST_TRIES, 3);
    assert.equal(addMovie.mock.callCount(), MOST_TRIES);
  });
  it('waits five minutes before trying again', async () => {
    const { id } = await waiting();
    failing = true;
    const now = Date.now();
    await resend(now);
    assert.equal((await load(id)).status, MediaRequestStatus.FAILED);
    assert.equal((await countUnsentRequests()).get('radarr:0'), 1);
    await resend(now + 4 * 60000);
    assert.equal(addMovie.mock.callCount(), 1);
  });
  it('does not note a bad request and takes back an earlier note', async () => {
    const { id } = await movie();
    noteFailedSend(id, response(400));
    assert.equal((await countUnsentRequests()).size, 0);
    noteFailedSend(id, refused);
    assert.equal((await countUnsentRequests()).get('radarr:0'), 1);
    noteFailedSend(id, response(400));
    assert.equal((await countUnsentRequests()).size, 0);
  });
  it('skips requests that were deleted or are no longer failed', async () => {
    const { id } = await waiting();
    const requests = getRepository(MediaRequest);
    await requests.update(id, { status: MediaRequestStatus.PENDING });
    await resend();
    assert.equal(addMovie.mock.callCount(), 0);
    await requests.update(id, { status: MediaRequestStatus.FAILED });
    noteFailedSend(id, refused);
    assert.equal((await countUnsentRequests()).get('radarr:0'), 1);
    await requests.delete(id);
    await resend();
    assert.equal(addMovie.mock.callCount(), 0);
  });
  it('keeps the approver and does not announce approval again', async () => {
    const { id, modifiedBy } = await waiting();
    notifications.resetCalls();
    await resend();
    assert.equal(addMovie.mock.callCount(), 1);
    assert.equal((await load(id)).modifiedBy?.id, modifiedBy?.id);
    assert.ok(
      !notifications.calls.some(
        ({ arguments: [type] }) =>
          type === Notification.MEDIA_APPROVED ||
          type === Notification.MEDIA_AUTO_APPROVED
      )
    );
  });
});
