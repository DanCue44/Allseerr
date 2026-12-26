import defineMessages from '@app/utils/defineMessages';
import { CheckIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import type { ReadingKind } from '@server/constants/userAccess';
import type {
  NewAppPassword,
  ReadingAppStatus,
} from '@server/interfaces/api/userAccessInterfaces';
import { Fragment } from 'react';
import { useIntl } from 'react-intl';
import useClipboard from 'react-use-clipboard';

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
  copy: 'Copy {label}',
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

interface LoginValue {
  label: string;
  value: string;
}

const LoginValueRow = ({ label, value }: LoginValue) => {
  const intl = useIntl();
  const [isCopied, copy] = useClipboard(value, { successDuration: 1500 });
  const Icon = isCopied ? CheckIcon : ClipboardDocumentIcon;

  return (
    <div className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-as-ink-muted">{label}</dt>
        <dd className="mt-0.5 font-mono text-[15px] leading-6 text-as-ink [overflow-wrap:anywhere]">
          {/* A long address breaks before its path, not inside a word */}
          {value.split(/(?<=[^:/])(?=\/)/).map((part, index) => (
            <Fragment key={index}>
              {index > 0 && <wbr />}
              {part}
            </Fragment>
          ))}
        </dd>
      </div>
      <button
        type="button"
        onClick={() => copy()}
        aria-label={intl.formatMessage(readingAppMessages.copy, { label })}
        className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-as-ink-muted transition hover:bg-as-line hover:text-as-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-as-accent"
      >
        <Icon className="h-5 w-5" />
      </button>
    </div>
  );
};

/**
 * What to sign in with, each with a copy button. Nothing is cut off, as it
 * may be typed by hand on another device.
 */
export const LoginValues = ({ values }: { values: LoginValue[] }) => (
  <dl className="divide-y divide-as-line rounded-xl bg-as-tile px-4 py-1">
    {values.map((value) => (
      <LoginValueRow key={value.label} {...value} />
    ))}
  </dl>
);

/**
 * A new username and password, with copy buttons, shown once
 */
export const NewPasswordBox = ({ password }: { password: NewAppPassword }) => {
  const intl = useIntl();

  return (
    <div className="mt-4" data-testid="reading-app-password">
      <LoginValues
        values={[
          {
            label: intl.formatMessage(readingAppMessages.username),
            value: password.username,
          },
          {
            label: intl.formatMessage(readingAppMessages.password),
            value: password.password,
          },
        ]}
      />
      <p className="mt-3 text-sm text-as-ink-muted">
        {intl.formatMessage(readingAppMessages.shownOnce)}
        {password.emailed &&
          ` ${intl.formatMessage(readingAppMessages.emailed)}`}
      </p>
    </div>
  );
};
