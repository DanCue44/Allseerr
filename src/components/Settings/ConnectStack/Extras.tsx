import defineMessages from '@app/utils/defineMessages';
import { CheckIcon } from '@heroicons/react/24/solid';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { useIntl } from 'react-intl';
import { Card, LinkButton, bodyText, linkStyle, noteText } from './parts';
import type { ExtraBlock, ExtraKind, StackExtra } from './plan';
import { isTicked } from './plan';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  extras: 'Extras',
  extrasText:
    'The ticked ones are done with the same button. Every one can be undone afterwards.',
  extrasNone: 'Nothing is left to turn on. Everything Allseerr checks is set.',
  extrasReading: 'Looking at how your apps are set up…',
  extrasFailed: 'Your apps could not be checked for extras.',
  tryAgain: 'Try again',
  seeChanges: 'See what was changed so far',
  whatChanges: 'What this changes',
  hideChanges: 'Hide',

  linkTitle: 'Give {apps} your indexers',
  linkTitleAny: 'Give your apps your indexers',
  linkText:
    '{count, plural, one {Links it to Prowlarr and keeps it in sync.} other {Links them to Prowlarr and keeps them in sync.}}',
  linkDetail:
    'Adds {apps} in Prowlarr under Settings, Apps, with full sync. Prowlarr then puts its indexers there by itself. Undo takes both out again.',
  linkNoIndexers:
    'Prowlarr has no indexers yet. Once you add some there, your apps get them.',

  fakeTitle: 'Catch fake downloads early',
  fakeText: 'Installs FakeDetector {version} in {apps} and turns it on.',
  fakeTextInstalled:
    'FakeDetector is in {apps}, but not turned on for every download. Somebody chose that, so it stays that way unless you tick it.',
  fakeTextWaiting: 'Installs FakeDetector in NZBGet and turns it on.',
  fakeDetail:
    "Gets the extension from NZBGet's own list and adds it to Extensions, also in categories that have a list of their own. It looks at new downloads only. Where an update of NZBGet would remove it, the folder for extensions moves next to NZBGet's settings first. NZBGet restarts and keeps its queue.",

  namesTitle: 'Give scrambled files their real names',
  namesText:
    '{count, plural, one {Turns on one NZBGet option, {options}.} other {Turns on # NZBGet options: {options}.}}',
  namesTextWaiting: "Turns on NZBGet's own renaming.",
  namesDetailWaiting:
    'Sets ParRename, RarRename and DirectRename to yes in NZBGet, where they are off, under Settings, Check and Repair. NZBGet restarts once and keeps its queue.',
  namesDetail:
    'Sets {options} to yes in {apps} under Settings, Check and Repair. NZBGet restarts once and keeps its queue.',

  retryTitle: 'Retry failed downloads in {apps}',
  retryText:
    '{partly, select, true {Partly off} other {Off}} in {apps} today. Somebody chose that, so it stays off unless you tick it.',
  retryDetail:
    'Turns on Redownload Failed under Settings, Download Clients, and has failed downloads removed from each download client. A download that fails is thrown out, and another one is looked for.',

  syncTitle: 'Keep the indexers in {apps} in sync',
  syncText:
    '{count, plural, one {It only takes} other {They only take}} new indexers from Prowlarr today. Tick to pass later changes on too.',
  syncTextOff:
    'Switched off in Prowlarr today. Somebody chose that, so it stays off unless you tick it.',
  syncTextMixed:
    'They take only new indexers from Prowlarr today, or none at all. Tick to pass every change on.',
  syncDetail:
    'Sets the sync level of {apps} in Prowlarr, under Settings, Apps, to Full Sync. Prowlarr then changes and removes its indexers there too.',

  directoryTitle: 'List this server in the NoBookEnds directory',
  directoryText:
    'People who sign in to NoBookEnds with Plex find this Allseerr without typing its address. Always your choice.',
  directoryDetail:
    'Shares the Application URL and a one-way code for your Plex server with the NoBookEnds directory, nothing else. Undo takes them out again.',

  blockedProwlarrKey: "Needs Prowlarr's API key first.",
  blockedNzbgetPassword: 'Needs the NZBGet password first.',
  blockedNzbgetTooOld: 'Needs NZBGet 23 or newer.',
  blockedNotRunnable:
    'It is installed, but NZBGet cannot run it: Python is missing there.',
  blockedApplicationUrl:
    'Needs the Application URL first. <link>Open General settings</link>',
  blockedPlex: 'Needs Plex to be set up first.',
});

const BLOCKED: Record<ExtraBlock, keyof typeof messages> = {
  prowlarr_key: 'blockedProwlarrKey',
  nzbget_password: 'blockedNzbgetPassword',
  nzbget_too_old: 'blockedNzbgetTooOld',
  not_runnable: 'blockedNotRunnable',
  application_url: 'blockedApplicationUrl',
  plex: 'blockedPlex',
};

/** The round green tick, for something the button will do */
const RoundTick = ({
  id,
  checked,
  disabled,
  onChange,
  children,
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) => (
  <label
    htmlFor={id}
    className={`mb-0 flex gap-3 text-base font-normal leading-normal ${
      disabled ? 'cursor-default' : 'cursor-pointer'
    }`}
  >
    <input
      type="checkbox"
      id={id}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
      className="peer sr-only"
    />
    <span
      aria-hidden="true"
      className="mt-px flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full border-2 border-as-line-strong text-transparent transition peer-checked:border-as-ok-bg peer-checked:bg-as-ok-bg peer-checked:text-as-ok peer-focus-visible:ring-2 peer-focus-visible:ring-as-accent peer-disabled:border-dashed"
    >
      <CheckIcon className="h-3.5 w-3.5" />
    </span>
    <span className="min-w-0 flex-1">{children}</span>
  </label>
);

const ExtraRow = ({
  extra,
  ticked,
  onTick,
}: {
  extra: StackExtra;
  ticked: boolean;
  onTick: (ticked: boolean) => void;
}) => {
  const intl = useIntl();
  const { list } = useWords();
  const id = useId();
  const [open, setOpen] = useState(false);
  const { kind, blocked } = extra;
  const waiting = blocked === 'nzbget_password';

  const values = {
    apps: list(extra.apps),
    count:
      extra.kind === 'nzbgetFileNames'
        ? (extra.options?.length ?? 0)
        : extra.apps.length,
    options: list(extra.options ?? []),
    version: extra.version ?? '',
    partly: String(!!extra.partly),
  };
  const say = (key: keyof typeof messages) =>
    intl.formatMessage(messages[key], values);

  const [title, text, detail] = ((): [string, string | undefined, string] => {
    switch (kind) {
      case 'prowlarrLink':
        return blocked
          ? [say('linkTitleAny'), undefined, '']
          : [
              say('linkTitle'),
              extra.indexers === 0 ? say('linkNoIndexers') : say('linkText'),
              say('linkDetail'),
            ];
      case 'nzbgetFakeDetector':
        return [
          say('fakeTitle'),
          waiting
            ? say('fakeTextWaiting')
            : blocked
              ? undefined
              : say(extra.installed ? 'fakeTextInstalled' : 'fakeText'),
          say('fakeDetail'),
        ];
      case 'nzbgetFileNames':
        return [
          say('namesTitle'),
          blocked ? say('namesTextWaiting') : say('namesText'),
          blocked ? say('namesDetailWaiting') : say('namesDetail'),
        ];
      case 'failedDownloadHandling':
        return [say('retryTitle'), say('retryText'), say('retryDetail')];
      case 'prowlarrFullSync':
        return [
          say('syncTitle'),
          say(
            extra.sync === 'disabled'
              ? 'syncTextOff'
              : extra.sync === 'mixed'
                ? 'syncTextMixed'
                : 'syncText'
          ),
          say('syncDetail'),
        ];
      case 'nobookendsDirectory':
        return [
          say('directoryTitle'),
          say('directoryText'),
          say('directoryDetail'),
        ];
    }
  })();

  return (
    <li className="py-[11px] sm:py-[9px]" data-testid={`stack-extra-${kind}`}>
      <RoundTick
        id={id}
        checked={ticked}
        disabled={!!blocked}
        onChange={onTick}
      >
        <span className="block font-bold text-as-ink">{title}</span>
        {text && (
          <span className={`mt-0.5 block sm:mt-0 ${noteText}`}>{text}</span>
        )}
      </RoundTick>
      <div className={`ml-[34px] ${noteText}`}>
        {blocked && (
          <p className="text-as-info">
            {intl.formatMessage(messages[BLOCKED[blocked]], {
              link: (chunks: ReactNode) => (
                <Link key="link" href="/settings/main" className={linkStyle}>
                  {chunks}
                </Link>
              ),
            })}
          </p>
        )}
        {detail && (
          <>
            {open && <p className="my-2 sm:my-1.5">{detail}</p>}
            <LinkButton
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className="-mb-2.5 sm:mb-0"
            >
              {intl.formatMessage(
                open ? messages.hideChanges : messages.whatChanges
              )}
            </LinkButton>
          </>
        )}
      </div>
    </li>
  );
};

/** Good things that are off, each with a tick */
const Extras = ({
  extras,
  ticks,
  reading,
  failed,
  hasChanges,
  onTick,
  onRetry,
}: {
  extras: StackExtra[];
  ticks: Partial<Record<ExtraKind, boolean>>;
  reading: boolean;
  failed: boolean;
  hasChanges: boolean;
  onTick: (kind: ExtraKind, ticked: boolean) => void;
  onRetry: () => void;
}) => {
  const intl = useIntl();
  const text = failed
    ? messages.extrasFailed
    : extras.length > 0
      ? messages.extrasText
      : reading
        ? messages.extrasReading
        : messages.extrasNone;

  return (
    <Card title={intl.formatMessage(messages.extras)}>
      <p className={`mt-2 ${bodyText}`}>{intl.formatMessage(text)}</p>
      {failed && (
        <LinkButton onClick={onRetry}>
          {intl.formatMessage(messages.tryAgain)}
        </LinkButton>
      )}
      {extras.length > 0 && (
        <ul
          className={`mt-3 sm:mt-4 ${reading ? 'opacity-60' : ''}`}
          aria-busy={reading}
        >
          {extras.map((extra) => (
            <ExtraRow
              key={extra.kind}
              extra={extra}
              ticked={isTicked(extra, ticks)}
              onTick={(ticked) => onTick(extra.kind, ticked)}
            />
          ))}
        </ul>
      )}
      {hasChanges && (
        <p className={`mt-1 sm:mt-3 ${bodyText}`}>
          <Link
            href="/settings/stack/connect?view=changes"
            shallow
            className={linkStyle}
          >
            {intl.formatMessage(messages.seeChanges)}
          </Link>
        </p>
      )}
    </Card>
  );
};

export default Extras;
