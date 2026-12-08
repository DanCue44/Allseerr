import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import Audible from '@server/api/audible';
import type { AudibleProduct } from '@server/api/audible/interfaces';
import OpenLibrary from '@server/api/openlibrary';
import type { OlSearchResponse } from '@server/api/openlibrary/interfaces';
import type { ChaptarrBook } from '@server/api/servarr/chaptarr';
import ChaptarrAPI from '@server/api/servarr/chaptarr';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import cacheManager from '@server/lib/cache';
import type { NarratorBook } from '@server/lib/narrators';
import { resetServiceBookCache } from '@server/lib/serviceBooks';
import type { ChaptarrSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { setupTestDb } from '@server/test/db';
import { dropSharedPages, getBookSeries, seriesBooksFrom } from './bookSeries';

const SERIES = 'SERIES1';

const book = (
  asin: string,
  title: string,
  sequence: string,
  extra: Partial<AudibleProduct> = {}
): AudibleProduct => ({
  asin,
  title,
  authors: [{ name: 'J.N. Chaney' }, { name: 'Terry Maggert' }],
  series: [{ asin: SERIES, title: 'Backyard Starship', sequence }],
  ...extra,
});

const books: AudibleProduct[] = [
  book('S1', 'Backyard Starship', '1'),
  book('S2', 'Red Bounty', '2'),
  book('S3', 'Wayward Galaxy', '3'),
  // The same book released again
  book('S2X', 'Red Bounty', '2'),
  book('S13', 'Books 1-3', '1-3'),
];

// Listed newest first, as the catalog does
let listing: AudibleProduct | undefined;
let single: Record<string, AudibleProduct | undefined> = {};

mock.method(Audible.prototype, 'getProduct', async (asin: string) =>
  asin === SERIES ? listing : single[asin]
);
mock.method(Audible.prototype, 'getProducts', async (asins: string[]) =>
  books.filter((product) => asins.includes(product.asin))
);
mock.method(
  OpenLibrary.prototype,
  'searchBooks',
  async ({ query }: { query: string }): Promise<OlSearchResponse> => ({
    numFound: 1,
    start: 0,
    docs: query.startsWith('Backyard Starship')
      ? [
          {
            key: '/works/OL1W',
            title: 'Backyard Starship',
            author_name: ['J.N. Chaney'],
          },
        ]
      : [],
  })
);

// What the book service's lookup knows, by search term
let lookupResults: Record<string, ChaptarrBook[]> = {};
mock.method(
  ChaptarrAPI.prototype,
  'lookupBooks',
  async (term: string) => lookupResults[term] ?? []
);

const talearr = {
  id: 0,
  name: 'Talearr',
  hostname: 'talearr',
  port: 8790,
  apiKey: 'test-key',
  useSsl: false,
  isDefault: true,
} as ChaptarrSettings;

const useBookService = (bookService: 'talearr' | 'lazylibrarian') => {
  const settings = getSettings();

  settings.chaptarr = bookService === 'talearr' ? [{ ...talearr }] : [];
  settings.main.bookService = bookService;
};

setupTestDb();

beforeEach(() => {
  cacheManager.getCache('audible').flush();
  resetServiceBookCache();
  lookupResults = {};
  useBookService('lazylibrarian');
  single = { S2: books[1] };
  listing = {
    asin: SERIES,
    relationships: [
      { asin: 'S13', sequence: '1-3', sort: '4' },
      { asin: 'S3', sequence: '3', sort: '3' },
      { asin: 'S2X', sequence: '2', sort: '2.5' },
      { asin: 'S2', sequence: '2', sort: '2' },
      { asin: 'S1', sequence: '1', sort: '1' },
      // Not a book of the series
      { asin: 'X1', sequence: '9', sort: '9', relationship_type: 'season' },
    ].map((entry) => ({
      relationship_type: 'series',
      relationship_to_product: 'child',
      ...entry,
    })),
  };
});

describe('seriesBooksFrom', () => {
  it('lists the books in series order, one per book', () => {
    const result = seriesBooksFrom(
      'Backyard Starship',
      listing?.relationships ?? [],
      books
    );

    assert.deepStrictEqual(
      result.map((entry) => [entry.asin, entry.series?.position]),
      [
        ['S1', '1'],
        ['S2', '2'],
        ['S3', '3'],
        ['S13', '1-3'],
      ]
    );
  });
});

describe('dropSharedPages', () => {
  const entry = (asin: string, title: string, olId: string | null) =>
    ({ asin, title, authors: [], coverUrl: null, olId }) as NarratorBook;

  it('leaves a page to one book of the series', () => {
    const list = [
      entry('S0', 'Backyard Starship: Origins', 'gr:1'),
      entry('S1', 'Backyard Starship', 'gr:1'),
      entry('S2', 'Red Bounty', 'gr:2'),
      entry('S3', 'Red Bounty: The Novella', 'gr:2'),
      entry('S4', 'Anvil Dark', null),
    ];

    dropSharedPages(list, 'S3');

    assert.deepStrictEqual(
      list.map((item) => item.olId),
      // The shortest title keeps a page, unless the page is about another
      [null, 'gr:1', null, 'gr:2', null]
    );
  });
});

describe('getBookSeries', () => {
  it('gives the series of a book with the status of its books', async () => {
    await getRepository(Media).save(
      new Media({
        olId: 'OL1W',
        mediaType: MediaType.BOOK,
        status: MediaStatus.UNKNOWN,
        statusAudio: MediaStatus.AVAILABLE,
      })
    );

    const series = await getBookSeries('OL2W', 'S2', { budget: 5000 });

    assert.ok(series);
    assert.strictEqual(series.name, 'Backyard Starship');
    assert.strictEqual(series.position, '2');
    assert.strictEqual(series.totalBooks, 4);
    assert.strictEqual(series.pending, 0);
    assert.strictEqual(series.truncated, false);
    // The page's own book needs no search, the first one was matched
    assert.strictEqual(series.books[1].olId, 'OL2W');
    assert.strictEqual(series.books[0].olId, 'OL1W');
    assert.strictEqual(
      series.books[0].mediaInfo?.statusAudio,
      MediaStatus.AVAILABLE
    );
    assert.strictEqual(series.books[2].olId, null);
  });

  it('finds books OpenLibrary lacks in the book service lookup', async () => {
    useBookService('talearr');
    lookupResults = {
      'Wayward Galaxy J.N. Chaney': [
        {
          title: 'Wayward Galaxy',
          foreignBookId: 'gr:3003',
          author: { authorName: 'J. N. Chaney' },
        } as ChaptarrBook,
        // Another author's book of the same title is not the book
        {
          title: 'Wayward Galaxy',
          foreignBookId: 'gr:9009',
          author: { authorName: 'Someone Else' },
        } as ChaptarrBook,
      ],
    };

    const series = await getBookSeries('gr:2002', 'S2', { budget: 5000 });

    assert.ok(series);
    assert.strictEqual(series.pending, 0);
    assert.strictEqual(series.books[0].olId, 'OL1W');
    assert.strictEqual(series.books[1].olId, 'gr:2002');
    assert.strictEqual(series.books[2].olId, 'gr:3003');
    // Neither OpenLibrary nor the lookup has the collected edition
    assert.strictEqual(series.books[3].olId, null);
  });

  it('keeps a prequel named after the first book apart from it', () => {
    const result = seriesBooksFrom(
      'Backyard Starship',
      [
        { asin: 'S0', sort: '0' },
        { asin: 'S1', sequence: '1', sort: '1' },
      ].map((entry) => ({
        relationship_type: 'series',
        relationship_to_product: 'child',
        ...entry,
      })),
      [book('S0', 'Backyard Starship: Origins', ''), books[0]]
    );

    assert.deepStrictEqual(
      result.map((entry) => entry.asin),
      ['S0', 'S1']
    );
  });

  it('is null for an audiobook outside a series', async () => {
    single = { S2: { ...books[1], series: undefined } };

    assert.strictEqual(await getBookSeries('OL2W', 'S2'), null);
  });

  it('is null for a series of one book', async () => {
    listing = {
      asin: SERIES,
      relationships: [
        {
          asin: 'S2',
          sequence: '2',
          sort: '2',
          relationship_type: 'series',
          relationship_to_product: 'child',
        },
      ],
    };

    assert.strictEqual(await getBookSeries('OL2W', 'S2'), null);
  });
});
