import {
  AppTile,
  LinkButton,
  Status,
  linkStyle,
  monoText,
  noteText,
} from '@app/components/Settings/ConnectStack/parts';
import { browserUrl } from '@app/components/Settings/ConnectStack/plan';
import useToasts from '@app/hooks/useToasts';
import defineMessages from '@app/utils/defineMessages';
import type {
  HealthApp,
  HealthProblem,
  StackHealth,
} from '@server/lib/stack/health';
import axios from 'axios';
import Link from 'next/link';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import useHealthWords from './useHealthWords';

const messages = defineMessages('components.Settings.StackHealth', {
  working: 'Working',
  attention: 'Needs a look',
  silent: 'Not answering',
  key: 'Wrong key',
  address: 'Wrong address',
  reports: 'Reports an error',
  unknown: 'Cannot tell',
  justDown: 'Just went down',
  minutes:
    'Down for {count, plural, one {# minute} other {# minutes}}, since {time}',
  hours: 'Down for {count, plural, one {# hour} other {# hours}}, since {time}',
  days: 'Down for {count, plural, one {# day} other {# days}}',
  usedBy: 'Used by {apps}',
  waiting:
    '{count, plural, one {# request is} other {# requests are}} waiting for it and will be sent when it is back.',
  resent:
    '{count, plural, one {# request that was waiting was} other {# requests that were waiting were}} sent at {time}.',
  checkAddress: 'Check the address',
  enterKey: 'Enter the new key',
  pickFolder: 'Pick another folder',
  open: 'Open {app}',
  turnOn: 'Turn on',
  turningOn: 'Turning on...',
  failed: 'That could not be turned on in {app}.',
  done: 'Turned on in {app}. You can undo it under Connect your stack.',
});

const shortVersion = (version: string | undefined) =>
  version?.split('.').slice(0, 3).join('.');

const dots = {
  error: 'text-as-bad',
  warning: 'text-as-warn',
  tip: 'text-as-ink-faint',
};

interface FixResult {
  state: 'done' | 'already' | 'failed';
  detail?: string;
  health: StackHealth;
}

const HealthRow = ({
  app,
  now,
  onHealth,
}: {
  app: HealthApp;
  now: number;
  onHealth: (health: StackHealth) => void;
}) => {
  const intl = useIntl();
  const words = useHealthWords(app);
  const { addToast } = useToasts();
  const [busy, setBusy] = useState(false);
  const values = { app: app.label };

  const badge = () => {
    switch (app.state) {
      case 'ok':
        return (
          <Status tone="ok">{intl.formatMessage(messages.working)}</Status>
        );
      case 'attention':
        return (
          <Status tone="warn">{intl.formatMessage(messages.attention)}</Status>
        );
      case 'unknown':
        return (
          <Status tone="muted">{intl.formatMessage(messages.unknown)}</Status>
        );
      case 'down': {
        const kind = app.problems[0]?.kind;
        const message =
          kind === 'unauthorized'
            ? messages.key
            : kind === 'wrong_address'
              ? messages.address
              : kind === 'app_error'
                ? messages.reports
                : messages.silent;
        return <Status tone="bad">{intl.formatMessage(message)}</Status>;
      }
    }
  };

  const downFor = (since: string) => {
    const minutes = Math.floor((now - Date.parse(since)) / 60000);
    if (minutes < 1) return intl.formatMessage(messages.justDown);
    if (minutes >= 1440)
      return intl.formatMessage(messages.days, {
        count: Math.floor(minutes / 1440),
      });
    return intl.formatMessage(
      minutes < 60 ? messages.minutes : messages.hours,
      {
        count: minutes < 60 ? minutes : Math.floor(minutes / 60),
        time: intl.formatTime(since),
      }
    );
  };

  const turnOn = async (fix: NonNullable<HealthProblem['fix']>) => {
    setBusy(true);
    const failed = (detail?: string) =>
      addToast(
        [intl.formatMessage(messages.failed, values), detail]
          .filter(Boolean)
          .join(' '),
        { appearance: 'error', autoDismiss: true }
      );
    try {
      const { data } = await axios.post<FixResult>(
        '/api/v1/settings/stack/health/fix',
        { appId: app.id, fix }
      );
      onHealth(data.health);
      if (data.state === 'failed') failed(data.detail);
      if (data.state === 'done')
        addToast(intl.formatMessage(messages.done, values), {
          appearance: 'success',
          autoDismiss: true,
        });
    } catch (error) {
      failed(
        axios.isAxiosError(error) ? error.response?.data?.message : undefined
      );
    } finally {
      setBusy(false);
    }
  };

  const action = (problem: HealthProblem) => {
    const services = (
      message:
        | typeof messages.checkAddress
        | typeof messages.enterKey
        | typeof messages.pickFolder
    ) => (
      <Link href="/settings/services" className={`${linkStyle} max-sm:w-full`}>
        {intl.formatMessage(message)}
      </Link>
    );
    switch (problem.kind) {
      case 'unreachable':
        return !app.usedBy && services(messages.checkAddress);
      case 'wrong_address':
        return !app.usedBy && services(messages.checkAddress);
      case 'unauthorized':
        return services(messages.enterKey);
      case 'folder_not_in_app':
        return services(messages.pickFolder);
      case 'no_root_folder': {
        const base =
          app.externalUrl ||
          (app.url &&
            typeof window !== 'undefined' &&
            browserUrl(app.url, window.location.hostname));
        return (
          base && (
            <a
              className={`${linkStyle} max-sm:w-full`}
              href={`${base.replace(/\/$/, '')}/settings/mediamanagement`}
              target="_blank"
              rel="noreferrer"
            >
              {intl.formatMessage(messages.open, values)}
            </a>
          )
        );
      }
      case 'failed_downloads_off':
        return (
          <LinkButton
            className="max-sm:w-full"
            disabled={busy}
            onClick={() => turnOn(problem.fix ?? 'failedDownloadHandling')}
          >
            {intl.formatMessage(busy ? messages.turningOn : messages.turnOn)}
          </LinkButton>
        );
    }
  };

  return (
    <li
      className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-3 border-t border-as-line py-5 [overflow-wrap:anywhere] first:border-t-0 first:pt-1.5 last:pb-0.5 sm:grid-cols-[44px_minmax(0,1fr)_auto] sm:gap-x-3.5 sm:py-4 sm:first:pt-1 sm:last:pb-1"
      data-testid={`stack-health-${app.id}`}
    >
      <AppTile kind={app.kind} className="col-start-1 row-span-2 row-start-1" />
      <h4 className="col-start-2 row-start-1 min-w-0 self-end text-base font-extrabold leading-snug text-as-ink">
        {app.label}{' '}
        <span className="font-medium text-as-ink-faint sm:text-[13.5px]">
          {[
            app.name.toLowerCase() !== app.label.toLowerCase() && app.name,
            shortVersion(app.version),
          ]
            .filter(Boolean)
            .join(', ')}
        </span>
      </h4>
      <div className="col-start-2 row-start-2 flex sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:self-center">
        {badge()}
      </div>
      {app.url && (
        <div
          className={`col-span-2 row-start-3 mt-3 max-sm:text-base sm:col-span-1 sm:col-start-2 sm:row-start-2 sm:mt-0 sm:text-as-ink-faint ${monoText}`}
        >
          {app.url}
        </div>
      )}
      <div
        className={`col-span-2 row-start-4 mt-2.5 min-w-0 empty:hidden sm:col-start-2 sm:mt-1.5 ${noteText}`}
      >
        {app.state === 'down' && app.downSince && (
          <p>{downFor(app.downSince)}</p>
        )}
        {app.usedBy && (
          <p>
            {intl.formatMessage(messages.usedBy, {
              apps: intl.formatList(app.usedBy),
            })}
          </p>
        )}
        {app.waiting > 0 && (
          <p>{intl.formatMessage(messages.waiting, { count: app.waiting })}</p>
        )}
        {app.state !== 'down' &&
          app.resent &&
          now - Date.parse(app.resent.at) < 86400000 && (
            <p>
              {intl.formatMessage(messages.resent, {
                count: app.resent.count,
                time: intl.formatTime(app.resent.at),
              })}
            </p>
          )}
        {app.problems.length > 0 && (
          <ul className="space-y-1">
            {app.problems.map((problem, index) => (
              <li key={index} className="flex gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-2.5 h-1.5 w-1.5 flex-none rounded-full bg-current ${dots[problem.severity]}`}
                />
                <div className="min-w-0 flex-1">
                  {words(problem)} {action(problem)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
};

export default HealthRow;
