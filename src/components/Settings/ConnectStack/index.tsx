import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import { SmallLoadingSpinner } from '@app/components/Common/LoadingSpinner';
import defineMessages from '@app/utils/defineMessages';
import type {
  StackApplyItem,
  StackApplyRun,
  StackApplyStep,
} from '@server/lib/stack/apply';
import { stackApp } from '@server/lib/stack/apps';
import type { InstallKind } from '@server/lib/stack/catalog';
import { isInstallKind } from '@server/lib/stack/catalog';
import type { PublicStackChange } from '@server/lib/stack/changes';
import type { DiscoveredApp } from '@server/lib/stack/discovery';
import type { UndoOutcome } from '@server/lib/stack/undo';
import axios from 'axios';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR, { mutate as mutateGlobal } from 'swr';
import AppRow from './AppRow';
import Changes from './Changes';
import Extras from './Extras';
import Frame from './Frame';
import Install from './Install';
import MissingRows from './Install/MissingRows';
import useInstall, { isInstalling } from './Install/useInstall';
import type { TypedLogin } from './LoginForm';
import MissingApps from './MissingApps';
import Problems from './Problems';
import Progress from './Progress';
import Summary from './Summary';
import { Card, LinkButton, bodyText, noteText, rowControl } from './parts';
import type { AppChoice, ExtraKind } from './plan';
import {
  againOf,
  extrasOf,
  inOrder,
  isTicked,
  itemsOf,
  missingOf,
  statusOf,
  undoneExtras,
} from './plan';
import useStack, { STACK_API, isExpired } from './useStack';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  connectStack: 'Connect your stack',
  services: 'Services',
  lead: 'Allseerr looked on this server and picked a setup. Change anything you like, then press the button once.',
  leadLooking:
    'Allseerr is looking for your apps on this server. It only reads, nothing is changed.',
  leadChanges: 'What Allseerr set up in your apps, and how to undo it.',
  yourApps: 'Your apps',
  searchAgain: 'Search again',
  searching: 'Searching…',
  lookingFor: 'Looking for your apps…',
  searchFailed: 'The search did not work',
  searchFailedText: 'Allseerr could not look for apps. Try again in a moment.',
  tryAgain: 'Try again',
  noneFound: 'No app answered on this server',
  noneFoundText:
    'Allseerr tried the usual names and ports and found nothing. If your apps are on another machine, or have a port of their own, add an address.',
  keysHanded:
    '{apps} handed Allseerr {count, plural, one {its API key by itself, because it does} other {their API keys by themselves, because they do}} not ask your own network for a login. Keys stay on this server.',
  joinsLater:
    '{apps} {count, plural, one {joins as soon as its key is} other {join as soon as their keys are}} checked.',
  nothingChangesYet: 'Nothing changes in any app before you press the button.',
  connectAndExtras:
    'Connect {apps, plural, one {# app} other {# apps}} and turn on {extras, plural, one {# extra} other {# extras}}',
  connectOnly: 'Connect {apps, plural, one {# app} other {# apps}}',
  extrasOnly: 'Turn on {extras, plural, one {# extra} other {# extras}}',
  pickSomething: 'Tick something to turn on',
  readingApps: 'Reading your apps…',
  allSet: 'Everything here is connected and set up.',
  byHand: 'Set up by hand',
  stillOpen: 'Still open',
  stillKeys:
    '{apps} still {count, plural, one {needs its API key} other {need their API keys}}.',
  stillMissing: '{apps} {count, plural, one {was} other {were}} not found.',
  stillNothing: 'Nothing. Your stack is connected.',
  comeBack:
    'Come back to Settings, Services any time to run these checks again.',
  backToServices: 'Back to Services',
  backToSetup: 'Back to your apps',
  makeRequest: 'Make a request',
  seeInstall: 'See what gets installed',
  nothingInstalledYet:
    'Nothing is installed or changed before you have seen the list.',
  installWaiting: 'An install is waiting',
  installWaitingText:
    'Its line has not been pasted into your server yet. It works for one hour.',
  installStopped: 'The installer stopped',
  installStoppedText:
    'Something was in the way, and nothing was changed. Have a look at it.',
  installGoOn: 'Go on',
});

type Run = StackApplyRun | { running: false; steps: StackApplyStep[] };

const CHANGES_VIEW = '/settings/stack?view=changes';
const INSTALL_VIEW = '/settings/stack?view=install';

/** As long as the server remembers a search, so it can still be tried again */
const RECENT = 15 * 60 * 1000;

/**
 * "Connect your stack": finds the apps of a media stack, says what it would
 * do with each, and does all of it with one button. Then shows what was
 * changed, each with an Undo.
 */
const ConnectStack = () => {
  const intl = useIntl();
  const { list } = useWords();
  const router = useRouter();
  const stack = useStack();
  const { result, looking, details, checks, checking } = stack;
  const apps = inOrder(result?.apps ?? []);

  // Kept by address, because an app has another id after every search
  const [picked, setPicked] = useState<Record<string, AppChoice>>({});
  const choices = Object.fromEntries(
    apps.map((app) => [app.id, picked[app.url] ?? {}])
  );
  const [ticked, setTicked] = useState<Partial<Record<ExtraKind, boolean>>>({});
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string>();
  // A run ended while this page was open
  const [sawRun, setSawRun] = useState(false);

  const { data: run, mutate: mutateRun } = useSWR<Run>(`${STACK_API}/apply`, {
    refreshInterval: (latest) => (latest?.running ? 1000 : 0),
  });
  const { data: changed, mutate: mutateChanges } = useSWR<{
    changes: PublicStackChange[];
  }>(`${STACK_API}/changes`);
  const changes = changed?.changes ?? [];

  const install = useInstall();
  const installState = install.run?.state;
  const installing = isInstalling(installState);
  const [wanted, setWanted] = useState<InstallKind[]>([]);
  const missing = missingOf(apps);
  const offered = install.platform ? missing.filter(isInstallKind) : [];
  // A server without one app, unless the admin says that there are some
  const isEmpty = !!result && apps.length === 0 && offered.length > 0;
  // Whether it can be installed on is not known yet
  const isDeciding =
    !!result && apps.length === 0 && install.platform === undefined;

  const view =
    // The last part of an install is a run of the same kind
    installing ||
    // How it ended is there until it is put away, also in another tab
    (installState === 'done' && router.query.view === undefined) ||
    (!!install.run &&
      installState !== 'none' &&
      router.query.view === 'install') ||
    (!!install.platform &&
      !!result &&
      !run?.running &&
      (router.query.view === 'install'
        ? isEmpty || wanted.length > 0
        : router.query.view === undefined && isEmpty && !looking))
      ? 'install'
      : run?.running
        ? 'working'
        : router.query.view === 'changes'
          ? 'changes'
          : 'setup';

  // Runs once when the server says that a run has ended
  const wasRunning = useRef(false);
  const finished = useRef<() => void>(undefined);
  finished.current = () => {
    setSawRun(true);
    // They were for this run. What is undone later is not ticked again.
    setTicked({});
    void stack.look();
    void mutateChanges();
    // What requests can be made depends on what is connected
    void mutateGlobal('/api/v1/settings/public');
    // An install has a page of its own to end on
    if (router.query.view !== 'changes' && installState !== 'done') {
      void router.push(CHANGES_VIEW, undefined, { shallow: true });
    }
    window.scrollTo({ top: 0 });
  };
  useEffect(() => {
    if (wasRunning.current && run && !run.running) {
      finished.current?.();
    }
    wasRunning.current = !!run?.running;
  }, [run]);

  const statuses = apps.map((app) =>
    statusOf(app, details[app.id], choices[app.id])
  );
  const extras = extrasOf(apps, checks ?? [], details, choices, changes);
  const ticks = { ...undoneExtras(changes), ...ticked };
  const extrasToDo = extras.filter((extra) => isTicked(extra, ticks));
  const items = itemsOf(apps, details, choices, extrasToDo);
  const connects = statuses.filter((status) => status === 'will_connect');
  const reading =
    looking ||
    checking ||
    // What was just typed may still join, so the button waits for it
    stack.opening ||
    statuses.some((status) => status === 'reading');

  const start = async (toDo: StackApplyItem[]) => {
    if (!result) {
      return;
    }
    setStarting(true);
    setProblem(undefined);
    try {
      const { data } = await axios.post<StackApplyRun>(`${STACK_API}/apply`, {
        discoveryId: result.id,
        items: toDo,
      });
      await mutateRun(data, { revalidate: false });
      window.scrollTo({ top: 0 });
    } catch (e) {
      setProblem(stack.messageOf(e));
      if (isExpired(e)) {
        void stack.look();
      }
    } finally {
      setStarting(false);
    }
  };

  const undo = async (
    change: PublicStackChange,
    login: TypedLogin = {}
  ): Promise<UndoOutcome | string> => {
    try {
      const { data } = await axios.post<UndoOutcome>(
        `${STACK_API}/changes/${change.id}/undo`,
        login
      );
      await mutateChanges(
        (current) =>
          current && {
            changes: current.changes.map((entry) =>
              entry.id === data.change.id ? data.change : entry
            ),
          },
        { revalidate: false }
      );
      if (data.state === 'undone') {
        void stack.look();
        void mutateGlobal('/api/v1/settings/public');
      }
      return data;
    } catch (e) {
      return stack.messageOf(e);
    }
  };

  /** To the list of what gets installed, in place of an install before it */
  const seeInstall = async () => {
    setProblem(undefined);
    try {
      if (installState !== 'none') {
        await install.drop();
      }
      await router.push(INSTALL_VIEW, undefined, { shallow: true });
      window.scrollTo({ top: 0 });
    } catch (e) {
      setProblem(stack.messageOf(e));
    }
  };

  const backToSetup = () =>
    void router.push('/settings/stack', undefined, { shallow: true });

  // NZBGet's row says what its password is for
  const waitingFor = (app: DiscoveredApp) => {
    if (app.kind !== 'nzbget') {
      return undefined;
    }
    const mine = (checks ?? []).filter(
      (check) => check.reason === 'login_needed' && check.app?.appId === app.id
    );
    return {
      extras: mine.length,
      username: mine[0]?.app?.username,
      knownBy: mine[0]?.app?.knownBy,
    };
  };

  // Two of a kind to connect: Allseerr cannot know which one is for 4K
  const oneOfMore = (app: DiscoveredApp) => {
    const is4k = (entry: DiscoveredApp) =>
      choices[entry.id]?.is4k ?? details[entry.id]?.arr?.suggested.is4k;
    return (
      (app.kind === 'sonarr' || app.kind === 'radarr') &&
      !is4k(app) &&
      apps.some(
        (other) =>
          other.kind === app.kind && other.id !== app.id && !is4k(other)
      )
    );
  };

  const names = (which: DiscoveredApp[]) => ({
    apps: list(which.map((app) => app.name)),
    count: which.length,
  });
  const handed = names(
    apps.filter((app) => app.state === 'ready' && app.keySource === 'app')
  );
  const needKeys = apps.filter((app) => app.state === 'needs_key');
  // What an older run could not do is old news
  const isRecent =
    sawRun ||
    (!!run &&
      'finishedAt' in run &&
      !!run.finishedAt &&
      Date.now() - new Date(run.finishedAt).getTime() < RECENT);
  const problems = (isRecent ? (run?.steps ?? []) : []).filter(
    (step) => step.state === 'failed'
  );
  const again = againOf(problems, apps, choices);

  const lead =
    view === 'working'
      ? undefined
      : view === 'changes'
        ? messages.leadChanges
        : !result
          ? looking
            ? messages.leadLooking
            : undefined
          : apps.length > 0
            ? messages.lead
            : undefined;

  const mainLabel = () => {
    if (looking || stack.opening || (reading && items.length === 0)) {
      return intl.formatMessage(messages.readingApps);
    }
    const values = { apps: connects.length, extras: extrasToDo.length };
    return intl.formatMessage(
      connects.length > 0
        ? extrasToDo.length > 0
          ? messages.connectAndExtras
          : messages.connectOnly
        : extrasToDo.length > 0
          ? messages.extrasOnly
          : messages.pickSomething,
      values
    );
  };
  const allSet =
    !reading &&
    connects.length === 0 &&
    extras.length === 0 &&
    needKeys.length === 0 &&
    !stack.checksFailed;

  if (view === 'install') {
    return (
      <Install
        install={install}
        platform={install.platform ?? install.run?.platform ?? 'docker'}
        offered={offered}
        wanted={wanted}
        empty={apps.length === 0 && wanted.length === 0}
        onLeave={() => {
          setWanted([]);
          void stack.look();
        }}
        existing={
          result && apps.length > 0
            ? { discoveryId: result.id, items }
            : undefined
        }
      />
    );
  }

  return (
    <Frame
      title={intl.formatMessage(messages.connectStack)}
      lead={lead && intl.formatMessage(lead)}
      back={{
        href: '/settings/services',
        label: intl.formatMessage(messages.services),
      }}
    >
      {view === 'working' && run?.running && (
        <div className="mt-5">
          <Progress run={run as StackApplyRun} />
        </div>
      )}

      {view === 'changes' && (
        <div className="mt-5 space-y-3 sm:space-y-3.5">
          {!stack.failed && !stack.checksFailed && (
            <Summary
              apps={result && !looking ? apps : undefined}
              checks={checks}
              changes={changes}
            />
          )}
          {problems.length > 0 && (
            <Problems
              steps={problems}
              canRetry={!!again}
              busy={starting || looking}
              onRetry={(addresses) =>
                void start(
                  (again ?? []).map((item, index) => ({
                    ...item,
                    ...addresses[index],
                  }))
                )
              }
              onBack={backToSetup}
            />
          )}
          {problem && <Alert type="error" title={problem} />}
          <Changes changes={changes} steps={run?.steps ?? []} onUndo={undo} />
          <Card>
            <div className="lg:flex lg:items-center lg:gap-4">
              <div className="min-w-0 flex-1">
                <h3 className="heading text-[17px] leading-snug sm:text-[15.5px]">
                  {intl.formatMessage(messages.stillOpen)}
                </h3>
                <p className={`mt-1.5 ${bodyText}`}>
                  {result && !looking && (
                    <>
                      {needKeys.length > 0 &&
                        `${intl.formatMessage(
                          messages.stillKeys,
                          names(needKeys)
                        )} `}
                      {missing.length > 0 &&
                        `${intl.formatMessage(messages.stillMissing, {
                          apps: list(
                            missing.map((kind) => stackApp(kind)?.label ?? kind)
                          ),
                          count: missing.length,
                        })} `}
                      {needKeys.length === 0 &&
                        missing.length === 0 &&
                        `${intl.formatMessage(messages.stillNothing)} `}
                    </>
                  )}
                  {intl.formatMessage(messages.comeBack)}
                </p>
              </div>
              <div className="mt-4 flex flex-col gap-2.5 sm:flex-row-reverse sm:justify-end lg:mt-0">
                <Button
                  buttonType="primary"
                  className={`w-full sm:w-auto ${rowControl}`}
                  onClick={() => void router.push('/')}
                >
                  {intl.formatMessage(messages.makeRequest)}
                </Button>
                <Button
                  className={`w-full sm:w-auto ${rowControl}`}
                  onClick={backToSetup}
                >
                  {intl.formatMessage(messages.backToSetup)}
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {view === 'setup' && (
        <>
          {(installState === 'waiting' || installState === 'stopped') && (
            <Card className="mt-5 lg:flex lg:items-center lg:gap-4">
              <div className="min-w-0 flex-1">
                <h3 className="heading text-[17px] leading-snug sm:text-[15.5px]">
                  {intl.formatMessage(
                    installState === 'waiting'
                      ? messages.installWaiting
                      : messages.installStopped
                  )}
                </h3>
                <p className={`mt-1.5 ${bodyText}`}>
                  {intl.formatMessage(
                    installState === 'waiting'
                      ? messages.installWaitingText
                      : messages.installStoppedText
                  )}
                </p>
              </div>
              <Button
                className={`mt-4 w-full sm:w-auto lg:mt-0 ${rowControl}`}
                onClick={() => void router.push(INSTALL_VIEW)}
              >
                {intl.formatMessage(messages.installGoOn)}
              </Button>
            </Card>
          )}
          {stack.failed ? (
            <div className="mt-5">
              <Card title={intl.formatMessage(messages.searchFailed)}>
                <p className={`mt-1.5 ${bodyText}`}>
                  {intl.formatMessage(messages.searchFailedText)}
                </p>
                <Button
                  className={`mt-4 w-full sm:w-auto ${rowControl}`}
                  onClick={() => void stack.look()}
                >
                  {intl.formatMessage(messages.tryAgain)}
                </Button>
              </Card>
            </div>
          ) : !result || isDeciding ? (
            <div className="mt-5">
              <Card>
                <div className="flex flex-col items-center gap-4 py-12">
                  <SmallLoadingSpinner />
                  <p role="status" className={bodyText}>
                    {intl.formatMessage(messages.lookingFor)}
                  </p>
                </div>
              </Card>
            </div>
          ) : (
            <>
              <div
                className={`mt-5 grid items-start gap-3 transition-opacity sm:gap-3.5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] ${
                  looking ? 'pointer-events-none opacity-60' : ''
                }`}
                aria-busy={looking}
              >
                <div className="space-y-3 sm:space-y-3.5">
                  <Card>
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <h3 className="heading text-[19px] leading-snug sm:text-[18px]">
                        {intl.formatMessage(
                          apps.length > 0
                            ? messages.yourApps
                            : messages.noneFound
                        )}
                      </h3>
                      <LinkButton
                        disabled={looking}
                        onClick={() => void stack.look()}
                        className="sm:rounded-full sm:border sm:border-as-line-strong sm:bg-as-raised sm:px-3.5 sm:py-1.5 sm:text-[13.5px] sm:leading-5 sm:text-as-ink sm:hover:bg-as-line sm:hover:text-as-ink"
                      >
                        {intl.formatMessage(
                          looking ? messages.searching : messages.searchAgain
                        )}
                      </LinkButton>
                    </div>
                    {apps.length > 0 ? (
                      <ul className="mt-2.5">
                        {apps.map((app, index) => (
                          <AppRow
                            key={`${result.id} ${app.id}`}
                            app={app}
                            status={statuses[index]}
                            details={details[app.id]}
                            choice={choices[app.id]}
                            oneOfMore={oneOfMore(app)}
                            waiting={waitingFor(app)}
                            onChoice={(choice) =>
                              setPicked({ ...picked, [app.url]: choice })
                            }
                            onLogin={(login) => stack.open(app.id, login)}
                            onRetry={() => stack.retryApp(app.id)}
                          />
                        ))}
                      </ul>
                    ) : (
                      <p className={`mt-1.5 ${bodyText}`}>
                        {intl.formatMessage(messages.noneFoundText)}
                      </p>
                    )}
                    {handed.count > 0 && (
                      <p
                        className={`mt-4 border-t border-as-line pt-4 ${noteText}`}
                      >
                        {intl.formatMessage(messages.keysHanded, handed)}
                      </p>
                    )}
                  </Card>
                  {offered.length > 0 && (
                    <MissingRows
                      kinds={offered}
                      wanted={wanted}
                      onChange={setWanted}
                    />
                  )}
                </div>

                <div className="space-y-3 sm:space-y-3.5">
                  {apps.length > 0 && (
                    <Extras
                      extras={extras}
                      ticks={ticks}
                      reading={checking || !checks}
                      failed={stack.checksFailed}
                      hasChanges={changes.length > 0}
                      onTick={(kind, on) =>
                        setTicked({ ...ticked, [kind]: on })
                      }
                      onRetry={() => void stack.retryChecks()}
                    />
                  )}
                  <MissingApps
                    missing={missing.filter(
                      (kind) =>
                        !(offered as string[]).includes(kind) &&
                        // One download app is enough, and one is on offer
                        !(kind === 'sabnzbd' && offered.includes('nzbget'))
                    )}
                    searched={result.searched}
                    disabled={looking}
                    onAddress={stack.addAddress}
                  />
                </div>
              </div>

              {problem && (
                <div className="mt-4">
                  <Alert type="error" title={problem} />
                </div>
              )}
              {apps.length === 0 ? undefined : wanted.length > 0 ? (
                <p className={`mt-5 ${noteText}`}>
                  {intl.formatMessage(messages.nothingInstalledYet)}
                </p>
              ) : allSet ? (
                <p className={`mt-5 ${bodyText}`}>
                  {intl.formatMessage(messages.allSet)}
                </p>
              ) : (
                <p className={`mt-5 ${noteText}`}>
                  {needKeys.length > 0 &&
                    `${intl.formatMessage(
                      messages.joinsLater,
                      names(needKeys)
                    )} `}
                  {intl.formatMessage(messages.nothingChangesYet)}
                </p>
              )}
              <div className="mt-4 flex flex-col gap-2.5 sm:mt-[22px] sm:flex-row-reverse sm:items-center sm:justify-between">
                {wanted.length > 0 ? (
                  <Button
                    buttonType="primary"
                    buttonSize="lg"
                    disabled={reading}
                    onClick={() => void seeInstall()}
                    className="min-h-[52px] w-full px-4 font-extrabold sm:w-auto sm:px-7"
                    data-testid="stack-see-install"
                  >
                    {intl.formatMessage(messages.seeInstall)}
                  </Button>
                ) : (
                  apps.length > 0 &&
                  !allSet && (
                    <Button
                      buttonType="primary"
                      buttonSize="lg"
                      disabled={reading || starting || items.length === 0}
                      onClick={() => void start(items)}
                      className="min-h-[52px] w-full px-4 font-extrabold sm:w-auto sm:px-7 [&>span]:whitespace-normal"
                      data-testid="stack-apply"
                    >
                      {mainLabel()}
                    </Button>
                  )
                )}
                <Link
                  href="/settings/services"
                  className="flex min-h-[48px] items-center justify-center rounded-full px-5 text-base font-bold text-as-ink-muted transition hover:text-as-ink sm:min-h-[42px] sm:px-0 sm:text-[14.5px]"
                >
                  {intl.formatMessage(
                    apps.length > 0 && allSet && wanted.length === 0
                      ? messages.backToServices
                      : messages.byHand
                  )}
                </Link>
              </div>
            </>
          )}
        </>
      )}
    </Frame>
  );
};

export default ConnectStack;
