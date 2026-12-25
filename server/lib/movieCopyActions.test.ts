import type { RadarrMovieOptions } from '@server/api/servarr/radarr';
import {
  createRadarr,
  markDownloads,
  removeMovieCopy,
  requestMovieCopy,
  stopMovieCopy,
} from '@server/lib/movieCopyActions';
import type { FakeMovie } from '@server/test/fakeMovieServer';
import {
  FakeMovieServer,
  HD_QUALITY,
  PROFILES,
  UHD_QUALITY,
} from '@server/test/fakeMovieServer';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

const fake = new FakeMovieServer();
const stock = new FakeMovieServer({ severalCopies: false });

before(async () => {
  await fake.start();
  await stock.start();
});
after(async () => {
  await fake.stop();
  await stock.stop();
});
beforeEach(() => {
  fake.reset();
  stock.reset();
});

const options = (
  overrides: Partial<RadarrMovieOptions> = {}
): RadarrMovieOptions => {
  const qualityProfileId = overrides.qualityProfileId ?? PROFILES.HD_1080P;

  return {
    title: 'Test Movie',
    minimumAvailability: 'released',
    tags: [],
    qualityProfileId,
    profileId: qualityProfileId,
    year: 2024,
    rootFolderPath: '/movies',
    tmdbId: 550,
    monitored: true,
    searchNow: true,
    ...overrides,
  };
};

const ask = (
  is4k: boolean,
  overrides: Partial<RadarrMovieOptions> = {},
  server = fake
) =>
  requestMovieCopy(
    createRadarr(server.settingsForBoth()),
    server.settingsForBoth(),
    options({
      qualityProfileId: is4k ? PROFILES.ULTRA_HD : PROFILES.HD_1080P,
      ...overrides,
    }),
    is4k
  );

const remove = (is4k: boolean) =>
  removeMovieCopy(
    createRadarr(fake.settingsForBoth()),
    fake.settingsForBoth(),
    550,
    is4k
  );

const profilesOf = (movie: FakeMovie) =>
  movie.copies.map((copy) => copy.qualityProfileId);

const searches = () =>
  fake
    .callsTo('POST', '/command')
    .map(({ body: { name, movieIds, movieVersionId } }) => ({
      name,
      movieIds,
      movieVersionId,
    }));

// The search of a movie with one copy is not waited for
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('requesting a copy of a movie', () => {
  it('adds a 4K copy next to the HD one and leaves that one alone', async () => {
    const file = fake.file();
    const movie = fake.addMovie([{ file }]);

    await ask(true);

    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P, PROFILES.ULTRA_HD]);
    assert.deepEqual(movie.copies[0], {
      id: 0,
      edition: '',
      qualityProfileId: PROFILES.HD_1080P,
      monitored: true,
      file,
    });
    assert.equal(movie.path, '/movies/Test Movie (2024)');
    assert.deepEqual(fake.changes, ['POST /movieversion', 'POST /command']);
    assert.deepEqual(searches(), [
      {
        name: 'MoviesSearch',
        movieIds: [movie.id],
        movieVersionId: movie.copies[1].id,
      },
    ]);
  });

  it('adds an HD copy next to the 4K one and leaves that one alone', async () => {
    const file = fake.file(UHD_QUALITY);
    const movie = fake.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file },
    ]);

    await ask(false);

    assert.deepEqual(profilesOf(movie), [PROFILES.ULTRA_HD, PROFILES.HD_1080P]);
    assert.equal(movie.copies[0].file, file);
    assert.deepEqual(fake.changes, ['POST /movieversion', 'POST /command']);
  });

  it('adds a movie that is not there with the 4K profile only', async () => {
    await ask(true);

    assert.equal(fake.movies.length, 1);
    assert.deepEqual(profilesOf(fake.movies[0]), [PROFILES.ULTRA_HD]);
    assert.equal(fake.movies[0].copies[0].monitored, true);
    assert.deepEqual(fake.callsTo('POST', '/movie')[0].body.addOptions, {
      searchForMovie: true,
    });
  });

  it('puts the 4K copy where the server keeps 4K copies', async () => {
    fake.fourKFolder = '/movies-4k';

    await ask(true);

    const [movie] = fake.movies;
    assert.deepEqual(
      movie.copies.map(({ qualityProfileId, monitored }) => ({
        qualityProfileId,
        monitored,
      })),
      [
        { qualityProfileId: PROFILES.HD_1080P, monitored: false },
        { qualityProfileId: PROFILES.ULTRA_HD, monitored: true },
      ]
    );

    // A later HD request takes the empty place
    await ask(false);

    assert.equal(movie.copies.length, 2);
    assert.equal(movie.copies[0].monitored, true);
    assert.equal(movie.copies[1].qualityProfileId, PROFILES.ULTRA_HD);
    assert.equal(searches().at(-1)?.movieVersionId, 0);
  });

  it('adds one movie with two copies for two requests at once', async () => {
    await Promise.all([ask(false), ask(true)]);

    assert.equal(fake.movies.length, 1);
    assert.deepEqual(profilesOf(fake.movies[0]).toSorted(), [
      PROFILES.HD_1080P,
      PROFILES.ULTRA_HD,
    ]);
  });

  it('counts a copy that is there as success', async () => {
    fake.addMovie([
      { file: fake.file() },
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    await ask(true);
    await ask(false);

    assert.deepEqual(fake.changes, []);
  });

  it('counts a conflict as success', async () => {
    const movie = fake.addMovie([{ file: fake.file() }]);
    const radarr = createRadarr(fake.settingsForBoth());
    const version = {
      movieId: movie.id,
      qualityProfileId: PROFILES.ULTRA_HD,
      monitored: true,
    };

    assert.equal(
      await radarr.addMovieVersion(version),
      movie.copies.at(-1)?.id
    );
    assert.equal(await radarr.addMovieVersion(version), undefined);
    assert.equal(movie.copies.length, 2);
  });

  it('goes on with an unmonitored copy without changing the other', async () => {
    const movie = fake.addMovie([
      { file: fake.file() },
      { qualityProfileId: PROFILES.ULTRA_HD, monitored: false },
    ]);

    await ask(true);

    assert.equal(movie.copies[1].monitored, true);
    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P, PROFILES.ULTRA_HD]);
    assert.deepEqual(fake.changes, [
      'PUT /movieversion/monitor',
      'POST /command',
    ]);
  });

  it('does not search when the server is set to not search', async () => {
    fake.addMovie([{ file: fake.file() }]);

    await ask(true, { searchNow: false });

    assert.deepEqual(fake.changes, ['POST /movieversion']);
  });

  it('does not search for a movie that is not out yet', async () => {
    fake.addMovie([{}], { isAvailable: false });

    await ask(true);

    assert.deepEqual(fake.changes, ['POST /movieversion']);
  });

  it('adds the tags of the request to those of the movie', async () => {
    const movie = fake.addMovie([{ file: fake.file() }], { tags: [2] });

    await ask(true, { tags: [2, 3], searchNow: false });

    assert.deepEqual(movie.tags, [2, 3]);
    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P, PROFILES.ULTRA_HD]);
  });

  it('keeps the cut the movie is limited to', async () => {
    const movie = fake.addMovie([{ edition: "Director's Cut" }]);

    await ask(true);

    assert.equal(movie.copies[1].edition, "Director's Cut");
  });

  it('never gives an HD request a profile that takes 4K', async () => {
    const movie = fake.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    for (const qualityProfileId of [PROFILES.ULTRA_HD, PROFILES.ANY]) {
      movie.copies.splice(1);
      await ask(false, { qualityProfileId });
      assert.deepEqual(profilesOf(movie), [
        PROFILES.ULTRA_HD,
        PROFILES.HD_1080P,
      ]);
    }
  });

  it('refuses an HD request when the HD profile of the server takes 4K', async () => {
    const settings = fake.settingsForBoth({ activeProfileId: PROFILES.ANY });

    await assert.rejects(
      requestMovieCopy(
        createRadarr(settings),
        settings,
        options({ qualityProfileId: PROFILES.ANY }),
        false
      ),
      /takes 4K too/
    );
    assert.deepEqual(fake.changes, []);
  });

  it('gives a 4K request the 4K profile when it names another one', async () => {
    const movie = fake.addMovie([{ file: fake.file() }]);

    await ask(true, { qualityProfileId: PROFILES.HD_720P });

    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P, PROFILES.ULTRA_HD]);
  });

  it('fails on a server that keeps one copy and changes nothing', async () => {
    const movie = stock.addMovie([{ file: stock.file() }]);

    await assert.rejects(ask(true, {}, stock), /one copy of a movie/);

    assert.deepEqual(profilesOf(movie), [PROFILES.HD_1080P]);
    assert.deepEqual(stock.changes, ['POST /movieversion']);
  });

  it('searches for a movie with one copy as always', async () => {
    const movie = fake.addMovie([{}]);

    await ask(false);
    await settle();

    assert.deepEqual(searches(), [
      { name: 'MoviesSearch', movieIds: [movie.id], movieVersionId: undefined },
    ]);
  });
});

describe('removing a copy of a movie', () => {
  it('removes the 4K copy and keeps the HD one', async () => {
    const file = fake.file();
    const movie = fake.addMovie([
      { file },
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    await remove(true);

    assert.equal(fake.movies.length, 1);
    assert.deepEqual(movie.copies.length, 1);
    assert.equal(movie.copies[0].file, file);
    assert.equal(movie.copies[0].monitored, true);
  });

  it('empties the first copy and keeps the other one', async () => {
    const file = fake.file(UHD_QUALITY);
    const movie = fake.addMovie([
      { file: fake.file() },
      { qualityProfileId: PROFILES.ULTRA_HD, file },
    ]);

    await remove(false);

    assert.equal(fake.movies.length, 1);
    assert.equal(movie.copies[0].file, undefined);
    assert.equal(movie.copies[0].monitored, false);
    assert.equal(movie.copies[1].file, file);
    assert.equal(movie.copies[1].monitored, true);
    // Unmonitored before the file goes, or it could be downloaded again
    assert.deepEqual(
      fake.changes.map((change) => change.replace(/\d+$/, '')),
      ['PUT /movie/editor', 'DELETE /moviefile/']
    );
  });

  it('removes the movie with its only copy', async () => {
    fake.addMovie([
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    await remove(true);

    assert.equal(fake.movies.length, 0);
  });

  it('removes the movie when only an empty place would be left', async () => {
    fake.addMovie([
      { monitored: false },
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);

    await remove(true);

    assert.equal(fake.movies.length, 0);
  });

  it('keeps a movie that has no copy of the kind', async () => {
    fake.addMovie([{ file: fake.file() }]);

    await remove(true);

    assert.equal(fake.movies.length, 1);
    assert.deepEqual(fake.changes, []);
  });

  it('removes nothing when the profiles cannot be read', async () => {
    fake.addMovie([
      { file: fake.file() },
      { qualityProfileId: PROFILES.ULTRA_HD, file: fake.file(UHD_QUALITY) },
    ]);
    fake.broken = /^\/qualityprofile$/;

    await assert.rejects(remove(true));

    assert.deepEqual(fake.changes, []);
  });
});

describe('stopping the search for a copy', () => {
  const stop = (movie: FakeMovie, is4k: boolean) =>
    stopMovieCopy(
      createRadarr(fake.settingsForBoth()),
      fake.settingsForBoth(),
      movie.id,
      is4k
    );

  it('only stops the copy it is about', async () => {
    const movie = fake.addMovie([{}, { qualityProfileId: PROFILES.ULTRA_HD }]);

    assert.equal(await stop(movie, true), true);
    assert.deepEqual(
      movie.copies.map(({ monitored }) => monitored),
      [true, false]
    );

    movie.copies[1].monitored = true;
    assert.equal(await stop(movie, false), true);
    assert.deepEqual(
      movie.copies.map(({ monitored }) => monitored),
      [false, true]
    );
  });

  it('says when there is no such copy', async () => {
    const movie = fake.addMovie([{}]);

    assert.equal(await stop(movie, true), false);
    assert.equal(movie.copies[0].monitored, true);
  });
});

describe('which copy a download is for', () => {
  const mark = async (
    downloads: Parameters<typeof markDownloads>[2]
  ): Promise<boolean[]> =>
    (
      await markDownloads(
        createRadarr(fake.settingsForBoth()),
        fake.settingsForBoth(),
        downloads
      )
    ).map(({ is4k }) => is4k);

  it('goes by the copy it was grabbed for, not by the release', async () => {
    const movie = fake.addMovie([{}, { qualityProfileId: PROFILES.ULTRA_HD }]);

    assert.deepEqual(
      await mark([
        {
          movieId: movie.id,
          movieVersionId: 0,
          quality: { quality: UHD_QUALITY },
        },
        {
          movieId: movie.id,
          movieVersionId: movie.copies[1].id,
          quality: { quality: HD_QUALITY },
        },
      ]),
      [false, true]
    );
  });

  it('goes by the release when nobody grabbed it for a copy', async () => {
    const movie = fake.addMovie([{}, { qualityProfileId: PROFILES.ULTRA_HD }]);

    assert.deepEqual(
      await mark([
        { movieId: movie.id, quality: { quality: HD_QUALITY } },
        {
          movieId: movie.id,
          movieVersionId: null,
          quality: { quality: UHD_QUALITY },
        },
        { quality: { quality: UHD_QUALITY } },
      ]),
      [false, true, true]
    );
  });

  it('goes by the one copy of a movie', async () => {
    const hd = fake.addMovie([{}]);
    const uhd = fake.addMovie([{ qualityProfileId: PROFILES.ULTRA_HD }], {
      tmdbId: 551,
    });

    assert.deepEqual(
      await mark([
        { movieId: hd.id, quality: { quality: UHD_QUALITY } },
        { movieId: uhd.id, quality: { quality: HD_QUALITY } },
      ]),
      [false, true]
    );
  });

  it('reads the library once for a long queue', async () => {
    const movies = Array.from({ length: 25 }, (_, i) =>
      fake.addMovie([{}], { tmdbId: 1000 + i })
    );

    await mark(movies.map(({ id }) => ({ movieId: id })));

    assert.equal(fake.callsTo('GET', '/movie').length, 1);
    assert.equal(
      fake.calls.filter(({ path }) => /^\/movie\/\d+$/.test(path)).length,
      0
    );
  });
});
