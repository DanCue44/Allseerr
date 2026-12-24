import defineMessages from '@app/utils/defineMessages';
import type { DiscoveredApp } from '@server/lib/stack/discovery';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import AppChoices from './AppChoices';
import type { TypedLogin } from './LoginForm';
import LoginForm from './LoginForm';
import type { Tone } from './parts';
import { AppTile, LinkButton, Status, linkStyle, noteText } from './parts';
import type { AppChoice, AppDetails, AppStatus } from './plan';
import { browserUrl, destinationsOf } from './plan';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  connected: 'Connected',
  silent: 'Not answering',
  willConnect: 'Will connect',
  leftOut: 'Left out',
  noFolder: 'Needs a folder',
  ready: 'Ready',
  needsKey: 'Needs its API key',
  needsPassword: 'Password for {count, plural, one {# extra} other {# extras}}',
  needsPasswordOnly: 'Needs its password',
  reading: 'Checking…',
  problem: 'Could not be read',
  found: 'Found',

  savedAs: 'Already in Allseerr as {name}.',
  savedSilent:
    'In Allseerr as {name}, but nothing answers at this address right now.',
  keyChecked: 'Key checked (ends in {hint}).',
  leftAlone: 'Allseerr leaves this one alone.',
  oneMore:
    'There is more than one {app} here. If this one is for 4K, say so under Change.',
  addFolder:
    'It has no root folder yet. Add one in {app} under Settings, Media Management, then search again.',
  indexers:
    'Hands its {count, plural, one {indexer} other {# indexers}} to your apps.',
  noIndexers:
    'It has no indexers yet. Add them in {app}, and your apps get them from there.',
  passwordChecked: 'Password checked. It is only used for the extras.',
  nothingYet: 'There is nothing to set up in it from here yet.',

  change: 'Change',
  closeChange: 'Close',
  tryAgain: 'Try again',

  pasteKey: "Paste {app}'s API key",
  checkKey: 'Check key',
  checking: 'Checking…',
  whereKey: 'It is in {app} under Settings, General, Security.',
  open: 'Open {app}',
  password: '{app} password',
  username: 'User name',
  checkPassword: 'Check password',
  whyPassword:
    'Only for the {count, plural, one {extra} other {# extras}} in {app}. Leave it empty to skip them.',
  usernameFrom: 'The user name ({username}) comes from {app}.',
});

const STATUS: Record<
  Exclude<AppStatus, 'needs_password'>,
  [Tone, keyof typeof messages]
> = {
  connected: ['ok', 'connected'],
  silent: ['bad', 'silent'],
  will_connect: ['ok', 'willConnect'],
  left_out: ['muted', 'leftOut'],
  no_folder: ['warn', 'noFolder'],
  ready: ['ok', 'ready'],
  needs_key: ['warn', 'needsKey'],
  reading: ['muted', 'reading'],
  problem: ['bad', 'problem'],
  found: ['muted', 'found'],
};

/** "4.0.17.2952" is more than anybody wants to know */
const shortVersion = (version: string | undefined) =>
  version?.split('.').slice(0, 3).join('.');

interface AppRowProps {
  app: DiscoveredApp;
  status: AppStatus;
  details?: AppDetails;
  choice?: AppChoice;
  /** Another one like it was found, and nothing says which is the 4K one */
  oneOfMore?: boolean;
  /** NZBGet: the extras its password is for, and what is known of its login */
  waiting?: { extras: number; username?: string; knownBy?: string };
  onChoice: (choice: AppChoice) => void;
  onLogin: (login: TypedLogin) => Promise<string | undefined>;
  onRetry: () => void;
}

/** One app that was found: what it is, what happens to it, what it needs */
const AppRow = ({
  app,
  status,
  details = {},
  choice = {},
  oneOfMore = false,
  waiting,
  onChoice,
  onLogin,
  onRetry,
}: AppRowProps) => {
  const intl = useIntl();
  const words = useWords();
  const [changing, setChanging] = useState(false);
  const extras = waiting?.extras ?? 0;
  const values = { app: app.name };

  const badge = () => {
    if (status === 'needs_password') {
      return (
        <Status tone="info">
          {extras > 0
            ? intl.formatMessage(messages.needsPassword, { count: extras })
            : intl.formatMessage(messages.needsPasswordOnly)}
        </Status>
      );
    }
    const [tone, message] = STATUS[status];
    return <Status tone={tone}>{intl.formatMessage(messages[message])}</Status>;
  };

  const canChange =
    !!details.arr && (status === 'will_connect' || status === 'left_out');
  const change = canChange && (
    <LinkButton
      aria-expanded={changing}
      onClick={() => setChanging(!changing)}
      className="-mb-2.5 sm:mb-0"
    >
      {intl.formatMessage(changing ? messages.closeChange : messages.change)}
    </LinkButton>
  );

  const note = (): ReactNode => {
    switch (status) {
      case 'connected':
        return intl.formatMessage(messages.savedAs, {
          name: app.saved?.name ?? app.name,
        });
      case 'silent':
        return intl.formatMessage(messages.savedSilent, {
          name: app.saved?.name ?? app.name,
        });
      case 'will_connect':
        return (
          <>
            {details.arr &&
              destinationsOf(details.arr, choice)
                .map(words.destination)
                .join(' ')}{' '}
            {app.keySource === 'typed' &&
              app.keyHint &&
              `${intl.formatMessage(messages.keyChecked, {
                hint: app.keyHint,
              })} `}
            {oneOfMore &&
              `${intl.formatMessage(messages.oneMore, {
                app: app.label,
              })} `}
            {change}
          </>
        );
      case 'left_out':
        return (
          <>
            {intl.formatMessage(messages.leftAlone)} {change}
          </>
        );
      case 'no_folder':
        return intl.formatMessage(messages.addFolder, values);
      case 'ready':
        if (app.kind !== 'prowlarr') {
          return intl.formatMessage(messages.passwordChecked);
        }
        return (
          details.indexers &&
          intl.formatMessage(
            details.indexers.total > 0
              ? messages.indexers
              : messages.noIndexers,
            { ...values, count: details.indexers.total }
          )
        );
      case 'problem':
        return (
          <>
            {details.problem}{' '}
            <LinkButton onClick={onRetry}>
              {intl.formatMessage(messages.tryAgain)}
            </LinkButton>
          </>
        );
      case 'found':
        return intl.formatMessage(messages.nothingYet);
      default:
        return undefined;
    }
  };

  const panel = (): ReactNode => {
    if (status === 'needs_key') {
      const url = browserUrl(app.url, window.location.hostname);
      return (
        <LoginForm
          secret="apiKey"
          label={intl.formatMessage(messages.pasteKey, values)}
          action={intl.formatMessage(messages.checkKey)}
          busyLabel={intl.formatMessage(messages.checking)}
          tryWhenLeft
          onSubmit={onLogin}
        >
          {intl.formatMessage(messages.whereKey, values)}{' '}
          {url && (
            <a
              href={`${url}/settings/general`}
              target="_blank"
              rel="noreferrer"
              className={linkStyle}
            >
              {intl.formatMessage(messages.open, values)}
            </a>
          )}
        </LoginForm>
      );
    }
    if (status === 'needs_password') {
      return (
        <LoginForm
          secret="password"
          label={intl.formatMessage(messages.password, values)}
          usernameLabel={
            waiting?.username
              ? undefined
              : intl.formatMessage(messages.username)
          }
          username={waiting?.username}
          action={intl.formatMessage(messages.checkPassword)}
          busyLabel={intl.formatMessage(messages.checking)}
          tryWhenLeft
          onSubmit={onLogin}
        >
          {extras > 0 &&
            intl.formatMessage(messages.whyPassword, {
              ...values,
              count: extras,
            })}{' '}
          {waiting?.username &&
            waiting.knownBy &&
            intl.formatMessage(messages.usernameFrom, {
              username: waiting.username,
              app: waiting.knownBy,
            })}
        </LoginForm>
      );
    }
    return canChange && changing && details.arr ? (
      <AppChoices
        name={app.name}
        arr={details.arr}
        choice={choice}
        onChange={onChoice}
      />
    ) : undefined;
  };

  const noteContent = note();
  const panelContent = panel();

  return (
    <li
      className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-3 border-t border-as-line py-5 first:border-t-0 first:pt-1.5 last:pb-0.5 sm:grid-cols-[44px_minmax(0,1fr)_auto] sm:gap-x-3.5 sm:py-4 sm:first:pt-1 sm:last:pb-1"
      data-testid={`stack-app-${app.id}`}
    >
      <AppTile
        kind={app.kind}
        label={app.label}
        className="col-start-1 row-span-2 row-start-1"
      />
      <h4 className="col-start-2 row-start-1 min-w-0 self-end break-words text-[17px] font-extrabold leading-snug text-as-ink sm:text-base sm:leading-snug">
        {app.name}{' '}
        <span className="text-[15px] font-medium text-as-ink-faint sm:text-[13.5px]">
          {shortVersion(app.version)}
        </span>
      </h4>
      <div className="col-start-2 row-start-2 flex sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:self-center">
        {badge()}
      </div>
      <div className="col-span-2 row-start-3 mt-3 font-mono text-sm leading-normal text-as-ink-muted [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-2 sm:row-start-2 sm:mt-0 sm:truncate sm:text-[13px] sm:text-as-ink-faint">
        {app.url}
      </div>
      {noteContent && (
        <div
          className={`col-span-2 row-start-4 mt-2.5 [overflow-wrap:anywhere] sm:col-start-2 sm:mt-1.5 ${noteText}`}
        >
          {noteContent}
        </div>
      )}
      {panelContent && (
        <div className="col-span-2 row-start-5 mt-4 min-w-0 sm:col-start-2 sm:mt-3.5 sm:rounded-[18px] sm:bg-as-tile sm:px-[18px] sm:py-4">
          {panelContent}
        </div>
      )}
    </li>
  );
};

export default AppRow;
