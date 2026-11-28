import OpenLibrary, {
  getCoverUrl,
  getOlId,
  getOlText,
} from '@server/api/openlibrary';
import { isServiceBookId } from '@server/constants/bookIds';
import {
  getServiceBook,
  getServiceBookAuthor,
  getServiceBookCover,
} from '@server/lib/serviceBooks';
import { truncate } from 'lodash';

export interface BookNotificationDetails {
  subject: string;
  message?: string;
  image?: string;
  authorName: string;
}

const shortDescription = (description?: string): string | undefined =>
  description
    ? truncate(description, {
        length: 500,
        separator: /\s/,
        omission: '…',
      })
    : undefined;

/**
 * The details of a book found through the book service's lookup. A book
 * the lookup cannot read any more is named by its id, so the notification
 * still goes out.
 */
const getServiceBookNotificationDetails = async (
  id: string
): Promise<BookNotificationDetails> => {
  const book = await getServiceBook(id).catch(() => undefined);
  const authorName = (book && getServiceBookAuthor(book)) || 'Unknown Author';
  const year = Number(book?.releaseDate?.slice(0, 4)) || undefined;

  return {
    subject: `${book?.title ?? id} by ${authorName}${year ? ` (${year})` : ''}`,
    message: shortDescription(
      typeof book?.overview === 'string'
        ? book.overview.replace(/<[^>]+>/g, '').trim() || undefined
        : undefined
    ),
    image: (book && getServiceBookCover(book)) ?? undefined,
    authorName,
  };
};

/**
 * Builds the subject, message and cover of a book notification: the title
 * and authors, the description and the cover
 */
export const getBookNotificationDetails = async (
  olId: string
): Promise<BookNotificationDetails> => {
  if (isServiceBookId(olId)) {
    return getServiceBookNotificationDetails(olId);
  }

  const openLibrary = new OpenLibrary();

  const work = await openLibrary.getWork(olId);
  const summary = await openLibrary
    .getWorkSummary(getOlId(work.key))
    .catch(() => undefined);

  let authorName = summary?.author_name?.join(', ');

  if (!authorName && work.authors?.[0]) {
    authorName = await openLibrary
      .getAuthor(getOlId(work.authors[0].author.key))
      .then((author) => author.name)
      .catch(() => undefined);
  }

  const year = summary?.first_publish_year;
  const description = getOlText(work.description);

  return {
    subject: `${work.title} by ${authorName || 'Unknown Author'}${
      year ? ` (${year})` : ''
    }`,
    message: shortDescription(description),
    image:
      getCoverUrl(
        work.covers?.find((cover) => cover > 0) ?? summary?.cover_i,
        'L'
      ) ?? undefined,
    authorName: authorName || 'Unknown Author',
  };
};

/**
 * The format a book request or notification names: an ebook, an audiobook,
 * or for a recording request the recording asked for, such as "Abridged
 * Audiobook"
 */
export const getBookFormatName = (
  isAudiobook?: boolean,
  recording?: string | null
): string => {
  if (!isAudiobook) {
    return 'Ebook';
  }

  switch (recording) {
    case undefined:
    case null:
    case '':
      return 'Audiobook';
    case 'unabridged':
      return 'Unabridged Audiobook';
    case 'abridged':
      return 'Abridged Audiobook';
    default:
      return 'Audiobook Recording';
  }
};
