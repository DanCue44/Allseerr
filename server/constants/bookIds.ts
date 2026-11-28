/**
 * Books are keyed by their OpenLibrary work id (OL123W). Books OpenLibrary
 * does not know come from the lookup of the book service (Talearr or
 * Chaptarr) and are keyed by that service's own work id, which always
 * carries a provider prefix, such as hc:194793 for Hardcover. The prefix
 * keeps the two kinds of id apart, so both live in the same column.
 */
export const SERVICE_BOOK_ID_REGEX = /^[a-z]{2,8}:[A-Za-z0-9][\w.-]{0,63}$/;

/**
 * Whether a book id is a book service work id rather than an OpenLibrary one
 */
export const isServiceBookId = (id?: string | null): id is string =>
  typeof id === 'string' && SERVICE_BOOK_ID_REGEX.test(id);

const SERVICE_BOOK_SOURCES: Record<string, string> = {
  hc: 'Hardcover',
  gr: 'Goodreads',
  gb: 'Google Books',
  ol: 'OpenLibrary',
};

/**
 * The metadata source a book service work id comes from, such as Hardcover
 * for hc:194793, or undefined for an unknown prefix
 */
export const getServiceBookSource = (id?: string | null): string | undefined =>
  isServiceBookId(id) ? SERVICE_BOOK_SOURCES[id.split(':')[0]] : undefined;
