/**
 * The search term each book service result was found with, by its work id.
 *
 * Talearr's lookup by id only knows books on Hardcover or already in its
 * library, while its title search also returns books from other sources,
 * such as a Goodreads gr: work. Such a book is found again by the title and
 * author it was shown with. Once requested, Talearr has it in its library and
 * finds it by id from then on.
 */
const MAX_TERMS = 5000;

const terms = new Map<string, string>();

/** Remembers the title and author a book service result was shown with */
export const rememberServiceBookTerm = (
  id: string,
  title?: string,
  authorName?: string
): void => {
  const term = [title, authorName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');

  if (!id || !term) {
    return;
  }

  terms.delete(id);
  terms.set(id, term);

  if (terms.size > MAX_TERMS) {
    const oldest = terms.keys().next().value;

    if (oldest !== undefined) {
      terms.delete(oldest);
    }
  }
};

/** The title and author a book service result was shown with, if known */
export const getServiceBookTerm = (id: string): string | undefined =>
  terms.get(id);

export const resetServiceBookTerms = (): void => {
  terms.clear();
};
