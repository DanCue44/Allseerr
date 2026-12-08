import {
  BookCoverCard,
  CoverCard,
} from '@app/components/Allseerr/Title/CoverCard';
import { BookOpenIcon } from '@heroicons/react/24/solid';
import type { NarratorBook } from '@server/lib/narrators';
import type { BookResult } from '@server/models/Search';
import type { ReactNode } from 'react';

const toBookResult = (book: NarratorBook, olId: string): BookResult => ({
  id: olId,
  mediaType: 'book',
  title: book.title,
  authorName: book.authors.join(', ') || undefined,
  firstPublishYear: book.releaseDate
    ? Number(book.releaseDate.slice(0, 4)) || undefined
    : undefined,
  posterPath: book.coverUrl,
  mediaInfo: book.mediaInfo,
});

/**
 * The cover card of an audiobook listed by Audible, on narrator pages and
 * in the series of a book. Opens the book's page once the book is matched
 * to one, with its request status.
 */
const AudibleBookCard = ({
  book,
  subtitle,
  className,
}: {
  book: NarratorBook;
  subtitle?: ReactNode;
  className?: string;
}) => {
  // Books not matched to an OpenLibrary work open a book search instead
  if (!book.olId) {
    return (
      <CoverCard
        href={`/search?type=book&query=${encodeURIComponent(
          [book.title, book.authors[0]].filter(Boolean).join(' ')
        )}`}
        shape="book"
        title={book.title}
        subtitle={subtitle}
        image={book.coverUrl}
        imageType="book"
        fallbackIcon={<BookOpenIcon />}
        className={className}
      />
    );
  }

  return (
    <BookCoverCard
      book={toBookResult(book, book.olId)}
      subtitle={subtitle}
      className={className}
    />
  );
};

export default AudibleBookCard;
