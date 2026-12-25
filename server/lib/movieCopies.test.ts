import type {
  RadarrMovie,
  RadarrQualityProfile,
} from '@server/api/servarr/radarr';
import {
  ProfileKinds,
  getDefaultRadarr,
  getMovieCopies,
  getMovieCopyState,
  getProfileKind,
  getRequestProfileId,
  servesBoth,
  takesRequests,
} from '@server/lib/movieCopies';
import type { RadarrSettings } from '@server/lib/settings';
import Settings from '@server/lib/settings';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const HD = 4;
const UHD = 5;
const ANY = 1;

const profile = (
  id: number,
  ...resolutions: number[]
): RadarrQualityProfile => ({
  id,
  name: `Profile ${id}`,
  items: [720, 1080, 2160].map((resolution) => ({
    quality: { resolution },
    items: [],
    allowed: resolutions.includes(resolution),
  })),
});

const server = (overrides: Partial<RadarrSettings> = {}): RadarrSettings =>
  ({
    id: 0,
    name: 'Movies',
    activeProfileId: HD,
    is4k: false,
    isDefault: true,
    ...overrides,
  }) as RadarrSettings;

const both = (overrides: Partial<RadarrSettings> = {}) =>
  server({ serves4k: true, active4kProfileId: UHD, ...overrides });

const kinds = new ProfileKinds(both(), [
  profile(ANY, 720, 1080, 2160),
  profile(3, 720),
  profile(HD, 1080),
  profile(UHD, 2160),
  profile(6, 2160),
]);

const file = (resolution: number, movieVersionId?: number) =>
  ({
    id: 1,
    movieVersionId,
    quality: { quality: { id: 1, name: '', resolution } },
  }) as RadarrMovie['movieFile'];

const movie = (overrides: Partial<RadarrMovie>): RadarrMovie =>
  ({
    id: 1,
    tmdbId: 550,
    qualityProfileId: HD,
    monitored: true,
    hasFile: !!overrides.movieFile,
    tags: [],
    ...overrides,
  }) as RadarrMovie;

const states = (overrides: Partial<RadarrMovie>) => {
  const copies = getMovieCopies(movie(overrides), kinds);

  return {
    hd: getMovieCopyState(copies, false),
    uhd: getMovieCopyState(copies, true),
  };
};

const available = { hasFile: true, monitored: true };
const wanted = { hasFile: false, monitored: true };

describe('what a quality profile is for', () => {
  it('goes by the qualities it takes', () => {
    assert.equal(getProfileKind(profile(1, 720, 1080)), 'hd');
    assert.equal(getProfileKind(profile(1, 2160)), '4k');
    assert.equal(getProfileKind(profile(1, 1080, 2160)), 'both');
  });

  it('goes by the group and not by the qualities in it', () => {
    const group = (allowed: boolean): RadarrQualityProfile => ({
      id: 1,
      name: 'Groups',
      items: [
        { quality: { resolution: 1080 }, items: [], allowed: true },
        { items: [{ quality: { resolution: 2160 } }], allowed },
      ],
    });

    assert.equal(getProfileKind(group(false)), 'hd');
    assert.equal(getProfileKind(group(true)), 'both');
  });

  it('counts a profile it knows nothing about as one for both', () => {
    assert.equal(getProfileKind(undefined), 'both');
    assert.equal(getProfileKind({ id: 1, name: 'No qualities' }), 'both');
    assert.equal(kinds.get(99), 'both');
  });

  it('counts the 4K profile of the server as 4K, whatever it takes', () => {
    const mixed = [profile(ANY, 1080, 2160)];

    assert.equal(
      new ProfileKinds(both({ active4kProfileId: ANY }), mixed).get(ANY),
      '4k'
    );
    assert.equal(new ProfileKinds(server(), mixed).get(ANY), 'both');
  });

  it('allows an HD request no profile that takes 4K', () => {
    assert.deepEqual(
      [ANY, HD, UHD, 99].map((id) => kinds.allows(id, false)),
      [false, true, false, false]
    );
    assert.deepEqual(
      [ANY, HD, UHD, 6].map((id) => kinds.allows(id, true)),
      [false, false, true, true]
    );
  });
});

describe('which copy is the 4K one', () => {
  it('counts the one copy of a movie for one status only', () => {
    assert.deepEqual(states({ movieFile: file(1080) }), {
      hd: available,
      uhd: undefined,
    });
    assert.deepEqual(states({ qualityProfileId: UHD, movieFile: file(2160) }), {
      hd: undefined,
      uhd: available,
    });
  });

  it('goes by the profile and not by the file, as with two servers', () => {
    assert.deepEqual(states({ movieFile: file(2160) }), {
      hd: available,
      uhd: undefined,
    });
    assert.deepEqual(states({ qualityProfileId: UHD, movieFile: file(1080) }), {
      hd: undefined,
      uhd: available,
    });
  });

  it('goes by the file when the profile takes both', () => {
    assert.deepEqual(states({ qualityProfileId: ANY, movieFile: file(2160) }), {
      hd: undefined,
      uhd: available,
    });
    assert.deepEqual(states({ qualityProfileId: ANY, movieFile: file(1080) }), {
      hd: available,
      uhd: undefined,
    });
    assert.deepEqual(states({ qualityProfileId: ANY }), {
      hd: wanted,
      uhd: undefined,
    });
  });

  it('goes by the width of the picture when the quality is not known', () => {
    const wide = {
      id: 1,
      mediaInfo: { resolution: '3840x1600' },
    } as unknown as RadarrMovie['movieFile'];

    assert.deepEqual(states({ qualityProfileId: ANY, movieFile: wide }), {
      hd: undefined,
      uhd: available,
    });
  });

  it('counts the copies next to the first one on their own', () => {
    const version = {
      id: 7,
      movieId: 1,
      qualityProfileId: UHD,
      monitored: true,
      hasFile: false,
    };

    assert.deepEqual(
      states({ movieFile: file(1080, 0), versions: [version] }),
      { hd: available, uhd: wanted }
    );
    // The movie shows the file of the other copy when its own is missing
    assert.deepEqual(
      states({
        movieFile: file(2160, 7),
        versions: [{ ...version, hasFile: true, movieFile: file(2160, 7) }],
      }),
      { hd: wanted, uhd: available }
    );
  });

  it('does not count an empty place that nobody wants filled', () => {
    const versions = [
      {
        id: 7,
        movieId: 1,
        qualityProfileId: UHD,
        monitored: true,
        hasFile: true,
      },
    ];

    assert.deepEqual(states({ monitored: false, versions }), {
      hd: undefined,
      uhd: available,
    });
    // The only copy is reported as every server reports it
    assert.deepEqual(states({ monitored: false }), {
      hd: { hasFile: false, monitored: false },
      uhd: undefined,
    });
  });
});

describe('which server gets the 4K requests', () => {
  const hd = server({ id: 0 });
  const shared = both({ id: 1 });
  const uhd = server({ id: 2, is4k: true });

  it('is the default 4K server when there is one', () => {
    assert.equal(getDefaultRadarr([shared, uhd], true)?.id, 2);
  });

  it('is the server that takes both when there is none', () => {
    const other = both({ id: 3, isDefault: false });

    assert.equal(getDefaultRadarr([other, shared], true)?.id, 1);
    assert.equal(getDefaultRadarr([hd, other], true)?.id, 3);
    assert.equal(
      getDefaultRadarr([shared, { ...uhd, isDefault: false }], true)?.id,
      1
    );
  });

  it('is no server without the setting', () => {
    assert.equal(getDefaultRadarr([hd], true), undefined);
    assert.equal(
      getDefaultRadarr([hd, { ...uhd, isDefault: false }], true),
      undefined
    );
    assert.equal(takesRequests(hd, true), false);
  });

  it('never changes where HD requests go', () => {
    assert.equal(getDefaultRadarr([uhd, shared], false)?.id, 1);
    assert.equal(
      getDefaultRadarr([both({ isDefault: false })], false),
      undefined
    );
    assert.equal(getRequestProfileId(shared, false), HD);
    assert.equal(getRequestProfileId(shared, true), UHD);
    assert.equal(getRequestProfileId(uhd, true), HD);
  });

  it('needs a 4K profile, and is nothing for a 4K server', () => {
    assert.equal(servesBoth(shared), true);
    assert.equal(servesBoth(both({ active4kProfileId: undefined })), false);
    assert.equal(servesBoth(both({ is4k: true })), false);
    assert.equal(servesBoth(hd), false);
  });

  it('decides whether 4K can be requested at all', () => {
    const can4k = (...radarr: RadarrSettings[]) =>
      new Settings({ radarr } as ConstructorParameters<typeof Settings>[0])
        .fullPublicSettings.movie4kEnabled;

    assert.equal(can4k(hd), false);
    assert.equal(can4k(hd, { ...uhd, isDefault: false }), false);
    assert.equal(can4k(hd, uhd), true);
    assert.equal(can4k(shared), true);
  });
});
