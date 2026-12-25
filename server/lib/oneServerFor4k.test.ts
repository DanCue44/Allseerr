import TheMovieDb from '@server/api/themoviedb';
import type { TmdbMovieDetails } from '@server/api/themoviedb/interfaces';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { MediaServerType } from '@server/constants/server';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import OverrideRule from '@server/entity/OverrideRule';
import { User } from '@server/entity/User';
import {
  listReleases,
  parseArrTarget,
  replaceFile,
  searchAgain,
} from '@server/lib/arrActions';
import availabilitySync from '@server/lib/availabilitySync';
import {
  clearDownloadsCache,
  getDownloadServers,
  linkDownloads,
  loadServerDownloads,
} from '@server/lib/downloads';
import downloadTracker from '@server/lib/downloadtracker';
import { getMediaFiles } from '@server/lib/mediaFiles';
import { removeMediaFromService } from '@server/lib/mediaRemoval';
import { Permission } from '@server/lib/permissions';
import { stopSearching } from '@server/lib/requestNotFound';
import { radarrScanner } from '@server/lib/scanners/radarr';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { checkUser } from '@server/middleware/auth';
import authRoutes from '@server/routes/auth';
import requestRoutes from '@server/routes/request';
import serviceRoutes from '@server/routes/service';
import radarrSettingsRoutes from '@server/routes/settings/radarr';
import { settleTestBackgroundTasks, setupTestDb } from '@server/test/db';
import type { FakeMovie } from '@server/test/fakeMovieServer';
import {
  FakeMovieServer,
  HD_QUALITY,
  PROFILES,
  UHD_QUALITY,
} from '@server/test/fakeMovieServer';
import type { Express } from 'express';
import express from 'express';
import session from 'express-session';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
import request from 'supertest';

/**
 * HD and 4K on one server, from the request to the removal, against a server
 * that answers like the real one
 */

const TMDB_ID = 550;
const { AVAILABLE, DELETED, PROCESSING, UNKNOWN } = MediaStatus;

mock.method(MediaRequest, 'sendNotification', async () => undefined);

Object.defineProperty(TheMovieDb.prototype, 'getMovie', {
  get() {
    return async ({ movieId }: { movieId: number }) =>
      ({
        id: movieId,
        title: 'Test Movie',
        release_date: '2024-01-01',
        genres: [],
        original_language: 'en',
        keywords: { keywords: [] },
        external_ids: {},
      }) as unknown as TmdbMovieDetails;
  },
  set() {},
  configurable: true,
});

const fake = new FakeMovieServer();
const second = new FakeMovieServer();
const stock = new FakeMovieServer({ severalCopies: false });
const servers = [fake, second, stock];
let app: Express;

before(async () => {
  await Promise.all(servers.map((server) => server.start()));

  app = express();
  app.use(express.json());
  app.use(
    session({ secret: 'test-secret', resave: false, saveUninitialized: false })
  );
  app.use(checkUser);
  app.use('/auth', authRoutes);
  app.use('/request', requestRoutes);
  app.use('/service', serviceRoutes);
  app.use('/settings/radarr', radarrSettingsRoutes);
  app.use(
    (
      err: { status?: number; message?: string },
      _req: express.Request,
      res: express.Response,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      _next: express.NextFunction
    ) => {
      res.status(err.status ?? 500).json({ message: err.message });
    }
  );
});

after(async () => {
  await Promise.all(servers.map((server) => server.stop()));
});

setupTestDb();

beforeEach(() => {
  servers.forEach((server) => server.reset());
  downloadTracker.resetDownloadTracker();
  clearDownloadsCache();
  const settings = getSettings();
  settings.radarr = [fake.settingsForBoth()];
  settings.sonarr = [];
  settings.main.mediaServerType = MediaServerType.PLEX;
});

const loginAs = async (email: string) => {
  getSettings().main.localLogin = true;
  const agent = request.agent(app);
  await agent
    .post('/auth/local')
    .send({ email, password: 'test1234' })
    .expect(200);
  return agent;
};

const ask = async (
  is4k: boolean,
  body: Record<string, unknown> = {},
  email = 'admin@seerr.dev'
) => {
  const agent = await loginAs(email);
  const res = await agent
    .post('/request')
    .send({ mediaType: 'movie', mediaId: TMDB_ID, is4k, ...body });
  await settleTestBackgroundTasks();
  await new Promise((resolve) => setTimeout(resolve, 100));
  await settleTestBackgroundTasks();
  return res;
};

const getMedia = (tmdbId = TMDB_ID) =>
  getRepository(Media).findOneOrFail({
    where: { tmdbId },
    relations: { requests: true },
  });

const seedMedia = (overrides: Partial<Media>) =>
  getRepository(Media).save(
    new Media({
      mediaType: MediaType.MOVIE,
      tmdbId: TMDB_ID,
      status: UNKNOWN,
      status4k: UNKNOWN,
      ...overrides,
    })
  );

const seedRequest = async (
  media: Media,
  is4k: boolean,
  overrides: Partial<MediaRequest> = {}
) => {
  const requestedBy = await getRepository(User).findOneOrFail({
    where: { email: 'demo@seerr.dev' },
  });
  // Without listeners, so nothing is sent
  return getRepository(MediaRequest).save(
    new MediaRequest({
      type: MediaType.MOVIE,
      status: MediaRequestStatus.APPROVED,
      media,
      requestedBy,
      is4k,
      ...overrides,
    }),
    { listeners: false }
  );
};

const statuses = async () => {
  const { status, status4k } = await getMedia();
  return [status, status4k];
};

const seedBoth = async () => {
  const movie = fake.addMovie([
    { file: fake.file() },
    { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
  ]);
  const media = await seedMedia({
    status: AVAILABLE,
    status4k: AVAILABLE,
    serviceId: 0,
    serviceId4k: 0,
    externalServiceId: movie.id,
    externalServiceId4k: movie.id,
  });
  return { movie, media };
};

/**
 * Scans without the pause of four seconds after each server. Timers are not
 * replaced altogether, as the calls to the server would time out.
 */
const scan = async () => {
  const { setTimeout: realSetTimeout } = globalThis;
  const timers = mock.method(globalThis, 'setTimeout', ((
    callback: () => void,
    ms?: number
  ) => realSetTimeout(callback, ms === 4000 ? 0 : ms)) as typeof setTimeout);

  try {
    await radarrScanner.run();
  } finally {
    timers.mock.restore();
  }
};

const profilesOf = (movie: FakeMovie) =>
  movie.copies.map((copy) => copy.qualityProfileId);

describe('requests to one server for HD and 4K', () => {
  it('sends HD first and 4K after it to the same movie', async () => {
    assert.equal((await ask(false)).status, 201);
    assert.deepEqual(await statuses(), [PROCESSING, UNKNOWN]);

    assert.equal((await ask(true)).status, 201);
    assert.deepEqual(await statuses(), [PROCESSING, PROCESSING]);

    assert.equal(fake.movies.length, 1);
    const [movie] = fake.movies;
    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P, PROFILES.ULTRA_HD]);

    const media = await getMedia();
    assert.deepEqual(
      [
        media.serviceId,
        media.serviceId4k,
        media.externalServiceId,
        media.externalServiceId4k,
      ],
      [0, 0, movie.id, movie.id]
    );
  });

  it('sends 4K first and HD after it to the same movie', async () => {
    await ask(true);
    assert.deepEqual(await statuses(), [UNKNOWN, PROCESSING]);
    assert.deepEqual(profilesOf(fake.movies[0]), [PROFILES.ULTRA_HD]);

    await ask(false);
    assert.deepEqual(await statuses(), [PROCESSING, PROCESSING]);
    assert.deepEqual(profilesOf(fake.movies[0]), [
      PROFILES.ULTRA_HD,
      PROFILES.HD_1080P,
    ]);
  });

  it('takes 4K for a movie that has an HD file', async () => {
    const movie = fake.addMovie([{ file: fake.file() }]);
    await seedMedia({ status: AVAILABLE, serviceId: 0 });

    await ask(true);

    assert.deepEqual(await statuses(), [AVAILABLE, PROCESSING]);
    assert.equal(movie.copies.length, 2);
    assert.ok(movie.copies[0].file);
  });

  it('gives nobody 4K without the permission', async () => {
    const user = await getRepository(User).findOneByOrFail({
      email: 'demo@seerr.dev',
    });
    user.permissions = Permission.REQUEST | Permission.AUTO_APPROVE;
    await getRepository(User).save(user);

    assert.equal((await ask(true, {}, user.email)).status, 403);
    assert.equal(fake.movies.length, 0);

    // Nor by naming the 4K profile in an HD request
    await ask(false, { serverId: 0, profileId: PROFILES.ULTRA_HD }, user.email);
    assert.deepEqual(fake.movies.map(profilesOf), [[PROFILES.HD_1080P]]);
  });

  it('gives no 4K for an HD request that an admin sends with a 4K profile', async () => {
    await ask(false, { serverId: 0, profileId: PROFILES.ULTRA_HD });

    assert.deepEqual(fake.movies.map(profilesOf), [[PROFILES.HD_1080P]]);
    assert.deepEqual(await statuses(), [PROCESSING, UNKNOWN]);
  });

  it('leaves the 4K requests to a default 4K server', async () => {
    getSettings().radarr = [
      fake.settingsForBoth(),
      second.settings({
        id: 1,
        is4k: true,
        activeProfileId: PROFILES.ULTRA_HD,
      }),
    ];

    await ask(true);

    assert.equal(fake.movies.length, 0);
    assert.deepEqual(second.movies.map(profilesOf), [[PROFILES.ULTRA_HD]]);
    assert.equal((await getMedia()).serviceId4k, 1);
  });

  it('takes a 4K request that was sent to it by hand', async () => {
    getSettings().radarr = [
      fake.settingsForBoth(),
      second.settings({
        id: 1,
        is4k: true,
        activeProfileId: PROFILES.ULTRA_HD,
      }),
    ];

    await ask(true, { serverId: 0 });

    assert.deepEqual(fake.movies.map(profilesOf), [[PROFILES.ULTRA_HD]]);
    assert.equal(second.movies.length, 0);
  });

  it('marks the request as failed when the server keeps one copy', async () => {
    const movie = stock.addMovie([{ file: stock.file() }]);
    getSettings().radarr = [stock.settingsForBoth()];
    await seedMedia({ status: AVAILABLE, serviceId: 0 });

    await ask(true);

    const media = await getMedia();
    assert.equal(media.requests[0].status, MediaRequestStatus.FAILED);
    assert.equal(media.status, AVAILABLE);
    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P]);
    assert.equal(movie.copies[0].monitored, true);
  });
});

describe('a setup without the setting', () => {
  beforeEach(() => {
    getSettings().radarr = [fake.settings()];
  });

  it('has no server for 4K and sends HD requests the way it did', async () => {
    assert.equal(getSettings().fullPublicSettings.movie4kEnabled, false);

    await ask(false);

    assert.deepEqual(
      fake.calls.map(({ method, path }) => `${method} ${path}`),
      ['GET /movie/lookup', 'POST /movie']
    );
    assert.equal('versions' in fake.callsTo('POST', '/movie')[0].body, false);
  });

  it('is scanned with one call and counts what the server says', async () => {
    fake.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    await scan();

    assert.deepEqual(await statuses(), [AVAILABLE, UNKNOWN]);
    assert.deepEqual(
      fake.calls.map(({ method, path }) => `${method} ${path}`),
      ['GET /movie']
    );
  });

  it('keeps two servers apart as before', async () => {
    getSettings().radarr = [
      fake.settings(),
      second.settings({
        id: 1,
        is4k: true,
        activeProfileId: PROFILES.ULTRA_HD,
      }),
    ];

    await ask(false);
    await ask(true);

    assert.deepEqual(fake.movies.map(profilesOf), [[PROFILES.HD_1080P]]);
    assert.deepEqual(second.movies.map(profilesOf), [[PROFILES.ULTRA_HD]]);
    second.movies[0].copies[0].file = second.file(HD_QUALITY);

    await scan();

    assert.deepEqual(await statuses(), [PROCESSING, AVAILABLE]);
    for (const server of [fake, second]) {
      assert.equal(server.callsTo('GET', '/qualityprofile').length, 0);
      assert.equal(server.callsTo('GET', '/config/fourk').length, 0);
    }
  });

  it('removes the movie from its server', async () => {
    const movie = fake.addMovie([{ file: fake.file() }]);
    const media = await seedMedia({
      status: AVAILABLE,
      serviceId: 0,
      externalServiceId: movie.id,
    });

    await removeMediaFromService(media, false);

    assert.equal(fake.movies.length, 0);
    assert.deepEqual(await statuses(), [DELETED, UNKNOWN]);
  });

  it('keeps the HD copy when the setting was turned off again', async () => {
    const { movie, media } = await seedBoth();

    await removeMediaFromService(media, true);

    assert.equal(fake.movies.length, 1);
    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P]);
    assert.ok(movie.copies[0].file);
    assert.deepEqual(await statuses(), [AVAILABLE, DELETED]);
  });
});

describe('scanning one server for HD and 4K', () => {
  it('reads one status from each copy', async () => {
    fake.addMovie([
      { file: fake.file() },
      { qualityProfileId: PROFILES.ULTRA_HD },
    ]);

    await scan();
    assert.deepEqual(await statuses(), [AVAILABLE, PROCESSING]);

    fake.movies[0].copies[1].file = fake.file(UHD_QUALITY);
    await scan();
    assert.deepEqual(await statuses(), [AVAILABLE, AVAILABLE]);
  });

  it('never shows a 4K copy as HD, nor the other way round', async () => {
    fake.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);
    fake.addMovie([{ file: fake.file() }], { tmdbId: 551 });

    await scan();

    assert.deepEqual(await statuses(), [UNKNOWN, AVAILABLE]);
    const other = await getMedia(551);
    assert.deepEqual([other.status, other.status4k], [AVAILABLE, UNKNOWN]);
  });

  it('does not touch a status because the other copy is not there', async () => {
    fake.addMovie([{ file: fake.file() }]);
    fake.addMovie([{ qualityProfileId: PROFILES.ULTRA_HD }], { tmdbId: 551 });
    await scan();
    await scan();

    assert.deepEqual(await statuses(), [AVAILABLE, UNKNOWN]);
    const other = await getMedia(551);
    assert.deepEqual([other.status, other.status4k], [UNKNOWN, PROCESSING]);
  });

  it('declines a request whose copy was removed, and only that one', async () => {
    const movie = fake.addMovie([{}]);
    const media = await seedMedia({
      status: PROCESSING,
      status4k: PROCESSING,
      serviceId: 0,
      serviceId4k: 0,
      externalServiceId: movie.id,
      externalServiceId4k: movie.id,
    });
    const hd = await seedRequest(media, false);
    const uhd = await seedRequest(media, true);

    await scan();

    const { requests, ...after } = await getMedia();
    const statusOf = (id: number) =>
      requests.find((item) => item.id === id)?.status;
    assert.deepEqual([after.status, after.status4k], [PROCESSING, UNKNOWN]);
    assert.equal(statusOf(hd.id), MediaRequestStatus.APPROVED);
    assert.equal(statusOf(uhd.id), MediaRequestStatus.DECLINED);
  });

  it('resets nothing when the server returns no movies', async () => {
    const media = await seedMedia({
      status: PROCESSING,
      status4k: PROCESSING,
      serviceId: 0,
      serviceId4k: 0,
    });
    await seedRequest(media, false);
    await seedRequest(media, true);

    await scan();

    assert.deepEqual(await statuses(), [PROCESSING, PROCESSING]);
  });

  it('resets nothing when the profiles cannot be read', async () => {
    fake.addMovie([{ file: fake.file() }], { tmdbId: 551 });
    fake.broken = /^\/qualityprofile$/;
    const media = await seedMedia({
      status: PROCESSING,
      status4k: PROCESSING,
      serviceId: 0,
      serviceId4k: 0,
    });
    await seedRequest(media, false);
    await seedRequest(media, true);

    await scan();

    assert.deepEqual(await statuses(), [PROCESSING, PROCESSING]);
  });

  it('keeps an HD request from before that was made with a 4K profile', async () => {
    const movie = fake.addMovie([{ qualityProfileId: PROFILES.ULTRA_HD }]);
    const media = await seedMedia({
      status: PROCESSING,
      serviceId: 0,
      externalServiceId: movie.id,
    });
    const hd = await seedRequest(media, false);

    await scan();

    const { requests } = await getMedia();
    assert.equal(
      requests.find(({ id }) => id === hd.id)?.status,
      MediaRequestStatus.APPROVED
    );
  });

  it('works next to a 4K server of its own', async () => {
    getSettings().radarr = [
      fake.settingsForBoth(),
      second.settings({ id: 1, is4k: true }),
    ];
    fake.addMovie([{ file: fake.file() }]);
    second.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file: second.file(UHD_QUALITY) },
    ]);

    await scan();

    assert.deepEqual(await statuses(), [AVAILABLE, AVAILABLE]);
    const media = await getMedia();
    assert.deepEqual([media.serviceId, media.serviceId4k], [0, 1]);
  });
});

describe('checking what is still available on one server', () => {
  const sync = async () => {
    await availabilitySync.run();
    return statuses();
  };

  beforeEach(async () => {
    const admin = await getRepository(User).findOneByOrFail({ id: 1 });
    admin.plexToken = 'test-token';
    await getRepository(User).save(admin);
  });

  it('keeps both while both have a file', async () => {
    await seedBoth();

    assert.deepEqual(await sync(), [AVAILABLE, AVAILABLE]);
  });

  it('marks only the copy that has gone', async () => {
    const { movie } = await seedBoth();
    movie.copies.splice(1);
    assert.deepEqual(await sync(), [AVAILABLE, DELETED]);

    movie.copies[0].file = undefined;
    movie.copies.push({
      id: 999,
      edition: '',
      qualityProfileId: PROFILES.ULTRA_HD,
      monitored: true,
      file: fake.file(UHD_QUALITY),
    });
    const media = await getMedia();
    media.status4k = AVAILABLE;
    media.serviceId4k = 0;
    media.externalServiceId4k = movie.id;
    await getRepository(Media).save(media);

    assert.deepEqual(await sync(), [DELETED, AVAILABLE]);
  });

  it('marks nothing when the server does not say what a copy is', async () => {
    await seedBoth();
    fake.broken = /^\/qualityprofile$/;

    assert.deepEqual(await sync(), [AVAILABLE, AVAILABLE]);
  });
});

describe('downloads from one server for HD and 4K', () => {
  const seedQueue = async () => {
    const movie = fake.addMovie([{}, { qualityProfileId: PROFILES.ULTRA_HD }]);
    const media = await seedMedia({
      status: PROCESSING,
      status4k: PROCESSING,
      serviceId: 0,
      serviceId4k: 0,
      externalServiceId: movie.id,
      externalServiceId4k: movie.id,
    });
    fake.queue = [
      {
        id: 1,
        movieId: movie.id,
        movieVersionId: 0,
        title: 'Test.Movie.1080p',
        quality: { quality: HD_QUALITY },
        size: 100,
        sizeleft: 50,
        status: 'downloading',
        downloadId: 'hd',
      },
      {
        id: 2,
        movieId: movie.id,
        movieVersionId: movie.copies[1].id,
        title: 'Test.Movie.2160p',
        quality: { quality: UHD_QUALITY },
        size: 400,
        sizeleft: 100,
        status: 'downloading',
        downloadId: '4k',
      },
    ];
    return { movie, media };
  };

  it('shows each on its own status of the movie page', async () => {
    await seedQueue();
    await downloadTracker.updateDownloads();
    await new Promise((resolve) => setTimeout(resolve, 200));

    const media = await getMedia();

    assert.deepEqual(
      media.downloadStatus?.map(({ title }) => title),
      ['Test.Movie.1080p']
    );
    assert.deepEqual(
      media.downloadStatus4k?.map(({ title }) => title),
      ['Test.Movie.2160p']
    );
  });

  it('shows each with its own request on the downloads page', async () => {
    const { media } = await seedQueue();
    await seedRequest(media, true);

    const [group] = getDownloadServers();
    const downloads = await loadServerDownloads(group);
    await linkDownloads(group, downloads);

    assert.deepEqual(
      downloads.map(({ item }) => [item.is4k, item.requester?.displayName]),
      [
        [false, undefined],
        [true, (await getMedia()).requests[0].requestedBy.displayName],
      ]
    );
  });
});

describe('acting on one copy', () => {
  const target = (media: Media, is4k: boolean) =>
    parseArrTarget(media, { is4k });

  it('removes only the copy it says', async () => {
    const { movie, media } = await seedBoth();

    await removeMediaFromService(media, true);

    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P]);
    assert.deepEqual(await statuses(), [AVAILABLE, DELETED]);
    assert.equal((await getMedia()).externalServiceId, movie.id);

    await removeMediaFromService(await getMedia(), false);

    assert.equal(fake.movies.length, 0);
    assert.deepEqual(await statuses(), [DELETED, DELETED]);
  });

  it('shows the file of the copy', async () => {
    const { media } = await seedBoth();

    const names = async (is4k: boolean) =>
      (await getMediaFiles(media, is4k, false))?.map((file) => file.quality);

    assert.deepEqual(await names(false), ['Bluray-1080p']);
    assert.deepEqual(await names(true), ['Bluray-2160p']);
  });

  it('searches and lists releases for the copy', async () => {
    const { movie, media } = await seedBoth();
    const versionId = movie.copies[1].id;
    const admin = await getRepository(User).findOneByOrFail({ id: 1 });

    await searchAgain(media, target(media, true), admin);
    await searchAgain(media, target(media, false), admin);
    await listReleases(media, target(media, true));

    assert.deepEqual(
      fake
        .callsTo('POST', '/command')
        .map(({ body }) => [body.movieIds, body.movieVersionId]),
      [
        [[movie.id], versionId],
        [[movie.id], 0],
      ]
    );
    assert.equal(
      fake.callsTo('GET', '/release')[0].query.movieVersionId,
      String(versionId)
    );
  });

  it('says when the server has no such copy', async () => {
    const movie = fake.addMovie([{ file: fake.file() }]);
    const media = await seedMedia({
      status: AVAILABLE,
      serviceId: 0,
      externalServiceId: movie.id,
      serviceId4k: 0,
      externalServiceId4k: movie.id,
    });

    await assert.rejects(listReleases(media, target(media, true)), /not in/);
  });

  it('replaces the file of the copy and no other', async () => {
    const { movie, media } = await seedBoth();
    const hdFile = movie.copies[0].file;
    const admin = await getRepository(User).findOneByOrFail({ id: 1 });

    await replaceFile(media, target(media, true), admin, {});

    assert.equal(movie.copies[0].file, hdFile);
    assert.equal(movie.copies[1].file, undefined);
  });

  it('stops the search for the copy of the request', async () => {
    const { movie, media } = await seedBoth();
    const item = await seedRequest(media, true);

    assert.equal(await stopSearching(item), true);

    assert.deepEqual(
      movie.copies.map(({ monitored }) => monitored),
      [true, false]
    );
  });
});

describe('override rules on one server for HD and 4K', () => {
  const addRule = (overrides: Partial<OverrideRule>) =>
    getRepository(OverrideRule).save(
      new OverrideRule({ radarrServiceId: 0, language: 'en', ...overrides })
    );

  it('uses a rule with a profile for the requests of that kind', async () => {
    await addRule({ profileId: PROFILES.HD_720P });

    await ask(true);
    await ask(false);

    assert.deepEqual(profilesOf(fake.movies[0]), [
      PROFILES.ULTRA_HD,
      PROFILES.HD_720P,
    ]);
  });

  it('does not approve 4K by a rule that was made for HD', async () => {
    await addRule({ autoApprove: true });
    const user = await getRepository(User).findOneByOrFail({
      email: 'demo@seerr.dev',
    });
    user.permissions = Permission.REQUEST | Permission.REQUEST_4K;
    await getRepository(User).save(user);

    const uhd = await ask(true, {}, user.email);
    assert.equal(uhd.body.status, MediaRequestStatus.PENDING);
    assert.equal(fake.movies.length, 0);

    const hd = await ask(false, {}, user.email);
    assert.equal(hd.body.status, MediaRequestStatus.APPROVED);

    await addRule({ autoApprove: true, profileId: PROFILES.ULTRA_HD });
    await getRepository(MediaRequest).delete(uhd.body.id);
    const again = await ask(true, {}, user.email);
    assert.equal(again.body.status, MediaRequestStatus.APPROVED);
  });
});

describe('setting up one server for HD and 4K', () => {
  const testServer = async (settings: RadarrSettings) => {
    const { hostname, port, apiKey, useSsl } = settings;
    const agent = await loginAs('admin@seerr.dev');
    return agent
      .post('/settings/radarr/test')
      .send({ hostname, port, apiKey, useSsl })
      .expect(200);
  };

  it('finds out that a server can keep several copies', async () => {
    const { body } = await testServer(fake.settings());

    assert.deepEqual(body.fourK, {
      profileId: PROFILES.ULTRA_HD,
      profiles: [
        { id: PROFILES.ANY, name: 'Any' },
        { id: PROFILES.ULTRA_HD, name: 'Ultra-HD' },
      ],
      hdProfileIds: [PROFILES.HD_720P, PROFILES.HD_1080P],
    });
  });

  it('says nothing about 4K for every other server', async () => {
    const { body } = await testServer(stock.settings());

    assert.equal('fourK' in body, false);
    assert.equal(body.profiles.length, 4);

    fake.broken = /^\/config\/fourk$/;
    assert.equal('fourK' in (await testServer(fake.settings())).body, false);
  });

  it('tells the request window which profiles are for what', async () => {
    const agent = await loginAs('admin@seerr.dev');

    const list = await agent.get('/service/radarr').expect(200);
    assert.equal(list.body[0].serves4k, true);
    assert.equal(list.body[0].active4kProfileId, PROFILES.ULTRA_HD);

    const details = await agent.get('/service/radarr/0').expect(200);
    assert.deepEqual(
      details.body.profiles.map(({ kind }: { kind: string }) => kind),
      ['both', 'hd', 'hd', '4k']
    );

    getSettings().radarr = [fake.settings()];
    const plain = await agent.get('/service/radarr').expect(200);
    assert.equal('serves4k' in plain.body[0], false);
    const plainDetails = await agent.get('/service/radarr/0').expect(200);
    assert.deepEqual(plainDetails.body.profiles[0], {
      id: PROFILES.ANY,
      name: 'Any',
    });
  });
});
