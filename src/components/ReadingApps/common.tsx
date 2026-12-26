import CopyButton from '@app/components/Settings/CopyButton';
import defineMessages from '@app/utils/defineMessages';
import type { ReadingKind } from '@server/constants/userAccess';
import type {
  EreaderLogin,
  NewAppPassword,
  ReadingAppStatus,
} from '@server/interfaces/api/userAccessInterfaces';
import { useIntl } from 'react-intl';

export type { ReadingKind };

export const readingAppMessages = defineMessages('components.ReadingApps', {
  purposeaudiobook: 'Audiobooks',
  purposeebook: 'Ebooks',
  purposeaudiobookebook: 'Audiobooks and ebooks',
  purposecomic: 'Comics and manga',
  purposeebookcomic: 'Ebooks, comics and manga',
  purposeaudiobookshelf: 'Audiobooks and ebooks',
  purposekavita: 'Comics and manga',
  purposekomga: 'Comics and manga',
  purposegrimmory: 'Ebooks and audiobooks',
  username: 'Username',
  password: 'Password',
  shownOnce:
    'This password is shown only now. Copy it or note it somewhere safe.',
  emailed: 'We also emailed it to you.',
  ereaderIntro: 'Enter this on your e-reader:',
  ereaderAddress: 'Server',
  ereaderCrossPoint:
    'CrossPoint: open Settings, then CrossPoint Sync, and enter the three values. Set Server Type to KoSync and Document Matching to Binary, then choose Authenticate. In a book, use Sync Progress.',
  ereaderKoReader:
    'KOReader: in a book, open Tools, then Progress sync. Set the custom sync server, then log in. Do not register.',
  ereaderSameFile:
    'The book on your e-reader must be the EPUB from Audiobookshelf, not a converted copy.',
});

/**
 * What an app is for, in plain words, from the kinds the admin picked it for
 */
export const purposeMessage = (status: ReadingAppStatus) => {
  const key = `purpose${status.kinds.join('')}`;

  return (
    readingAppMessages[key as keyof typeof readingAppMessages] ??
    readingAppMessages[`purpose${status.app}`]
  );
};

// How long "Not now" keeps a nudge away
export const DISMISS_DAYS = 30;

// Stored for a prompt the person asked never to see again
const NEVER = 'never';

const dismissKey = (name: string, userId: number) =>
  `allseerr-reading-apps-${name}-${userId}`;

/**
 * Whether the person said "Not now" to this in the last 30 days, or asked
 * never to see it again. Browsers that block storage just show it again.
 */
export const isDismissed = (name: string, userId: number): boolean => {
  try {
    const stored = window.localStorage.getItem(dismissKey(name, userId));

    if (stored === NEVER) {
      return true;
    }

    const at = Number(stored);

    return !!at && Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
};

export const dismiss = (name: string, userId: number): void => {
  try {
    window.localStorage.setItem(dismissKey(name, userId), String(Date.now()));
  } catch {
    // Storage is blocked, so it is asked again next time
  }
};

export const dismissForever = (name: string, userId: number): void => {
  try {
    window.localStorage.setItem(dismissKey(name, userId), NEVER);
  } catch {
    // Storage is blocked, so it is asked again next time
  }
};

/**
 * A new username and password, with copy buttons, shown once
 */
export const NewPasswordBox = ({ password }: { password: NewAppPassword }) => {
  const intl = useIntl();

  return (
    <div
      className="mt-4 rounded-xl p-4 ring-1 ring-as-line"
      data-testid="reading-app-password"
    >
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm">
        <span className="text-as-ink-muted">
          {intl.formatMessage(readingAppMessages.username)}
        </span>
        <code className="truncate">{password.username}</code>
        <CopyButton textToCopy={password.username} />
        <span className="text-as-ink-muted">
          {intl.formatMessage(readingAppMessages.password)}
        </span>
        <code className="truncate">{password.password}</code>
        <CopyButton textToCopy={password.password} />
      </div>
      <p className="mt-3 text-xs text-as-ink-muted">
        {intl.formatMessage(readingAppMessages.shownOnce)}
        {password.emailed &&
          ` ${intl.formatMessage(readingAppMessages.emailed)}`}
      </p>
    </div>
  );
};

/**
 * What to type into an e-reader, shown once. Nothing is cut off, as it is
 * typed by hand.
 */
export const EreaderLoginBox = ({ login }: { login: EreaderLogin }) => {
  const intl = useIntl();
  const values = [
    { label: readingAppMessages.ereaderAddress, value: login.address },
    { label: readingAppMessages.username, value: login.username },
    { label: readingAppMessages.password, value: login.password },
  ];

  return (
    <div
      className="mt-4 max-w-xl rounded-xl p-4 text-sm ring-1 ring-as-line"
      data-testid="ereader-login"
    >
      <p className="font-semibold">
        {intl.formatMessage(readingAppMessages.ereaderIntro)}
      </p>
      <dl className="mt-3 space-y-3">
        {values.map(({ label, value }) => (
          <div key={label.id} className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <dt className="text-xs text-as-ink-muted">
                {intl.formatMessage(label)}
              </dt>
              <dd>
                <code className="break-all">{value}</code>
              </dd>
            </div>
            <CopyButton textToCopy={value} />
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-as-ink-muted">
        {intl.formatMessage(readingAppMessages.shownOnce)}
      </p>
      <div className="mt-4 space-y-2 text-as-ink-muted">
        <p>{intl.formatMessage(readingAppMessages.ereaderCrossPoint)}</p>
        <p>{intl.formatMessage(readingAppMessages.ereaderKoReader)}</p>
        <p>{intl.formatMessage(readingAppMessages.ereaderSameFile)}</p>
      </div>
    </div>
  );
};
