import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import PageTitle from '@app/components/Common/PageTitle';
import useToasts from '@app/hooks/useToasts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import type { UserResultsResponse } from '@server/interfaces/api/userInterfaces';
import axios from 'axios';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Settings.SettingsPrivateBooks', {
  privateBooks: 'Private Books',
  description:
    'A private book is seen only by the people who requested it. Everyone else finds it the way they would find a book the server does not have, in Allseerr, Audiobookshelf and the apps that use it. When someone else requests it, the request opens the book for them instead of downloading it again.',
  needsAbs:
    'Private books are hidden in Audiobookshelf through the Audiobookshelf connection under User Access, which needs an admin API key.',
  rules: 'Rules',
  subjects: 'Private Subjects',
  subjectsTip:
    'A requested book with one of these subjects becomes private, such as political science or elections. Separate subjects with commas.',
  requesterChoice: 'Requesters Can Keep a Request Private',
  requesterChoiceTip:
    'Shows "Keep this request private" when someone requests a book.',
  save: 'Save Changes',
  saving: 'Saving…',
  saved: 'Private book settings saved.',
  saveFailed: 'Something went wrong while saving.',
  viewers: 'Who Sees Every Private Book',
  viewersTip:
    'Admins and request managers listed here see every private book in Allseerr and in their Audiobookshelf account. Anyone else sees only the private books they requested.',
  books: 'Private Books',
  noBooks: 'No book is private yet.',
  openedBy: 'Seen by {names}',
  openedByNobody: 'Seen by no one yet',
  reasonRule: 'Subject rule',
  reasonAdmin: 'Made private by an admin',
  reasonRequester: 'Requester chose private',
  onServer: 'On the server: {formats}',
  notOnServer: 'Not on the server yet',
  ebook: 'ebook',
  audiobook: 'audiobook',
  makePublic: 'Make Public',
  makePrivate: 'Make Private',
  changed: 'Saved. Audiobookshelf follows within a few minutes.',
  changeFailed: 'Something went wrong while changing the book.',
  byPerson: "A Person's Requests",
  byPersonTip:
    'Pick someone to see the books they requested and choose which to make private.',
  choosePerson: 'Choose a person',
  noRequests: 'This person has not requested any books.',
  unknownTitle: 'Unknown title',
});

interface PrivateBookRow {
  mediaId: number;
  olId: string | null;
  source: 'rule' | 'admin' | 'requester' | null;
  ebook: boolean;
  audiobook: boolean;
  title: string | null;
  authors: string[];
  openedBy: { id: number; displayName: string }[];
}

interface PrivateBooksResponse {
  settings: { subjects: string; requesterChoice: boolean };
  books: PrivateBookRow[];
  viewers: { id: number; displayName: string; seesAll: boolean }[];
}

interface PersonRequestsResponse {
  results: {
    mediaId: number;
    olId: string | null;
    isPrivate: boolean;
    ebook: boolean;
    audiobook: boolean;
    title: string | null;
    authors: string[];
  }[];
}

const SettingsPrivateBooks = () => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const { data, mutate } = useSWR<PrivateBooksResponse>(
    '/api/v1/private-books'
  );
  const { data: users } = useSWR<UserResultsResponse>(
    '/api/v1/user?take=1000&sort=displayname'
  );
  const [subjects, setSubjects] = useState('');
  const [requesterChoice, setRequesterChoice] = useState(true);
  const [saving, setSaving] = useState(false);
  const [person, setPerson] = useState('');
  const { data: personRequests, mutate: mutatePerson } =
    useSWR<PersonRequestsResponse>(
      person ? `/api/v1/private-books/requests/${person}` : null
    );

  useEffect(() => {
    if (data) {
      setSubjects(data.settings.subjects.split(',').join(', '));
      setRequesterChoice(data.settings.requesterChoice);
    }
  }, [data]);

  const saveSettings = async () => {
    setSaving(true);

    try {
      await axios.post('/api/v1/private-books/settings', {
        subjects,
        requesterChoice,
      });
      addToast(intl.formatMessage(messages.saved), {
        appearance: 'success',
        autoDismiss: true,
      });
      mutate();
    } catch {
      addToast(intl.formatMessage(messages.saveFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const setViewer = async (userId: number, seesAll: boolean) => {
    try {
      await axios.post(`/api/v1/private-books/viewers/${userId}`, { seesAll });
      mutate();
    } catch {
      addToast(intl.formatMessage(messages.saveFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const setPrivate = async (olId: string | null, isPrivate: boolean) => {
    if (!olId) {
      return;
    }

    try {
      await axios.post(`/api/v1/private-books/book/${olId}`, {
        private: isPrivate,
      });
      addToast(intl.formatMessage(messages.changed), {
        appearance: 'success',
        autoDismiss: true,
      });
      mutate();
      mutatePerson();
    } catch {
      addToast(intl.formatMessage(messages.changeFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const reason = (source: PrivateBookRow['source']) =>
    source === 'rule'
      ? intl.formatMessage(messages.reasonRule)
      : source === 'requester'
        ? intl.formatMessage(messages.reasonRequester)
        : intl.formatMessage(messages.reasonAdmin);

  const formats = (row: { ebook: boolean; audiobook: boolean }) => {
    const list = [
      row.ebook ? intl.formatMessage(messages.ebook) : null,
      row.audiobook ? intl.formatMessage(messages.audiobook) : null,
    ].filter(Boolean);

    return list.length
      ? intl.formatMessage(messages.onServer, { formats: list.join(', ') })
      : intl.formatMessage(messages.notOnServer);
  };

  const bookTitle = (row: {
    olId: string | null;
    title: string | null;
    authors: string[];
  }) => (
    <div className="min-w-0">
      {row.olId ? (
        <Link
          href={`/book/${row.olId}`}
          className="font-semibold text-white hover:underline"
        >
          {row.title ?? intl.formatMessage(messages.unknownTitle)}
        </Link>
      ) : (
        <span className="font-semibold text-white">
          {row.title ?? intl.formatMessage(messages.unknownTitle)}
        </span>
      )}
      {row.authors.length > 0 && (
        <span className="text-gray-400"> · {row.authors.join(', ')}</span>
      )}
    </div>
  );

  if (!data) {
    return <LoadingSpinner />;
  }

  return (
    <>
      <PageTitle
        title={[
          intl.formatMessage(messages.privateBooks),
          intl.formatMessage(globalMessages.settings),
        ]}
      />
      <div className="mb-6">
        <h3 className="heading">{intl.formatMessage(messages.privateBooks)}</h3>
        <p className="description">
          {intl.formatMessage(messages.description)}
        </p>
        <p className="description">{intl.formatMessage(messages.needsAbs)}</p>
      </div>

      <h3 className="heading">{intl.formatMessage(messages.rules)}</h3>
      <div className="section">
        <div className="form-row">
          <label htmlFor="private-subjects" className="text-label">
            {intl.formatMessage(messages.subjects)}
            <span className="label-tip">
              {intl.formatMessage(messages.subjectsTip)}
            </span>
          </label>
          <div className="form-input-area">
            <div className="form-input-field">
              <input
                id="private-subjects"
                type="text"
                value={subjects}
                onChange={(e) => setSubjects(e.target.value)}
              />
            </div>
          </div>
        </div>
        <div className="form-row">
          <label htmlFor="private-requester" className="checkbox-label">
            {intl.formatMessage(messages.requesterChoice)}
            <span className="label-tip">
              {intl.formatMessage(messages.requesterChoiceTip)}
            </span>
          </label>
          <div className="form-input-area">
            <input
              id="private-requester"
              type="checkbox"
              checked={requesterChoice}
              onChange={() => setRequesterChoice(!requesterChoice)}
            />
          </div>
        </div>
        <div className="actions">
          <div className="flex justify-end">
            <Button
              buttonType="primary"
              disabled={saving}
              onClick={() => saveSettings()}
            >
              {intl.formatMessage(saving ? messages.saving : messages.save)}
            </Button>
          </div>
        </div>
      </div>

      <h3 className="heading mt-10">{intl.formatMessage(messages.viewers)}</h3>
      <p className="description">{intl.formatMessage(messages.viewersTip)}</p>
      <div className="section" data-testid="private-books-viewers">
        {data.viewers.map((viewer) => (
          <div className="form-row" key={`viewer-${viewer.id}`}>
            <label
              htmlFor={`private-viewer-${viewer.id}`}
              className="checkbox-label"
            >
              {viewer.displayName}
            </label>
            <div className="form-input-area">
              <input
                id={`private-viewer-${viewer.id}`}
                type="checkbox"
                checked={viewer.seesAll}
                onChange={() => setViewer(viewer.id, !viewer.seesAll)}
              />
            </div>
          </div>
        ))}
      </div>

      <h3 className="heading mt-10">{intl.formatMessage(messages.books)}</h3>
      <div className="section" data-testid="private-books-list">
        {data.books.length === 0 ? (
          <p className="text-sm text-gray-400">
            {intl.formatMessage(messages.noBooks)}
          </p>
        ) : (
          <ul className="divide-y divide-gray-700">
            {data.books.map((book) => (
              <li
                key={`private-${book.mediaId}`}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 text-sm">
                  {bookTitle(book)}
                  <div className="text-gray-400">
                    {reason(book.source)} · {formats(book)} ·{' '}
                    {book.openedBy.length
                      ? intl.formatMessage(messages.openedBy, {
                          names: book.openedBy
                            .map((user) => user.displayName)
                            .join(', '),
                        })
                      : intl.formatMessage(messages.openedByNobody)}
                  </div>
                </div>
                <Button
                  buttonType="default"
                  buttonSize="sm"
                  onClick={() => setPrivate(book.olId, false)}
                >
                  {intl.formatMessage(messages.makePublic)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h3 className="heading mt-10">{intl.formatMessage(messages.byPerson)}</h3>
      <p className="description">{intl.formatMessage(messages.byPersonTip)}</p>
      <div className="section">
        <div className="form-row">
          <label htmlFor="private-person" className="text-label">
            {intl.formatMessage(messages.choosePerson)}
          </label>
          <div className="form-input-area">
            <div className="form-input-field">
              <select
                id="private-person"
                value={person}
                onChange={(e) => setPerson(e.target.value)}
              >
                <option value="">
                  {intl.formatMessage(messages.choosePerson)}
                </option>
                {(users?.results ?? []).map((user) => (
                  <option key={`person-${user.id}`} value={user.id}>
                    {user.displayName}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        {person &&
          (!personRequests ? (
            <LoadingSpinner />
          ) : personRequests.results.length === 0 ? (
            <p className="text-sm text-gray-400">
              {intl.formatMessage(messages.noRequests)}
            </p>
          ) : (
            <ul
              className="divide-y divide-gray-700"
              data-testid="private-books-person"
            >
              {personRequests.results.map((row) => (
                <li
                  key={`person-book-${row.mediaId}`}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 text-sm">
                    {bookTitle(row)}
                    <div className="text-gray-400">{formats(row)}</div>
                  </div>
                  <Button
                    buttonType={row.isPrivate ? 'default' : 'warning'}
                    buttonSize="sm"
                    onClick={() => setPrivate(row.olId, !row.isPrivate)}
                  >
                    {intl.formatMessage(
                      row.isPrivate ? messages.makePublic : messages.makePrivate
                    )}
                  </Button>
                </li>
              ))}
            </ul>
          ))}
      </div>
    </>
  );
};

export default SettingsPrivateBooks;
