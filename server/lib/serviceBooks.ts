import { WORK_ID_REGEX } from '@server/api/openlibrary';
import type { ChaptarrBook } from '@server/api/servarr/chaptarr';
import ChaptarrAPI from '@server/api/servarr/chaptarr';
import { isServiceBookId } from '@server/constants/bookIds';
import { usesChaptarr } from '@server/constants/bookService';
import { MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { getOwnedCoverPath } from '@server/lib/audiobookshelfCover';
import { cleanBookSubjects } from '@server/lib/bookSubjects';
import { pickServiceBook, titleKeys } from '@server/lib/chaptarrRequests';
import { normalizeBookTitle } from '@server/lib/lazyLibrarianRequests';
import {
  getServiceBookTerm,
  rememberServiceBookTerm,
} from '@server/lib/serviceBookTerms';
import type { ChaptarrSettings } from '@server/lib/settings';
import { getDefaultChaptarr, getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import type { BookDetails } from '@server/models/Book';
import type { BookResult } from '@server/models/Search';
import { In } from 'typeorm';

/**
 * Books OpenLibrary does not know, found through the lookup of the book
 * service (Talearr, or stock Chaptarr, which has the same lookup). Such a
 * book is keyed by the service's own work id, such as hc:194793, so it is
 * requested, sent and tracked as exactly that work.
 */

// How long a search waits for the lookup before answering without it. The
// lookup carries on and is kept, so the same search typed again has it.
// Below the combined search's budget for books, so OpenLibrary's answer is
// never dropped while the lookup is slow.
export const SERVICE_SEARCH_BUDGET_MS = 4_000;
// How long a lookup may take before it counts as failed
const LOOKUP_TIMEOUT_MS = 15_000;
// How long a lookup answer is kept. The status of a book is read from the
// database, so it is never stale here.
const LOOKUP_TTL_MS = 15 * 60_000;
// Lookups kept at most; the oldest is dropped first
const LOOKUP_CACHE_SIZE = 200;
// Lookup results added to a page of search results at most
export const MAX_SERVICE_RESULTS = 10;
// Subjects shown on a book page
const MAX_SUBJECTS = 20;

/**
 * The book service server whose lookup is asked: the default Chaptarr or
 * Talearr server, while book requests go there
 */
export const getLookupServer = (): ChaptarrSettings | undefined => {
  const settings = getSettings();

  return usesChaptarr(settings.bookService)
    ? getDefaultChaptarr(settings.chaptarr)
    : undefined;
};

const serverKey = (server: ChaptarrSettings) =>
  `${server.id}:${server.hostname}:${server.port}:${server.baseUrl ?? ''}`;

// One client per server, so its capabilities are only read once
const clients = new Map<string, { apiKey: string; api: ChaptarrAPI }>();

const getClient = (server: ChaptarrSettings): ChaptarrAPI => {
  const key = serverKey(server);
  const known = clients.get(key);

  if (known && known.apiKey === server.apiKey) {
    return known.api;
  }

  const api = new ChaptarrAPI({
    apiKey: server.apiKey,
    url: ChaptarrAPI.buildUrl(server, '/api/v1'),
  });
  clients.set(key, { apiKey: server.apiKey, api });

  return api;
};

const lookupCache = new Map<
  string,
  { until: number; answer: Promise<ChaptarrBook[]> }
>();

export const resetServiceBookCache = (): void => {
  lookupCache.clear();
  clients.clear();
};

/**
 * One lookup, kept for a while so the same search or book page does not
 * wait on the metadata source again. A failed lookup is not kept.
 */
const cachedLookup = (
  server: ChaptarrSettings,
  term: string
): Promise<ChaptarrBook[]> => {
  const key = `${serverKey(server)}:${term.trim().toLowerCase()}`;
  const cached = lookupCache.get(key);

  if (cached && cached.until > Date.now()) {
    return cached.answer;
  }

  const answer = getClient(server)
    .lookupBooks(term, undefined, {
      timeoutMs: LOOKUP_TIMEOUT_MS,
      retry: false,
    })
    .catch((e) => {
      lookupCache.delete(key);
      throw e;
    });

  lookupCache.delete(key);
  lookupCache.set(key, { until: Date.now() + LOOKUP_TTL_MS, answer });

  if (lookupCache.size > LOOKUP_CACHE_SIZE) {
    const oldest = lookupCache.keys().next().value;

    if (oldest !== undefined) {
      lookupCache.delete(oldest);
    }
  }

  return answer;
};

/**
 * The books the book service's lookup finds for a search, or none when
 * books do not go to Talearr or Chaptarr, the lookup fails or it takes
 * longer than SERVICE_SEARCH_BUDGET_MS
 */
export const searchServiceBooks = async (
  query: string,
  budgetMs = SERVICE_SEARCH_BUDGET_MS
): Promise<ChaptarrBook[]> => {
  const server = getLookupServer();

  if (!server || !query.trim()) {
    return [];
  }

  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      cachedLookup(server, query),
      new Promise<ChaptarrBook[]>((resolve) => {
        timer = setTimeout(() => resolve([]), budgetMs);
      }),
    ]);
  } catch (e) {
    logger.debug('The book service could not look up the search', {
      label: 'Book Search',
      errorMessage: e.message,
    });
    return [];
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The book with a book service work id, from that service's lookup, or
 * undefined when books do not go to Talearr or Chaptarr or it has no such
 * book. Throws when the lookup fails.
 */
export const getServiceBook = async (
  id: string
): Promise<ChaptarrBook | undefined> => {
  const server = getLookupServer();

  if (!server || !isServiceBookId(id)) {
    return undefined;
  }

  const byId = pickServiceBook(await cachedLookup(server, id), id);

  if (byId) {
    return byId;
  }

  // Not found by id: search again by the title and author it was shown with
  const term = getServiceBookTerm(id);

  return term
    ? (await cachedLookup(server, term)).find(
        (book) => book?.foreignBookId === id
      )
    : undefined;
};

/**
 * The OpenLibrary work id the book service's metadata gives a book, when
 * it has a valid one
 */
const getOpenLibraryWorkId = (book: ChaptarrBook): string | undefined => {
  const raw =
    typeof book.openLibraryWorkId === 'string'
      ? book.openLibraryWorkId.replace(/^ol:/i, '')
      : '';

  return WORK_ID_REGEX.test(raw) ? raw : undefined;
};

export const getServiceBookAuthor = (book: ChaptarrBook): string | undefined =>
  book.author?.authorName?.trim() || undefined;

const absoluteUrl = (value: unknown): string | undefined =>
  typeof value === 'string' && /^https?:\/\//.test(value) ? value : undefined;

/**
 * The cover of a lookup result: its cover image, or the remote cover the
 * lookup names
 */
export const getServiceBookCover = (book: ChaptarrBook): string | null => {
  const images = Array.isArray(book.images)
    ? (book.images as {
        coverType?: string;
        remoteUrl?: string;
        url?: string;
      }[])
    : [];
  const cover = images.find((image) =>
    ['cover', 'poster'].includes(image.coverType?.toLowerCase() ?? '')
  );

  return (
    absoluteUrl(cover?.remoteUrl) ??
    absoluteUrl(cover?.url) ??
    absoluteUrl(book.remoteCover) ??
    images.map((image) => absoluteUrl(image.remoteUrl)).find(Boolean) ??
    null
  );
};

const getReleaseYear = (book: ChaptarrBook): number | undefined => {
  const year = Number(book.releaseDate?.slice(0, 4));

  return Number.isInteger(year) && year > 0 ? year : undefined;
};

const surnameOf = (name?: string): string =>
  normalizeBookTitle(name ?? '')
    .split(' ')
    .pop() ?? '';

/**
 * Whether two books are the same work: the same title, give or take a
 * subtitle or series, by an author with the same surname. A book without an
 * author matches on its title alone.
 */
const isSameWork = (
  a: { title: string; authorName?: string },
  b: { title: string; authorName?: string }
): boolean => {
  const keysA = titleKeys(a.title);

  if (!titleKeys(b.title).some((key) => keysA.includes(key))) {
    return false;
  }

  if (!a.authorName || !b.authorName) {
    return true;
  }

  const surnameA = surnameOf(a.authorName);
  const authorsB = normalizeBookTitle(b.authorName).split(' ');
  const surnameB = surnameOf(b.authorName);
  const authorsA = normalizeBookTitle(a.authorName).split(' ');

  return (
    (!!surnameA && authorsB.includes(surnameA)) ||
    (!!surnameB && authorsA.includes(surnameB))
  );
};

export interface ServiceBookPick {
  // The id the book is shown and requested under
  id: string;
  book: ChaptarrBook;
}

/**
 * The lookup results to add to OpenLibrary's: each book is shown under the
 * id of the book Allseerr already tracks for its work id, else the
 * OpenLibrary work its metadata names, else its own work id. Books
 * OpenLibrary returned already, by id or by title and author, and repeats
 * (such as the ebook and the audiobook of a book in the library) are left
 * out. Keeps the lookup's order.
 */
export const pickServiceBookResults = ({
  openLibrary,
  serviceBooks,
  linkedIds = new Map(),
  limit = MAX_SERVICE_RESULTS,
}: {
  openLibrary: Pick<BookResult, 'id' | 'title' | 'authorName'>[];
  serviceBooks: ChaptarrBook[];
  // Ids of tracked books, by their book service work id
  linkedIds?: Map<string, string>;
  limit?: number;
}): ServiceBookPick[] => {
  const shown = new Set(openLibrary.map((result) => result.id));
  const works: { title: string; authorName?: string }[] = [...openLibrary];
  const picks: ServiceBookPick[] = [];

  for (const book of serviceBooks) {
    if (picks.length >= limit) {
      break;
    }

    if (!book?.title || typeof book.foreignBookId !== 'string') {
      continue;
    }

    const id =
      linkedIds.get(book.foreignBookId) ??
      getOpenLibraryWorkId(book) ??
      (isServiceBookId(book.foreignBookId) ? book.foreignBookId : undefined);
    const work = { title: book.title, authorName: getServiceBookAuthor(book) };

    if (
      !id ||
      shown.has(id) ||
      works.some((other) => isSameWork(other, work))
    ) {
      continue;
    }

    shown.add(id);
    works.push(work);
    picks.push({ id, book });
  }

  return picks;
};

export const mapServiceBookResult = (
  { id, book }: ServiceBookPick,
  media?: Media
): BookResult => ({
  id,
  mediaType: 'book',
  title: book.title,
  authorName: getServiceBookAuthor(book),
  firstPublishYear: getReleaseYear(book),
  posterPath: getOwnedCoverPath(media) ?? getServiceBookCover(book),
  mediaInfo: media,
});

/**
 * The lookup results to add to a page of OpenLibrary results, with the
 * status of the books Allseerr tracks
 */
export const getServiceBookResults = async (
  openLibrary: BookResult[],
  serviceBooks: ChaptarrBook[],
  limit = MAX_SERVICE_RESULTS
): Promise<BookResult[]> => {
  const workIds = serviceBooks
    .map((book) => book?.foreignBookId)
    .filter((id): id is string => typeof id === 'string' && !!id);

  if (!workIds.length) {
    return [];
  }

  // A book requested from OpenLibrary keeps its work id from the service
  const linked = await getRepository(Media)
    .find({
      select: { id: true, olId: true, foreignBookId: true },
      where: {
        foreignBookId: In([...new Set(workIds)]),
        mediaType: MediaType.BOOK,
      },
    })
    .catch((): Media[] => []);
  const linkedIds = new Map(
    linked
      .filter((media) => media.olId && media.foreignBookId)
      .map((media) => [media.foreignBookId as string, media.olId as string])
  );
  const picks = pickServiceBookResults({
    openLibrary,
    serviceBooks,
    linkedIds,
    limit,
  });
  picks.forEach(({ id, book }) =>
    rememberServiceBookTerm(id, book.title, getServiceBookAuthor(book))
  );
  const media = await Media.getRelatedBooks(picks.map((pick) => pick.id));
  const mediaMap = new Map(media.map((m) => [m.olId, m]));

  return picks.map((pick) => mapServiceBookResult(pick, mediaMap.get(pick.id)));
};

// Lookup overviews can carry simple HTML from the metadata source
const cleanOverview = (overview: unknown): string | undefined =>
  typeof overview === 'string'
    ? overview
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>\s*/gi, '\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, '\n\n')
        .trim() || undefined
    : undefined;

/**
 * The genres of a lookup result, which stand in for OpenLibrary subjects on
 * the book page, in the genre block and in age limits
 */
export const getServiceBookSubjects = (book: ChaptarrBook): string[] =>
  Array.isArray(book.genres)
    ? book.genres.filter(
        (genre): genre is string => typeof genre === 'string' && !!genre.trim()
      )
    : [];

/**
 * The book page of a book only the book service knows, from its lookup
 */
export const mapServiceBookDetails = (
  id: string,
  book: ChaptarrBook,
  media?: Media
): BookDetails => {
  const authorName = getServiceBookAuthor(book);
  const pageCount =
    typeof book.pageCount === 'number' && book.pageCount > 0
      ? book.pageCount
      : undefined;
  const links = Array.isArray(book.links)
    ? (book.links as { url?: unknown; name?: unknown }[])
        .filter((link) => absoluteUrl(link?.url))
        .map((link) => ({
          title:
            typeof link.name === 'string' && link.name ? link.name : 'Link',
          url: link.url as string,
        }))
    : [];

  return {
    id,
    olId: id,
    mediaType: 'book',
    title: book.title,
    description: cleanOverview(book.overview),
    // Authors from the lookup have no OpenLibrary author page
    authors: authorName ? [{ id: '', name: authorName }] : [],
    firstPublishYear: getReleaseYear(book),
    posterPath: getOwnedCoverPath(media) ?? getServiceBookCover(book),
    subjects: cleanBookSubjects(getServiceBookSubjects(book), MAX_SUBJECTS),
    subjectPlaces: [],
    subjectPeople: [],
    subjectTimes: [],
    pageCount,
    ratingsAverage: book.ratings?.value || undefined,
    ratingsCount: book.ratings?.votes || undefined,
    languages: [],
    links,
    mediaInfo: media,
  };
};

/**
 * The title and authors of a book by either kind of id, for lookups that
 * only have the id. Undefined when the book service has no such book.
 */
export const getServiceBookTitleAndAuthors = async (
  id: string
): Promise<{ title: string; authors: string[] } | undefined> => {
  const book = await getServiceBook(id);

  if (!book) {
    return undefined;
  }

  const author = getServiceBookAuthor(book);

  return { title: book.title, authors: author ? [author] : [] };
};
