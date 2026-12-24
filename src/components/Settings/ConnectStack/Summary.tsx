import defineMessages from '@app/utils/defineMessages';
import type { PublicStackChange } from '@server/lib/stack/changes';
import type { StackCheck } from '@server/lib/stack/checks';
import type { DiscoveredApp } from '@server/lib/stack/discovery';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { requestsOf } from './plan';

const messages = defineMessages('components.Settings.ConnectStack', {
  statConnected: '{count, plural, one {app connected} other {apps connected}}',
  statLinked: 'linked to Prowlarr',
  statRecommended: 'recommended settings on',
  statOf: 'of {total}',
});

// The directory is a personal choice, and Cleanuparr cannot be set up yet
const RECOMMENDED: StackCheck['kind'][] = [
  'failedDownloadHandling',
  'nzbgetFakeDetector',
  'nzbgetFileNames',
  'prowlarrSync',
];

const Stat = ({
  value,
  total,
  children,
}: {
  value: number | undefined;
  total?: ReactNode;
  children: ReactNode;
}) => (
  <div className="flex items-center justify-between gap-4 border-t border-as-line py-4 first:border-t-0 first:pt-0 last:pb-0 sm:flex-1 sm:flex-col-reverse sm:items-start sm:justify-end sm:gap-1.5 sm:rounded-[22px] sm:border-0 sm:bg-as-surface sm:px-6 sm:py-[22px] sm:first:pt-[22px] sm:last:pb-[22px]">
    <dt className="text-base text-as-ink-muted first-letter:uppercase sm:text-[14.5px] sm:first-letter:normal-case">
      {children}
    </dt>
    <dd className="flex flex-none items-baseline gap-2 font-display text-2xl font-medium leading-none text-as-ink sm:h-[30px] sm:text-[30px] sm:leading-none">
      {value === undefined ? (
        <span className="inline-block h-6 w-8 animate-pulse rounded-lg bg-as-raised align-middle" />
      ) : (
        <>
          {value}
          {total && (
            <span className="text-base leading-none text-as-ink-faint">
              {total}
            </span>
          )}
        </>
      )}
    </dd>
  </div>
);

/** How the stack stands, in three numbers */
const Summary = ({
  apps,
  checks,
  changes,
}: {
  /** Undefined while they are still being looked for */
  apps?: DiscoveredApp[];
  checks?: StackCheck[];
  changes: PublicStackChange[];
}) => {
  const intl = useIntl();
  const connected = apps?.filter(
    (app) => app.state === 'connected' && !!requestsOf(app.kind)
  ).length;
  const sync = checks?.find((check) => check.kind === 'prowlarrSync');
  const hasProwlarr = !apps || apps.some((app) => app.kind === 'prowlarr');

  // One per kind, on when it is on everywhere. NZBGet cannot be looked at
  // without its password: what Allseerr turned on there still counts.
  const known = RECOMMENDED.flatMap((kind) => {
    const mine = (checks ?? []).filter((check) => check.kind === kind);
    const read = mine.filter((check) =>
      ['on', 'partial', 'off'].includes(check.state)
    );
    if (read.length > 0) {
      return [read.every((check) => check.state === 'on')];
    }
    return mine.length > 0 &&
      changes.some(
        (change) => change.kind === kind && change.state === 'applied'
      )
      ? [true]
      : [];
  });
  const on = known.filter(Boolean).length;

  return (
    <dl className="rounded-[22px] bg-as-surface px-4 py-[22px] sm:flex sm:gap-3.5 sm:bg-transparent sm:p-0">
      <Stat value={connected}>
        {intl.formatMessage(messages.statConnected, { count: connected ?? 0 })}
      </Stat>
      {hasProwlarr && (
        <Stat
          value={
            checks
              ? (sync?.items.filter((item) => item.value !== 'not_linked')
                  .length ?? 0)
              : undefined
          }
        >
          {intl.formatMessage(messages.statLinked)}
        </Stat>
      )}
      {(!checks || known.length > 0) && (
        <Stat
          value={checks ? on : undefined}
          total={intl.formatMessage(messages.statOf, { total: known.length })}
        >
          {intl.formatMessage(messages.statRecommended)}
        </Stat>
      )}
    </dl>
  );
};

export default Summary;
