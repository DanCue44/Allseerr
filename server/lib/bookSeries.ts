import { getAudible } from '@server/api/audible';
import type {
  AudibleProduct,
  AudibleRelationship,
} from '@server/api/audible/interfaces';
import { isEditionMatch } from '@server/api/audible/match';
import Media from '@server/entity/Media';
import cacheManager from '@server/lib/cache';
import type { NarratorBook } from '@server/lib/narrators';
import {
  NARRATOR_MATCH_BUDGET_MS,
  compactName,
  getCachedWork,
  mapNarratorBook,
  matchWorksWithin,
} from '@server/lib/narrators';
import {
  getLookupServer,
  getServiceBookResults,
  searchServiceBooks,
} from '@server/lib/serviceBooks';
import logger from '@server/logger';
import { runInBackground } from '@server/utils/backgroundTasks';

// The longest series listed in full. Longer ones show their first books.
export const MAX_SERIES_BOOKS = 100;
// How long one book may take to be found in the book service's lookup
const SERVICE_LOOKUP_BUDGET_MS = 12_000;
// Books looked up in the book service at the same time
const SERVICE_CONCURRENCY = 2;
// A book found is kept, one not found is asked about again the next day.
// The cache keeps an entry at most 24 days.
const SERVICE_MATCH_TTL = 20 * 24 * 60 * 60;
const SERVICE_MISS_TTL = 24 * 60 * 60;

/**
 * The series a book belongs to, as its book page lists it
 */
export interface BookSeriesDetails {
  // Audible's id of the series
  asin: string;
  name: string;
  // The place of the book the page is about, such as "2"
  position?: string;
  // Audible's id of the book the page is about
  currentAsin: string;
  // Books of the series, after editions of the same book are folded together
  totalBooks: number;
  // Whether the series has more books than are listed
  truncated: boolean;
  // Books whose page is still being looked for
  pending: number;
  books: NarratorBook[];
}

const isSeriesChild = (relationship: AudibleRelationship): boolean =>
  !!relationship.asin &&
  relationship.relationship_type === 'series' &&
  relationship.relationship_to_product === 'child';

const sortValue = (relationship: AudibleRelationship): number => {
  const value = Number.parseFloat(
    relationship.sort ?? relationship.sequence ?? ''
  );

  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
};

/**
 * The books of a series in series order, one per book. A book released
 * again under the same title keeps the entry listed first. Places come from
 * the series listing, as a book can belong to several series.
 */
export const seriesBooksFrom = (
  seriesName: string,
  relationships: AudibleRelationship[],
  products: AudibleProduct[]
): NarratorBook[] => {
  const byAsin = new Map(products.map((product) => [product.asin, product]));
  const seen = new Set<string>();
  const books: NarratorBook[] = [];

  for (const relationship of relationships
    .filter(isSeriesChild)
    .sort((a, b) => sortValue(a) - sortValue(b))) {
    const product = byAsin.get(relationship.asin as string);

    if (!product?.title?.trim()) {
      continue;
    }

    const book = mapNarratorBook(product);
    // The whole title: a prequel such as "Backyard Starship: Origins" is
    // not the first book again
    const key = `${compactName(book.title)}|${compactName(
      book.authors[0] ?? ''
    )}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    book.series = {
      name: seriesName,
      position: relationship.sequence?.trim() || undefined,
    };
    books.push(book);
  }

  return books;
};

const serviceCacheKey = (asin: string) => `series-service-work:${asin}`;

const getCachedServiceWork = (asin: string): string | null | undefined =>
  cacheManager
    .getCache('audible')
    .data.get<{ id: string | null }>(serviceCacheKey(asin))?.id;

const setCachedServiceWork = (asin: string, id: string | null) =>
  cacheManager
    .getCache('audible')
    .data.set(
      serviceCacheKey(asin),
      { id },
      id ? SERVICE_MATCH_TTL : SERVICE_MISS_TTL
    );

/**
 * The id of the book page of a book OpenLibrary does not know, from the
 * book service's lookup: the same title by the same author. Null when the
 * lookup finds no such book.
 */
const findServiceWork = async (book: NarratorBook): Promise<string | null> => {
  const mainTitle = book.title
    .split(':')[0]
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const author = book.authors[0];

  if (!mainTitle || !author) {
    return null;
  }

  const found = await getServiceBookResults(
    [],
    await searchServiceBooks(`${mainTitle} ${author}`, SERVICE_LOOKUP_BUDGET_MS)
  );
  const match = found.find((result) =>
    isEditionMatch(book.title, book.authors, {
      title: result.title,
      authors: result.authorName ? [result.authorName] : [],
    })
  );

  return match?.id ?? null;
};

/**
 * Looks in the book service's lookup for the books OpenLibrary does not
 * know, a couple at a time, remembering each answer. Does nothing while
 * books do not go to Talearr or Chaptarr.
 */
const matchServiceWorks = async (books: NarratorBook[]): Promise<void> => {
  if (!getLookupServer()) {
    return;
  }

  const queue = books.filter(
    (book) =>
      getCachedWork(book.asin) === null &&
      getCachedServiceWork(book.asin) === undefined
  );

  const worker = async () => {
    for (let book = queue.shift(); book; book = queue.shift()) {
      try {
        setCachedServiceWork(book.asin, await findServiceWork(book));
      } catch (e) {
        // Asked again on the next page load
        logger.debug('Failed to look a series book up in the book service', {
          label: 'Book Series',
          asin: book.asin,
          errorMessage: (e as Error).message,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: SERVICE_CONCURRENCY }, worker));
};

const serviceInFlight = new Map<string, Promise<void>>();

/**
 * Looks books up in the book service, waiting at most the budget. Lookups
 * that run over carry on in the background.
 */
const matchServiceWorksWithin = async (
  key: string,
  books: NarratorBook[],
  budget: number
): Promise<void> => {
  let pending = serviceInFlight.get(key);

  if (!pending) {
    pending = matchServiceWorks(books).finally(() =>
      serviceInFlight.delete(key)
    );
    serviceInFlight.set(key, pending);
    runInBackground(pending);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, budget);
    }),
  ]);
  clearTimeout(timer);
};

/**
 * The id of a book's page: its OpenLibrary work, else the book the book
 * service's lookup has for it. Undefined while it is still being looked
 * for, null when neither has the book.
 */
const getBookPageId = (asin: string): string | null | undefined => {
  const olId = getCachedWork(asin);

  if (olId !== null || !getLookupServer()) {
    return olId;
  }

  return getCachedServiceWork(asin);
};

/**
 * Titles are matched by their main part, so a companion such as "Backyard
 * Starship: Origins" can land on the page of "Backyard Starship". When
 * several books of a series share a page, only one keeps it: the book the
 * page is about, else the one with the shortest title. The others open a
 * search instead.
 */
export const dropSharedPages = (
  books: NarratorBook[],
  currentAsin: string
): void => {
  const byPage = new Map<string, NarratorBook[]>();

  for (const book of books) {
    if (book.olId) {
      byPage.set(book.olId, [...(byPage.get(book.olId) ?? []), book]);
    }
  }

  for (const sharing of byPage.values()) {
    if (sharing.length < 2) {
      continue;
    }

    const keeper =
      sharing.find((book) => book.asin === currentAsin) ??
      [...sharing].sort((a, b) => a.title.length - b.title.length)[0];

    for (const book of sharing) {
      if (book !== keeper) {
        book.olId = null;
      }
    }
  }
};

/**
 * The series of a book, from Audible's listing of the book's audiobook
 * edition, with the request status of each book matched to an OpenLibrary
 * work or, for books OpenLibrary does not know, to a book of the book
 * service's lookup. Null when the audiobook is in no series, or in one of a single book.
 */
export const getBookSeries = async (
  bookId: string,
  asin: string,
  { budget = NARRATOR_MATCH_BUDGET_MS }: { budget?: number } = {}
): Promise<BookSeriesDetails | null> => {
  const audible = getAudible();
  const product = await audible.getProduct(asin);
  const series = product?.series?.find(
    (entry) => entry.asin && entry.title?.trim()
  );

  if (!series?.asin || !series.title) {
    return null;
  }

  const listing = await audible.getProduct(series.asin);
  const relationships = (listing?.relationships ?? []).filter(isSeriesChild);
  const listed = relationships
    .sort((a, b) => sortValue(a) - sortValue(b))
    .slice(0, MAX_SERIES_BOOKS);
  const books = seriesBooksFrom(
    series.title.trim(),
    listed,
    await audible.getProducts(listed.map((entry) => entry.asin as string))
  );

  if (books.length < 2) {
    return null;
  }

  // The page's own book is known already, the others are looked for
  const others = books.filter((book) => book.asin !== asin);

  await matchWorksWithin(
    `${audible.region}:series:${series.asin}`,
    others,
    budget
  );

  await matchServiceWorksWithin(
    `${audible.region}:series:${series.asin}`,
    others,
    budget
  );

  for (const book of books) {
    book.olId = book.asin === asin ? bookId : getBookPageId(book.asin);
  }

  dropSharedPages(books, asin);

  const media = await Media.getRelatedBooks(
    books.map((book) => book.olId).filter((olId): olId is string => !!olId)
  );
  const mediaMap = new Map(media.map((m) => [m.olId, m]));

  for (const book of books) {
    book.mediaInfo = book.olId ? mediaMap.get(book.olId) : undefined;
  }

  return {
    asin: series.asin,
    name: series.title.trim(),
    position:
      books.find((book) => book.asin === asin)?.series?.position ??
      series.sequence?.trim() ??
      undefined,
    currentAsin: asin,
    totalBooks: books.length,
    truncated: relationships.length > MAX_SERIES_BOOKS,
    pending: books.filter((book) => book.olId === undefined).length,
    books,
  };
};
