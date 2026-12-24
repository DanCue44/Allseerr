import type { PlexLibraryItem } from '@server/api/plexapi';
import PlexAPI from '@server/api/plexapi';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { plexFullScanner } from '@server/lib/scanners/plex';
import type { RadarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import { runWithMockTimers } from '@server/test/runWithMockTimers';
import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

const TMDB_ID = 6200;

let resolutions: string[] = [];

mock.method(PlexAPI.prototype, 'getLibraries', async () => []);
mock.method(
  PlexAPI.prototype,
  'getLibraryContents',
  async (_id: string, options: { offset?: number }) => ({
    totalSize: 1,
    items: options.offset
      ? []
      : [
          {
            ratingKey: 'movie-1',
            title: 'Test Movie',
            guid: 'plex://movie/test-movie',
            Guid: [{ id: `tmdb://${TMDB_ID}` }],
            addedAt: 1700000000,
            updatedAt: 1700000000,
            type: 'movie',
            Media: resolutions.map(
              (videoResolution) =>
                ({ videoResolution }) as PlexLibraryItem['Media'][number]
            ),
          } satisfies PlexLibraryItem,
        ],
  })
);

setupTestDb();

const scan = async (files: string[], with4kServer: boolean) => {
  resolutions = files;
  getSettings().radarr = with4kServer ? [{ is4k: true } as RadarrSettings] : [];

  await runWithMockTimers(() => plexFullScanner.run());

  return getRepository(Media).findOneOrFail({
    where: { tmdbId: TMDB_ID, mediaType: MediaType.MOVIE },
  });
};

describe('Plex Scanner, movies with several versions', () => {
  beforeEach(async () => {
    getSettings().plex.libraries = [
      { id: '1', name: 'Movies', enabled: true, type: 'movie' },
    ];
    await getRepository(Media).save(
      new Media({
        tmdbId: TMDB_ID,
        mediaType: MediaType.MOVIE,
        status: MediaStatus.PROCESSING,
        status4k: MediaStatus.PROCESSING,
      })
    );
  });

  it('marks both available when one item holds 1080p and 4K', async () => {
    const media = await scan(['1080', '4k'], true);

    assert.strictEqual(media.status, MediaStatus.AVAILABLE);
    assert.strictEqual(media.status4k, MediaStatus.AVAILABLE);
  });

  it('leaves the standard request open when there is only 4K', async () => {
    const media = await scan(['4k'], true);

    assert.strictEqual(media.status, MediaStatus.PROCESSING);
    assert.strictEqual(media.status4k, MediaStatus.AVAILABLE);
  });

  it('counts a 4K file as standard without a 4K Radarr', async () => {
    const media = await scan(['4k'], false);

    assert.strictEqual(media.status, MediaStatus.AVAILABLE);
  });
});
