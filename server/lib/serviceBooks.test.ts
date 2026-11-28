import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import OpenLibrary from '@server/api/openlibrary';
import type {
  OlAuthorSearchResponse,
  OlSearchResponse,
} from '@server/api/openlibrary/interfaces';
import type { ChaptarrBook } from '@server/api/servarr/chaptarr';
import ChaptarrAPI from '@server/api/servarr/chaptarr';
import {
  getServiceBookSource,
  isServiceBookId,
} from '@server/constants/bookIds';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import {
  GenreBlockedError,
  InvalidBookRequestError,
  MediaRequest,
} from '@server/entity/MediaRequest';
import { User } from '@server/entity/User';
import { searchBooks } from '@server/lib/bookSearch';
import { pickServiceBook } from '@server/lib/chaptarrRequests';
import { emptyBlockedGenres } from '@server/lib/genreBlock';
import { addBookToLazyLibrarian } from '@server/lib/lazyLibrarianRequests';
import { Permission } from '@server/lib/permissions';
import {
  getServiceBookCover,
  mapServiceBookDetails,
  pickServiceBookResults,
  resetServiceBookCache,
  searchServiceBooks,
} from '@server/lib/serviceBooks';
import type { ChaptarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import type { BookResult } from '@server/models/Search';
import { setupTestDb } from '@server/test/db';

mock.method(MediaRequest, 'sendNotification', async () => undefined);

const serviceBook = (overrides: Partial<ChaptarrBook>): ChaptarrBook => ({
  title: 'Mazywood',
  foreignBookId: 'hc:1001',
  monitored: false,
  author: { authorName: 'Tananarive Due', foreignAuthorId: 'hc:a1' },
  ...overrides,
});

const olResult = (overrides: Partial<BookResult>): BookResult => ({
  id: 'OL1W',
  mediaType: 'book',
  title: 'The Good House',
  authorName: 'Tananarive Due',
  posterPath: null,
  ...overrides,
});

describe('book service ids', () => {
  it('tells service work ids from OpenLibrary work ids', () => {
    assert.strictEqual(isServiceBookId('hc:194793'), true);
    assert.strictEqual(isServiceBookId('gr:3060926'), true);
    assert.strictEqual(isServiceBookId('OL45804W'), false);
    assert.strictEqual(isServiceBookId('hc-4521'), false);
    assert.strictEqual(isServiceBookId('hc:'), false);
    assert.strictEqual(isServiceBookId('hc:1/../x'), false);
    assert.strictEqual(isServiceBookId('javascript:alert(1)'), false);
    assert.strictEqual(isServiceBookId(undefined), false);
  });

  it('names the metadata source of an id', () => {
    assert.strictEqual(getServiceBookSource('hc:1'), 'Hardcover');
    assert.strictEqual(getServiceBookSource('xx:1'), undefined);
    assert.strictEqual(getServiceBookSource('OL1W'), undefined);
  });

  it('picks only the looked up work, never another book', () => {
    const exact = serviceBook({ foreignBookId: 'hc:7' });
    const other = serviceBook({ foreignBookId: 'hc:8', title: 'Other' });

    assert.strictEqual(pickServiceBook([other, exact], 'hc:7'), exact);
    assert.strictEqual(pickServiceBook([other], 'hc:7'), undefined);
    // Talearr keeps some library books under another provider's work id
    const library = serviceBook({
      foreignBookId: 'gr:55',
      hardcoverBookId: '7',
    });
    assert.strictEqual(pickServiceBook([other, library], 'hc:7'), library);
  });

  it('takes the one work a Goodreads id resolves to', () => {
    // Talearr answers a gr: lookup with that book under its Hardcover id
    const resolved = serviceBook({ foreignBookId: 'hc:2606182' });
    const again = serviceBook({ foreignBookId: 'hc:2606182' });
    const other = serviceBook({ foreignBookId: 'hc:8', title: 'Other' });

    assert.strictEqual(
      pickServiceBook([resolved, again], 'gr:282697663'),
      resolved
    );
    assert.strictEqual(pickServiceBook([resolved, other], 'gr:1'), undefined);
    assert.strictEqual(pickServiceBook([], 'gr:1'), undefined);
  });
});

describe('pickServiceBookResults', () => {
  it('adds the books OpenLibrary did not return, in lookup order', () => {
    const picks = pickServiceBookResults({
      openLibrary: [olResult({})],
      serviceBooks: [
        serviceBook({}),
        serviceBook({
          foreignBookId: 'hc:1002',
          title: 'Compulsory',
          author: { authorName: 'Martha Wells', foreignAuthorId: 'hc:a2' },
        }),
      ],
    });

    assert.deepStrictEqual(
      picks.map((pick) => pick.id),
      ['hc:1001', 'hc:1002']
    );
  });

  it('leaves out books OpenLibrary returned, by title and author', () => {
    const picks = pickServiceBookResults({
      openLibrary: [olResult({}), olResult({ id: 'OL2W', title: 'Mazywood' })],
      serviceBooks: [
        serviceBook({}),
        // A subtitle or series does not make it another book
        serviceBook({
          foreignBookId: 'hc:1003',
          title: 'The Good House: A Novel',
        }),
      ],
    });

    assert.deepStrictEqual(picks, []);
  });

  it('keeps a book of the same title by another author', () => {
    const picks = pickServiceBookResults({
      openLibrary: [olResult({ title: 'Crownfall', authorName: 'Someone' })],
      serviceBooks: [
        serviceBook({
          title: 'Crownfall',
          author: { authorName: 'Michael Vadney', foreignAuthorId: 'hc:a3' },
        }),
      ],
    });

    assert.deepStrictEqual(
      picks.map((pick) => pick.id),
      ['hc:1001']
    );
  });

  it('shows a book under the OpenLibrary work its metadata names', () => {
    const picks = pickServiceBookResults({
      openLibrary: [olResult({ id: 'OL9W', title: 'Something Else' })],
      serviceBooks: [
        serviceBook({ openLibraryWorkId: 'ol:OL77W' }),
        // Already on the page under its OpenLibrary id
        serviceBook({
          foreignBookId: 'hc:2',
          title: 'Unrelated',
          openLibraryWorkId: 'OL9W',
        }),
      ],
    });

    assert.deepStrictEqual(
      picks.map((pick) => pick.id),
      ['OL77W']
    );
  });

  it('shows a tracked book under the id Allseerr keeps it on', () => {
    const picks = pickServiceBookResults({
      openLibrary: [],
      serviceBooks: [serviceBook({})],
      linkedIds: new Map([['hc:1001', 'OL5W']]),
    });

    assert.deepStrictEqual(
      picks.map((pick) => pick.id),
      ['OL5W']
    );
  });

  it('drops repeats, unusable ids and results past the limit', () => {
    const picks = pickServiceBookResults({
      openLibrary: [],
      serviceBooks: [
        serviceBook({ mediaType: 'ebook' }),
        serviceBook({ mediaType: 'audiobook' }),
        serviceBook({ foreignBookId: '12345', title: 'Bare Id' }),
        serviceBook({ foreignBookId: 'hc:3', title: 'Engines of Reason' }),
        serviceBook({ foreignBookId: 'hc:4', title: 'The Forsaken Planet' }),
      ],
      limit: 2,
    });

    assert.deepStrictEqual(
      picks.map((pick) => pick.id),
      ['hc:1001', 'hc:3']
    );
  });
});

describe('service book details', () => {
  it('reads the cover, overview and genres of a lookup result', () => {
    const book = serviceBook({
      overview: '<p>A <b>haunted</b> town.</p><p>Second.</p>',
      releaseDate: '2026-02-03T00:00:00Z',
      genres: ['Horror', 'Ghosts'],
      pageCount: 320,
      ratings: { votes: 12, value: 4.2 },
      images: [
        { coverType: 'Cover', url: '/MediaCover/1.jpg' },
        { coverType: 'Cover', remoteUrl: 'https://assets.example/c.jpg' },
      ],
    });
    const details = mapServiceBookDetails('hc:1001', book);

    assert.strictEqual(details.olId, 'hc:1001');
    assert.strictEqual(details.title, 'Mazywood');
    assert.deepStrictEqual(details.authors, [
      { id: '', name: 'Tananarive Due' },
    ]);
    assert.strictEqual(details.description, 'A haunted town.\n\nSecond.');
    assert.strictEqual(details.firstPublishYear, 2026);
    assert.strictEqual(details.pageCount, 320);
    assert.strictEqual(details.posterPath, 'https://assets.example/c.jpg');
    assert.deepStrictEqual(details.subjects, ['Horror', 'Ghosts']);
  });

  it('falls back to the remote cover and to none', () => {
    assert.strictEqual(
      getServiceBookCover(
        serviceBook({ remoteCover: 'https://assets.example/r.jpg' })
      ),
      'https://assets.example/r.jpg'
    );
    assert.strictEqual(getServiceBookCover(serviceBook({})), null);
  });
});

describe('addBookToLazyLibrarian', () => {
  it('refuses a book only Talearr or Chaptarr knows', async () => {
    const lazyLibrarian = {
      getAllBooks: async () => [],
    } as unknown as Parameters<typeof addBookToLazyLibrarian>[0];

    await assert.rejects(
      addBookToLazyLibrarian(lazyLibrarian, { olId: 'hc:1001' }),
      /cannot be sent to LazyLibrarian/
    );
  });
});

const server: ChaptarrSettings = {
  id: 0,
  name: 'Talearr',
  hostname: 'talearr',
  port: 8790,
  apiKey: 'test-key',
  useSsl: false,
  activeProfileId: 1,
  activeProfileName: 'E-Book',
  activeDirectory: '/ebooks',
  activeMetadataProfileId: 2,
  activeMetadataProfileName: 'Ebook Default',
  activeAudiobookProfileId: 2,
  activeAudiobookProfileName: 'Audiobook',
  activeAudiobookMetadataProfileId: 1,
  activeAudiobookMetadataProfileName: 'Audiobook Default',
  activeAudiobookDirectory: '/audiobooks',
  tags: [],
  is4k: false,
  isDefault: true,
  syncEnabled: true,
  preventSearch: false,
  tagRequests: false,
  overrideRule: [],
};

let lookupResults: Record<string, ChaptarrBook[]> = {};
let lookupDelayMs = 0;
const lookupMock = mock.method(
  ChaptarrAPI.prototype,
  'lookupBooks',
  async (term: string) => {
    if (lookupDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, lookupDelayMs));
    }
    return lookupResults[term] ?? [];
  }
).mock;

mock.method(
  OpenLibrary.prototype,
  'searchBooks',
  async (): Promise<OlSearchResponse> => ({
    numFound: 1,
    start: 0,
    docs: [
      {
        key: '/works/OL1W',
        title: 'The Good House',
        author_name: ['Tananarive Due'],
      },
    ],
  })
);
mock.method(
  OpenLibrary.prototype,
  'searchAuthors',
  async (): Promise<OlAuthorSearchResponse> => ({
    numFound: 0,
    start: 0,
    docs: [],
  })
);

const useBookService = (bookService: 'talearr' | 'lazylibrarian') => {
  const settings = getSettings();
  settings.chaptarr = bookService === 'talearr' ? [{ ...server }] : [];
  const lazyLibrarian = settings.lazylibrarian as Record<string, unknown>;
  for (const key of Object.keys(lazyLibrarian)) {
    delete lazyLibrarian[key];
  }
  if (bookService === 'lazylibrarian') {
    Object.assign(lazyLibrarian, {
      hostname: 'lazylibrarian',
      port: 5299,
      apiKey: 'test-key',
    });
  }
  settings.main.bookService = bookService;
};

describe('book search with the book service', () => {
  setupTestDb();

  beforeEach(() => {
    resetServiceBookCache();
    lookupResults = {};
    lookupDelayMs = 0;
    lookupMock.resetCalls();
    useBookService('talearr');
  });

  afterEach(() => {
    getSettings().main.blockedGenres = emptyBlockedGenres();
  });

  it('adds Talearr books after the OpenLibrary ones, with their status', async () => {
    lookupResults['due'] = [
      serviceBook({ title: 'The Good House' }),
      serviceBook({}),
    ];
    await getRepository(Media).save(
      new Media({
        olId: 'hc:1001',
        mediaType: MediaType.BOOK,
        status: MediaStatus.PROCESSING,
        statusAudio: MediaStatus.UNKNOWN,
      })
    );

    const { results, totalResults } = await searchBooks({ query: 'due' });

    assert.deepStrictEqual(
      results.map((result) => result.id),
      ['OL1W', 'hc:1001']
    );
    assert.strictEqual(totalResults, 2);
    assert.strictEqual(
      (results[1] as BookResult).mediaInfo?.status,
      MediaStatus.PROCESSING
    );
  });

  it('asks the lookup only on the first page', async () => {
    await searchBooks({ query: 'due', page: 2 });

    assert.strictEqual(lookupMock.callCount(), 0);
  });

  it('does not ask the lookup when books go to LazyLibrarian', async () => {
    useBookService('lazylibrarian');
    lookupResults['due'] = [serviceBook({})];

    const { results } = await searchBooks({ query: 'due' });

    assert.deepStrictEqual(
      results.map((result) => result.id),
      ['OL1W']
    );
    assert.strictEqual(lookupMock.callCount(), 0);
  });

  it('answers without a slow lookup and keeps it for the next search', async () => {
    lookupResults['slow'] = [serviceBook({})];
    lookupDelayMs = 60;

    assert.deepStrictEqual(await searchServiceBooks('slow', 10), []);

    await new Promise((resolve) => setTimeout(resolve, 80));
    lookupDelayMs = 0;

    assert.strictEqual(
      (await searchServiceBooks('slow', 10))[0]?.foreignBookId,
      'hc:1001'
    );
    assert.strictEqual(lookupMock.callCount(), 1);
  });

  it('requests a Talearr book as its own work', async () => {
    lookupResults['hc:1001'] = [serviceBook({ genres: ['Horror'] })];
    const user = await getRepository(User).save(
      new User({
        email: 'service@seerr.dev',
        permissions: Permission.REQUEST,
        avatar: '',
      })
    );

    const request = await MediaRequest.request(
      { mediaId: 'hc:1001', mediaType: MediaType.BOOK, isAudiobook: true },
      user
    );
    const media = await getRepository(Media).findOneOrFail({
      where: { id: request.media.id },
    });

    assert.strictEqual(media.olId, 'hc:1001');
    assert.strictEqual(media.statusAudio, MediaStatus.PENDING);
    assert.strictEqual(media.status, MediaStatus.UNKNOWN);

    // Genres from the lookup are checked like OpenLibrary subjects
    getSettings().main.blockedGenres = {
      ...emptyBlockedGenres(),
      book: 'horror',
    };
    await assert.rejects(
      MediaRequest.request(
        { mediaId: 'hc:1001', mediaType: MediaType.BOOK },
        user
      ),
      (error: Error) => error instanceof GenreBlockedError
    );
  });

  it('refuses a work the lookup does not have', async () => {
    const user = await getRepository(User).save(
      new User({
        email: 'missing@seerr.dev',
        permissions: Permission.REQUEST,
        avatar: '',
      })
    );

    await assert.rejects(
      MediaRequest.request(
        { mediaId: 'hc:404', mediaType: MediaType.BOOK },
        user
      ),
      (error: Error) => error instanceof InvalidBookRequestError
    );
  });

  it('refuses a Talearr book while books go to LazyLibrarian', async () => {
    useBookService('lazylibrarian');
    const user = await getRepository(User).save(
      new User({
        email: 'lazy@seerr.dev',
        permissions: Permission.REQUEST,
        avatar: '',
      })
    );

    await assert.rejects(
      MediaRequest.request(
        { mediaId: 'hc:1001', mediaType: MediaType.BOOK },
        user
      ),
      (error: Error) => error instanceof InvalidBookRequestError
    );
  });
});
