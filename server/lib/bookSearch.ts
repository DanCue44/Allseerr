import OpenLibrary, { getOlId } from '@server/api/openlibrary';
import type {
  OlAuthorSearchResponse,
  OlSearchDoc,
  OlSearchResponse,
} from '@server/api/openlibrary/interfaces';
import Media from '@server/entity/Media';
import {
  MAX_SERVICE_RESULTS,
  getServiceBookResults,
  searchServiceBooks,
} from '@server/lib/serviceBooks';
import { mapAuthorResult, mapBookResult } from '@server/models/Book';
import type { AuthorResult, BookResult } from '@server/models/Search';

export const BOOK_PAGE_SIZE = 20;

const emptySearch = { numFound: 0, start: 0, docs: [] };

const normalize = (value?: string): string =>
  (value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');

// At most one letter added, dropped or changed ("Devanshish" for "Devashish")
const oneLetterApart = (a: string, b: string): boolean => {
  if (a === b) {
    return true;
  }
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 8) {
    return false;
  }
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) {
    i++;
  }
  const rest = (x: string, skip: number) => x.slice(i + skip);
  return (
    rest(a, 1) === rest(b, 1) ||
    rest(a, 1) === rest(b, 0) ||
    rest(a, 0) === rest(b, 1)
  );
};

// An author in common: the same OpenLibrary author, or a name one letter
// apart, since OpenLibrary keeps misspelled copies of authors as well
const sameAuthor = (a: OlSearchDoc, b: OlSearchDoc): boolean =>
  (a.author_key ?? []).some((key) => (b.author_key ?? []).includes(key)) ||
  (a.author_name ?? [])
    .map(normalize)
    .some(
      (name) =>
        !!name &&
        (b.author_name ?? [])
          .map(normalize)
          .some((other) => oneLetterApart(name, other))
    );

const isSameBook = (a: OlSearchDoc, b: OlSearchDoc): boolean => {
  const title = normalize(a.title);
  if (!title || title !== normalize(b.title) || !sameAuthor(a, b)) {
    return false;
  }
  return normalize(a.subtitle) === normalize(b.subtitle);
};

/**
 * OpenLibrary sometimes lists one book as two works ("The Girl in the Glass
 * Case" and "Girl in the Glass Case", one without a cover). Works with the
 * same title, apart from case, punctuation and a leading article, and an
 * author in common show once: the one already requested or in the library
 * first, then the one with a cover, then the one with more editions. A
 * different subtitle, or one only one of them has, keeps them apart.
 */
export const dedupeBookDocs = (
  docs: OlSearchDoc[],
  hasMedia: (doc: OlSearchDoc) => boolean = () => false
): OlSearchDoc[] => {
  const rank = (doc: OlSearchDoc) => [
    hasMedia(doc) ? 1 : 0,
    doc.cover_i ? 1 : 0,
    doc.edition_count ?? 0,
  ];
  const better = (a: OlSearchDoc, b: OlSearchDoc) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < ra.length; i++) {
      if (ra[i] !== rb[i]) {
        return ra[i] > rb[i];
      }
    }
    return false;
  };

  const kept: OlSearchDoc[] = [];
  for (const doc of docs) {
    const index = kept.findIndex((k) => isSameBook(k, doc));
    if (index === -1) {
      kept.push(doc);
    } else if (better(doc, kept[index])) {
      kept[index] = doc;
    }
  }
  return kept;
};

/**
 * Searches OpenLibrary for books, best matches first, and on the first page
 * for authors as well. While books go to Talearr or Chaptarr, its lookup is
 * asked at the same time on the first page, and the books it finds that
 * OpenLibrary did not follow OpenLibrary's, so books only Hardcover knows
 * can be found and requested too.
 */
export const searchBooks = async ({
  query,
  page = 1,
  bookLimit = BOOK_PAGE_SIZE,
  authorLimit = 10,
}: {
  query: string;
  page?: number;
  bookLimit?: number;
  authorLimit?: number;
}): Promise<{
  results: (BookResult | AuthorResult)[];
  totalResults: number;
  totalPages: number;
}> => {
  const openLibrary = new OpenLibrary();

  const [books, authors, serviceBooks] = await Promise.all([
    openLibrary
      .searchBooks({ query, page, limit: bookLimit })
      .catch((): OlSearchResponse => emptySearch),
    page === 1 && authorLimit > 0
      ? openLibrary
          .searchAuthors({ query, limit: authorLimit })
          .catch((): OlAuthorSearchResponse => emptySearch)
      : emptySearch,
    page === 1 ? searchServiceBooks(query) : [],
  ]);

  const media = await Media.getRelatedBooks(
    books.docs.map((doc) => getOlId(doc.key))
  );
  const mediaMap = new Map(media.map((m) => [m.olId, m]));
  const docs = dedupeBookDocs(books.docs, (doc) =>
    mediaMap.has(getOlId(doc.key))
  );
  const bookResults = docs.map((doc) =>
    mapBookResult(doc, mediaMap.get(getOlId(doc.key)))
  );
  const extraResults = serviceBooks.length
    ? await getServiceBookResults(
        bookResults,
        serviceBooks,
        Math.min(bookLimit, MAX_SERVICE_RESULTS)
      ).catch((): BookResult[] => [])
    : [];

  return {
    results: [
      ...bookResults,
      ...extraResults,
      ...authors.docs.map((doc) => mapAuthorResult(doc)),
    ],
    totalResults:
      books.numFound -
      (books.docs.length - docs.length) +
      extraResults.length +
      authors.docs.length,
    totalPages: Math.max(Math.ceil(books.numFound / bookLimit), 1),
  };
};
