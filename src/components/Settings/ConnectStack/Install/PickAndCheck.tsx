import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import { SmallLoadingSpinner } from '@app/components/Common/LoadingSpinner';
import Frame from '@app/components/Settings/ConnectStack/Frame';
import {
  AppTile,
  Card,
  Switch,
  TextField,
  bodyText,
  noteText,
  partTitle,
} from '@app/components/Settings/ConnectStack/parts';
import useDebouncedState from '@app/hooks/useDebouncedState';
import defineMessages from '@app/utils/defineMessages';
import type {
  InstallKind,
  InstallPlatform,
  InstallableApp,
} from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';
import type {
  InstallPlan,
  InstallProblem,
} from '@server/lib/stack/installPlan';
import { loginProblem } from '@server/lib/stack/installPlan';
import axios from 'axios';
import Link from 'next/link';
import { useEffect } from 'react';
import { useIntl } from 'react-intl';
import useSWR from 'swr';
import LoginFields from './LoginFields';
import PlanList from './PlanList';
import type { InstallForm } from './useInstall';
import { INSTALL_API } from './useInstall';
import useProblemWords from './useProblemWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.PickAndCheck',
  {
    title: 'Install my stack',
    titleApps: 'Install apps',
    lead: 'Allseerr found no apps on this server, so it can install them for you. Pick what you want to request, check the list, then press the button once.',
    leadApps:
      'Check the list, then press the button once. Your other apps stay as they are.',
    services: 'Services',
    back: 'Connect your stack',
    what: 'What do you want to request?',
    whatText: 'Turn off what you do not need.',
    whatApps: 'What gets installed',
    whatAppsText: 'These were not found on this server.',
    movies: 'Movies',
    series: 'Series',
    music: 'Music',
    books: 'Books and audiobooks',
    withApp: 'with {app}',
    comeAlong: 'These two come along',
    prowlarr: 'Keeps your indexers in one place and hands them to every app.',
    nzbget: 'Does the downloading, from usenet.',
    files: 'Where your files go',
    mediaFolder: 'Media folder on your server',
    mediaNote:
      'Downloads and finished files live under this one folder. What is already in it stays as it is.',
    mediaNoteApps:
      'The folder on your server that your other apps know as /data. Check it, because Allseerr cannot see it from here.',
    stackFolder: 'Folder for the apps',
    stackNote:
      'The compose file and the settings of every app. The ~ stands for your own folder on the server.',
    login: 'One login for the new apps',
    haveThem: 'I already have these apps',
    install: 'Install my stack',
    installApps: 'Install {count, plural, one {# app} other {# apps}}',
    nothingYet:
      'Nothing is created yet. You get one line to paste into your server first.',
    writing: 'One moment…',
    listFailed: 'The list could not be put together. Try again in a moment.',
  }
);

/**
 * What to install, where it goes, and the complete list of what that creates.
 * On an empty server everything is on; next to apps that are there it offers
 * the ones that were not found.
 */
const PickAndCheck = ({
  platform,
  form,
  offered,
  empty,
  busy,
  problem,
  onChange,
  onStart,
}: {
  platform: InstallPlatform;
  form: InstallForm;
  /** The apps to choose from: the ones that are not there */
  offered: InstallKind[];
  /** No app was found at all */
  empty: boolean;
  busy: boolean;
  problem?: string;
  onChange: (form: InstallForm) => void;
  onStart: () => void;
}) => {
  const intl = useIntl();
  const { apps, mediaFolder, stackFolder, changes } = form;
  const [key, settledKey, setKey] = useDebouncedState('', 350);
  const wanted = JSON.stringify({
    platform,
    apps,
    mediaFolder,
    stackFolder,
    changes,
  });
  useEffect(() => setKey(wanted), [wanted, setKey]);

  const { data, error, isValidating } = useSWR<{
    plan: InstallPlan;
    problems: InstallProblem[];
  }>(
    settledKey ? [`${INSTALL_API}/plan`, settledKey] : null,
    async ([url, body]: [string, string]) =>
      (await axios.post(url, JSON.parse(body))).data,
    { keepPreviousData: true, revalidateOnFocus: false }
  );
  const problems = data?.problems ?? [];
  const problemOf = useProblemWords(problems);
  // The list on screen is the one for what is picked right now
  const settled = !!data && key === wanted && settledKey === wanted;

  const pick = (kind: InstallKind, on: boolean) => {
    const next = on ? [...apps, kind] : apps.filter((entry) => entry !== kind);
    if (!empty) {
      return onChange({ ...form, apps: next });
    }
    // Prowlarr and NZBGet only make sense with an app to work for
    const requests = INSTALLABLE_APPS.filter(
      (app) => app.requests && next.includes(app.kind)
    ).map((app) => app.kind);
    onChange({
      ...form,
      apps: requests.length > 0 ? [...requests, 'prowlarr', 'nzbget'] : [],
    });
  };

  const choices = INSTALLABLE_APPS.filter(
    (app) => offered.includes(app.kind) && (!empty || app.requests)
  ).sort((a, b) => Number(!a.requests) - Number(!b.requests));
  const comeAlong = (['prowlarr', 'nzbget'] as const).map((kind) => ({
    kind,
    label: INSTALLABLE_APPS.find((app) => app.kind === kind)?.label ?? kind,
  }));
  const about = (app: InstallableApp) =>
    app.requests
      ? intl.formatMessage(messages[app.requests])
      : intl.formatMessage(messages[app.kind as 'prowlarr' | 'nzbget']);

  return (
    <Frame
      title={intl.formatMessage(empty ? messages.title : messages.titleApps)}
      lead={intl.formatMessage(empty ? messages.lead : messages.leadApps)}
      back={
        empty
          ? {
              href: '/settings/services',
              label: intl.formatMessage(messages.services),
            }
          : {
              href: '/settings/stack',
              label: intl.formatMessage(messages.back),
            }
      }
    >
      <div className="mt-5 grid items-start gap-3 sm:gap-3.5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="space-y-3 sm:space-y-3.5">
          <Card
            title={intl.formatMessage(
              empty ? messages.what : messages.whatApps
            )}
          >
            <p className={`mt-1.5 ${bodyText}`}>
              {intl.formatMessage(
                empty ? messages.whatText : messages.whatAppsText
              )}
            </p>
            <ul className="mt-1.5">
              {choices.map((app) => (
                <li
                  key={app.kind}
                  className="flex items-center gap-3.5 border-b border-as-line py-3.5 last:border-b-0"
                >
                  <AppTile kind={app.kind} label={app.label} />
                  <div className="min-w-0 flex-1 text-base text-as-ink-muted sm:text-[14.5px]">
                    {app.requests ? (
                      <>
                        <span className="font-bold text-as-ink">
                          {about(app)}
                        </span>{' '}
                        {intl.formatMessage(messages.withApp, {
                          app: app.label,
                        })}
                      </>
                    ) : (
                      <>
                        <span className="block font-bold text-as-ink">
                          {app.label}
                        </span>
                        {about(app)}
                      </>
                    )}
                  </div>
                  <Switch
                    on={apps.includes(app.kind)}
                    label={app.requests ? about(app) : app.label}
                    onChange={(on) => pick(app.kind, on)}
                  />
                </li>
              ))}
            </ul>
            {empty && (
              <div className="border-t border-as-line pt-5">
                <h3 className={partTitle}>
                  {intl.formatMessage(messages.comeAlong)}
                </h3>
                <ul>
                  {comeAlong.map(({ kind, label }) => (
                    <li
                      key={kind}
                      className="border-b border-as-line py-4 last:border-b-0 last:pb-0 sm:flex sm:items-center sm:gap-3.5 sm:py-3.5"
                    >
                      <div className="flex items-center gap-3.5">
                        <AppTile kind={kind} label={label} />
                        <span className="text-base font-bold text-as-ink sm:hidden">
                          {label}
                        </span>
                      </div>
                      <div className={`mt-2.5 sm:mt-0 ${noteText}`}>
                        <span className="hidden font-bold text-as-ink sm:block sm:text-[14.5px]">
                          {label}
                        </span>
                        {intl.formatMessage(messages[kind])}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>

          <Card title={intl.formatMessage(messages.files)}>
            <TextField
              className="mt-3.5"
              label={intl.formatMessage(messages.mediaFolder)}
              value={mediaFolder ?? data?.plan.mediaFolder ?? ''}
              onChange={(e) =>
                onChange({ ...form, mediaFolder: e.target.value })
              }
              problem={problemOf('mediaFolder')}
              note={intl.formatMessage(
                empty ? messages.mediaNote : messages.mediaNoteApps
              )}
              data-testid="install-media-folder"
            />
            {platform === 'docker' && (
              <TextField
                className="mt-4"
                label={intl.formatMessage(messages.stackFolder)}
                value={stackFolder ?? data?.plan.stackFolder ?? ''}
                onChange={(e) =>
                  onChange({ ...form, stackFolder: e.target.value })
                }
                problem={problemOf('stackFolder')}
                note={intl.formatMessage(messages.stackNote)}
              />
            )}
            <div className="mt-6 border-t border-as-line pt-5">
              <h3 className="heading text-[19px] leading-snug sm:text-[18px]">
                {intl.formatMessage(messages.login)}
              </h3>
              <LoginFields
                username={form.username}
                password={form.password}
                onChange={(login) => onChange({ ...form, ...login })}
              />
            </div>
          </Card>
        </div>

        {data ? (
          <div aria-busy={!settled || isValidating}>
            <PlanList
              plan={data.plan}
              problems={problems}
              changes={changes}
              onChange={(kind, change) =>
                onChange({ ...form, changes: { ...changes, [kind]: change } })
              }
            />
          </div>
        ) : (
          <Card>
            {error ? (
              <p className="text-base text-as-bad sm:text-sm">
                {intl.formatMessage(messages.listFailed)}
              </p>
            ) : (
              <div className="flex justify-center py-12">
                <SmallLoadingSpinner />
              </div>
            )}
          </Card>
        )}
      </div>

      {problem && (
        <div className="mt-4">
          <Alert type="error" title={problem} />
        </div>
      )}
      <p className={`mt-5 ${noteText}`}>
        {intl.formatMessage(messages.nothingYet)}
      </p>
      <div className="mt-4 flex flex-col gap-2.5 sm:flex-row-reverse sm:items-center sm:justify-between">
        <Button
          buttonType="primary"
          buttonSize="lg"
          disabled={
            busy ||
            !settled ||
            problems.length > 0 ||
            !!loginProblem({
              username: form.username.trim(),
              password: form.password,
            })
          }
          onClick={onStart}
          className="min-h-[52px] w-full px-4 font-extrabold sm:w-auto sm:px-7"
          data-testid="install-start"
        >
          {busy
            ? intl.formatMessage(messages.writing)
            : empty
              ? intl.formatMessage(messages.install)
              : intl.formatMessage(messages.installApps, {
                  count: apps.length,
                })}
        </Button>
        {empty && (
          <Link
            href="/settings/stack?view=apps"
            className="flex min-h-[48px] items-center justify-center rounded-full px-5 text-base font-bold text-as-ink-muted transition hover:text-as-ink sm:min-h-[42px] sm:px-0 sm:text-[14.5px]"
          >
            {intl.formatMessage(messages.haveThem)}
          </Link>
        )}
      </div>
    </Frame>
  );
};

export default PickAndCheck;
