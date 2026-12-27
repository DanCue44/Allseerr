import Button from '@app/components/Common/Button';
import { SmallLoadingSpinner } from '@app/components/Common/LoadingSpinner';
import {
  Card,
  bodyText,
  linkStyle,
  noteText,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import type { StackHealth as Health } from '@server/lib/stack/health';
import axios from 'axios';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FormattedRelativeTime, useIntl } from 'react-intl';
import useSWR from 'swr';
import HealthRow from './HealthRow';

const messages = defineMessages('components.Settings.StackHealth', {
  title: 'Stack',
  lead: 'Every app Allseerr works with, and how it is doing.',
  check: 'Check again',
  checking: 'Checking...',
  loading: 'Checking your apps...',
  error: 'Allseerr could not check your apps.',
  retry: 'Try again',
  checked: 'Checked {time}',
  justNow: 'just now',
  good: 'Everything answers and nothing is wrong.',
  down: '{count, plural, one {# app cannot be used.} other {# apps cannot be used.}}',
  look: '{count, plural, one {# app needs a look.} other {# apps need a look.}}',
  both: '{down, plural, one {# app cannot be used} other {# apps cannot be used}}, {look, plural, one {# needs a look} other {# need a look}}.',
  empty: 'No app is connected yet',
  find: 'Find my apps',
  add: 'Add or set up apps',
  setup:
    'Allseerr can look for more apps on your server, connect them and turn on recommended settings.',
  connect: 'Connect your stack',
  manual: 'Set up by hand',
});

const endpoint = '/api/v1/settings/stack/health';
const order = { down: 0, attention: 1, unknown: 2, ok: 3 };

const StackHealth = () => {
  const intl = useIntl();
  const { data, error, mutate } = useSWR<Health>(endpoint, {
    refreshInterval: 60000,
  });
  const first = useRef(true);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);

  const check = useCallback(async () => {
    setChecking(true);
    setFailed(false);
    try {
      const response = await axios.post<Health>(endpoint);
      await mutate(response.data, false);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }, [mutate]);

  useEffect(() => {
    if (!data) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60000);
    if (first.current) {
      first.current = false;
      if (data.checkedAt && Date.now() - Date.parse(data.checkedAt) > 60000)
        check();
    }
    return () => clearInterval(timer);
  }, [data, check]);

  const apps = [...(data?.apps ?? [])].sort(
    (a, b) => order[a.state] - order[b.state]
  );
  const down = apps.filter((app) => app.state === 'down').length;
  const look = apps.filter(
    (app) => app.state === 'attention' || app.state === 'unknown'
  ).length;
  const summary = () => {
    if (down && look) return intl.formatMessage(messages.both, { down, look });
    if (down) return intl.formatMessage(messages.down, { count: down });
    if (look) return intl.formatMessage(messages.look, { count: look });
    return intl.formatMessage(messages.good);
  };

  const age = data?.checkedAt
    ? Math.max(0, Math.floor((now - Date.parse(data.checkedAt)) / 1000))
    : undefined;
  const connect = (
    <Link href="/settings/stack/connect" passHref legacyBehavior>
      <Button
        as="a"
        buttonType="primary"
        className={`mt-4 w-full sm:mt-0 sm:w-auto sm:px-6 ${rowControl}`}
      >
        {intl.formatMessage(apps.length ? messages.connect : messages.find)}
      </Button>
    </Link>
  );

  return (
    <div className="space-y-6 [overflow-wrap:anywhere]">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="heading">{intl.formatMessage(messages.title)}</h3>
          <p className={bodyText}>{intl.formatMessage(messages.lead)}</p>
          {age !== undefined && (
            <p className={noteText}>
              {intl.formatMessage(messages.checked, {
                time:
                  age < 60 ? (
                    intl.formatMessage(messages.justNow)
                  ) : (
                    <FormattedRelativeTime
                      key={age}
                      value={-age}
                      updateIntervalInSeconds={1}
                      numeric="auto"
                    />
                  ),
              })}
            </p>
          )}
        </div>
        <Button
          data-testid="stack-health-check"
          className={`w-full sm:w-auto ${rowControl}`}
          disabled={checking || (!data && !error)}
          onClick={check}
        >
          {intl.formatMessage(
            checking || (!data && !error) ? messages.checking : messages.check
          )}
        </Button>
      </div>
      {error || failed ? (
        <Card>
          <p className={bodyText}>{intl.formatMessage(messages.error)}</p>
          <Button
            className={`mt-3 w-full sm:w-auto ${rowControl}`}
            disabled={checking}
            onClick={check}
          >
            {intl.formatMessage(messages.retry)}
          </Button>
        </Card>
      ) : !data ? (
        <Card className={`flex items-center gap-3 ${bodyText}`}>
          <SmallLoadingSpinner />
          {intl.formatMessage(messages.loading)}
        </Card>
      ) : !apps.length ? (
        <Card
          className="sm:flex sm:items-center sm:justify-between"
          title={intl.formatMessage(messages.empty)}
        >
          {connect}
        </Card>
      ) : (
        <>
          <div>
            <p className={`mb-3 ${bodyText}`}>{summary()}</p>
            <Card>
              <ul>
                {apps.map((app) => (
                  <HealthRow
                    key={app.id}
                    app={app}
                    now={now}
                    onHealth={(health) => mutate(health, false)}
                  />
                ))}
              </ul>
            </Card>
          </div>
          <Card className="sm:flex sm:items-center sm:gap-6">
            <div className="min-w-0 flex-1">
              <h3 className="heading text-[19px] leading-snug sm:text-[18px]">
                {intl.formatMessage(messages.add)}
              </h3>
              <p className={`mt-1.5 max-w-[640px] ${bodyText}`}>
                {intl.formatMessage(messages.setup)}{' '}
                <Link className={linkStyle} href="/settings/services">
                  {intl.formatMessage(messages.manual)}
                </Link>
              </p>
            </div>
            {connect}
          </Card>
        </>
      )}
    </div>
  );
};
export default StackHealth;
