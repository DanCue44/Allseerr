import { RailHeader } from '@app/components/Allseerr/Title';
import AudibleBookCard from '@app/components/Allseerr/Title/AudibleBookCard';
import { railCoverClass } from '@app/components/Allseerr/Title/CoverCard';
import defineMessages from '@app/utils/defineMessages';
import type { BookSeriesDetails } from '@server/lib/bookSeries';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.BookSeries', {
  series: '{name} series',
  place: 'Book {position} of {count}',
  count: '{count, plural, one {# book} other {# books}}',
  seriesplace: 'Book {position}',
  thisbook: 'This book',
  matching: 'Looking up {count, plural, one {# book} other {# books}}...',
  truncated: 'Showing the first {shown} books.',
});

// Asks again while books are still being matched, a few times at most
const MAX_REFRESHES = 25;
const REFRESH_INTERVAL_MS = 4000;

interface BookSeriesProps {
  bookId: string;
  // The ambient book page uses its own heading style
  ambient?: boolean;
}

/**
 * The series a book belongs to: its books in series order, each with its
 * request status. Renders nothing for a book outside a series.
 */
const BookSeries = ({ bookId, ambient }: BookSeriesProps) => {
  const intl = useIntl();
  const [refreshes, setRefreshes] = useState(0);
  const { data } = useSWR<BookSeriesDetails | null>(
    `/api/v1/book/${bookId}/series`,
    {
      revalidateOnFocus: false,
      refreshInterval: (latest) =>
        latest?.pending && refreshes < MAX_REFRESHES ? REFRESH_INTERVAL_MS : 0,
      onSuccess: (latest) => {
        if (latest?.pending) {
          setRefreshes((count) => count + 1);
        }
      },
    }
  );

  if (!data || data.books.length < 2) {
    return null;
  }

  const title = intl.formatMessage(messages.series, { name: data.name });
  // Places such as "1-3" or "2.5" are shown as they are, without a total
  const wholePlace = /^\d+$/.test(data.position ?? '');
  const summary = [
    data.position
      ? wholePlace && !data.truncated
        ? intl.formatMessage(messages.place, {
            position: data.position,
            count: data.totalBooks,
          })
        : intl.formatMessage(messages.seriesplace, {
            position: data.position,
          })
      : intl.formatMessage(messages.count, { count: data.totalBooks }),
    data.pending > 0 && refreshes < MAX_REFRESHES
      ? intl.formatMessage(messages.matching, { count: data.pending })
      : undefined,
    data.truncated
      ? intl.formatMessage(messages.truncated, { shown: data.books.length })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section
      className={`flex flex-col gap-4 ${ambient ? 'pt-[34px]' : 'mt-6'}`}
      data-testid="book-series"
    >
      <div className="flex flex-col gap-1">
        {ambient ? (
          <RailHeader title={title} seeAllLabel="" />
        ) : (
          <h2 className="!mb-0">{title}</h2>
        )}
        <span
          className={`text-sm ${ambient ? 'text-as-ink-faint' : 'text-gray-400'}`}
        >
          {summary}
        </span>
      </div>
      <div
        className={`flex gap-4 overflow-x-auto pb-2 ${
          ambient ? '-mx-4 px-4 lg:-mx-10 lg:px-10' : ''
        }`}
      >
        {data.books.map((book) => {
          const current = book.asin === data.currentAsin;
          const place = book.series?.position
            ? intl.formatMessage(messages.seriesplace, {
                position: book.series.position,
              })
            : book.releaseDate?.slice(0, 4);

          return (
            <AudibleBookCard
              key={`series-book-${book.asin}`}
              book={book}
              className={railCoverClass}
              subtitle={
                current ? (
                  <span className="font-semibold text-as-accent">
                    {[place, intl.formatMessage(messages.thisbook)]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : (
                  place
                )
              }
            />
          );
        })}
      </div>
    </section>
  );
};

export default BookSeries;
