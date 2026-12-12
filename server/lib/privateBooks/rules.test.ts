import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MediaRequestStatus, MediaStatus } from '@server/constants/media';
import {
  absTagPermissions,
  canSeePrivateBook,
  isPrivateTag,
  itemTags,
  maskMediaJson,
  matchPrivateSubjects,
  normalizePrivateBooksSettings,
  privateTag,
  sameTagPermissions,
} from './rules';

describe('private book tags', () => {
  it('names one tag per book and recognizes only those', () => {
    assert.equal(privateTag(12), 'allseerr-p12');
    assert.ok(isPrivateTag('allseerr-p12'));
    assert.ok(!isPrivateTag('allseerr-pizza'));
    assert.ok(!isPrivateTag('Politics'));
  });

  it('keeps an item own tags and swaps stale private tags', () => {
    assert.deepEqual(itemTags(['Favorites', 'allseerr-p3'], 'allseerr-p7'), [
      'Favorites',
      'allseerr-p7',
    ]);
    assert.deepEqual(itemTags(['Favorites', 'allseerr-p3'], null), [
      'Favorites',
    ]);
  });
});

describe('absTagPermissions', () => {
  const tags = ['allseerr-p1', 'allseerr-p2', 'allseerr-p3'];

  it('hides every private book an account has not opened', () => {
    assert.deepEqual(
      absTagPermissions(
        { accessAllTags: true },
        tags,
        new Set(['allseerr-p2'])
      ),
      {
        accessAllTags: false,
        selectedTagsNotAccessible: true,
        itemTagsSelected: ['allseerr-p1', 'allseerr-p3'],
      }
    );
  });

  it('gives back full access when nothing is hidden', () => {
    assert.deepEqual(
      absTagPermissions(
        {
          accessAllTags: false,
          selectedTagsNotAccessible: true,
          itemTagsSelected: ['allseerr-p1'],
        },
        tags,
        'all'
      ),
      {
        accessAllTags: true,
        selectedTagsNotAccessible: false,
        itemTagsSelected: [],
      }
    );
  });

  it('keeps tags an admin blocked by hand', () => {
    assert.deepEqual(
      absTagPermissions(
        {
          accessAllTags: false,
          selectedTagsNotAccessible: true,
          itemTagsSelected: ['Kids', 'allseerr-p9'],
        },
        ['allseerr-p1'],
        new Set()
      ),
      {
        accessAllTags: false,
        selectedTagsNotAccessible: true,
        itemTagsSelected: ['Kids', 'allseerr-p1'],
      }
    );
  });

  it('leaves an account limited to allowed tags alone', () => {
    assert.equal(
      absTagPermissions(
        { accessAllTags: false, selectedTagsNotAccessible: false },
        tags,
        new Set()
      ),
      null
    );
  });

  it('compares settings regardless of order', () => {
    assert.ok(
      sameTagPermissions(
        {
          accessAllTags: false,
          selectedTagsNotAccessible: true,
          itemTagsSelected: ['b', 'a'],
        },
        {
          accessAllTags: false,
          selectedTagsNotAccessible: true,
          itemTagsSelected: ['a', 'b'],
        }
      )
    );
    assert.ok(
      sameTagPermissions(
        { accessAllTags: true, itemTagsSelected: ['stale'] },
        {
          accessAllTags: true,
          selectedTagsNotAccessible: false,
          itemTagsSelected: [],
        }
      )
    );
  });
});

describe('subject rules', () => {
  it('matches book subjects the way blocked genres do', () => {
    const settings = normalizePrivateBooksSettings({
      subjects: 'Political science, Elections',
    });

    assert.equal(settings.subjects, 'political science,elections');
    assert.deepEqual(
      matchPrivateSubjects(['History', 'Political science'], settings),
      ['political science']
    );
    assert.deepEqual(matchPrivateSubjects(['Romance'], settings), []);
    assert.deepEqual(matchPrivateSubjects(undefined, settings), []);
  });

  it('lets requesters choose by default', () => {
    assert.equal(
      normalizePrivateBooksSettings(undefined).requesterChoice,
      true
    );
    assert.equal(
      normalizePrivateBooksSettings({ requesterChoice: false }).requesterChoice,
      false
    );
  });
});

describe('who sees a private book', () => {
  const book = { openedBy: new Set([60]) };

  it('shows it to its openers, to people who see all and to jobs', () => {
    assert.ok(canSeePrivateBook(book, { id: 60, seesAll: false }));
    assert.ok(canSeePrivateBook(book, { id: 2, seesAll: true }));
    assert.ok(canSeePrivateBook(book, undefined));
    assert.ok(!canSeePrivateBook(book, { id: 2, seesAll: false }));
    assert.ok(canSeePrivateBook(undefined, { id: 2, seesAll: false }));
  });

  it('shows anyone else a book the server never had, with their own requests', () => {
    const masked = maskMediaJson(
      {
        id: 5,
        mediaType: 'book',
        olId: 'OL1W',
        status: MediaStatus.AVAILABLE,
        statusAudio: MediaStatus.AVAILABLE,
        absEbookItemId: 'li_1',
        requests: [
          {
            requestedBy: { id: 60 },
            status: MediaRequestStatus.COMPLETED,
            isAudiobook: true,
          },
          {
            requestedBy: { id: 2 },
            status: MediaRequestStatus.APPROVED,
            isAudiobook: true,
          },
        ],
      },
      2
    );

    assert.equal(masked.status, MediaStatus.UNKNOWN);
    assert.equal(masked.statusAudio, MediaStatus.PROCESSING);
    assert.equal(masked.olId, 'OL1W');
    assert.equal(masked.absEbookItemId, undefined);
    assert.equal((masked.requests as unknown[]).length, 1);
  });
});
