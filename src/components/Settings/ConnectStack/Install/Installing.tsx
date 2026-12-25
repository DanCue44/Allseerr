import Button from '@app/components/Common/Button';
import Frame from '@app/components/Settings/ConnectStack/Frame';
import { Mark } from '@app/components/Settings/ConnectStack/Progress';
import {
  Card,
  bodyText,
  noteText,
  partTitle,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import { loginProblem } from '@server/lib/stack/installPlan';
import type { PublicInstallRun } from '@server/lib/stack/installRun';
import type { ReactNode } from 'react';
import { useState } from 'react';
import type { MessageDescriptor } from 'react-intl';
import { useIntl } from 'react-intl';
import { LineToCopy } from './Line';
import LoginFields from './LoginFields';
import useReasonWords from './useReasonWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Installing',
  {
    title: 'Installing your stack',
    services: 'Services',
    working: 'Your server is working on it',
    workingText:
      'You can leave this page, it carries on by itself. Downloading the apps takes the longest.',
    looking: 'Look around first',
    lookingText: 'Nothing is changed until this is done.',
    folders: 'Create the folders',
    foldersText: 'In {folder}',
    waiting: 'Up next.',
    downloading: 'Downloading.',
    installing: 'Starting for the first time.',
    started: 'Running. Allseerr sets it up once all apps are there.',
    settingUp: 'Running. Allseerr is setting it up.',
    ready: 'Running, with your login.',
    connect: 'Connect everything to Allseerr',
    connectText: 'The last step.',
    quiet: 'Nothing heard for a while',
    quietText:
      'A big download can take this long. If you closed the terminal or stopped the installer, paste the line again: it carries on where it was.',
    needsLogin: 'Type the login once more',
    needsLoginText:
      'Allseerr was restarted while your server was working. It never writes the login for the new apps to disk, so it needs it again to set them up.',
    goOn: 'Go on',
  }
);

const QUIET = 5 * 60 * 1000;

const Row = ({
  state,
  title,
  children,
}: {
  state: 'waiting' | 'running' | 'done' | 'failed';
  title: string;
  children?: ReactNode;
}) => (
  <li className="flex gap-3 py-2.5">
    <Mark state={state} />
    <div className="min-w-0 flex-1">
      <div
        className={`text-base leading-[22px] ${
          state === 'waiting'
            ? 'text-as-ink-faint'
            : 'font-semibold text-as-ink'
        }`}
      >
        {title}
      </div>
      {children && (
        <p className={`[overflow-wrap:anywhere] ${noteText}`}>{children}</p>
      )}
    </div>
  </li>
);

/** While the server works, and while Allseerr sets the new apps up */
const Installing = ({
  run,
  onLogin,
}: {
  run: PublicInstallRun;
  /** Answers with what went wrong, or with nothing when it worked */
  onLogin: (login: {
    username: string;
    password: string;
  }) => Promise<string | undefined>;
}) => {
  const intl = useIntl();
  const reasonOf = useReasonWords();
  const [login, setLogin] = useState({ username: 'admin', password: '' });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const looking = run.state === 'looking';

  const STATES: Record<
    Exclude<PublicInstallRun['apps'][number]['state'], 'failed'>,
    ['waiting' | 'running' | 'done', MessageDescriptor]
  > = {
    waiting: ['waiting', messages.waiting],
    downloading: ['running', messages.downloading],
    installing: ['running', messages.installing],
    started: ['done', messages.started],
    setting_up: ['running', messages.settingUp],
    ready: ['done', messages.ready],
  };

  const isQuiet =
    (looking || run.state === 'installing') &&
    !!run.heardAt &&
    Date.now() - new Date(run.heardAt).getTime() > QUIET;

  return (
    <Frame
      title={intl.formatMessage(messages.title)}
      back={{
        href: '/settings/services',
        label: intl.formatMessage(messages.services),
      }}
    >
      <div className="mt-5 max-w-[720px] space-y-3 sm:space-y-3.5">
        {run.state === 'needs_login' && (
          <Card title={intl.formatMessage(messages.needsLogin)}>
            <p className={`mt-1.5 ${bodyText}`}>
              {intl.formatMessage(messages.needsLoginText)}
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setProblem(await onLogin(login));
                setBusy(false);
              }}
            >
              <LoginFields {...login} onChange={setLogin} />
              {problem && (
                <p
                  role="alert"
                  className="mt-3 text-base text-as-bad sm:text-sm"
                >
                  {problem}
                </p>
              )}
              <Button
                type="submit"
                buttonType="primary"
                disabled={busy || !!loginProblem(login)}
                className={`mt-4 w-full sm:w-auto ${rowControl}`}
              >
                {intl.formatMessage(messages.goOn)}
              </Button>
            </form>
          </Card>
        )}
        <Card title={intl.formatMessage(messages.working)}>
          <p className={`mt-1.5 ${bodyText}`}>
            {intl.formatMessage(messages.workingText)}
          </p>
          <ul className="mt-3" aria-live="polite">
            <Row
              state={looking ? 'running' : 'done'}
              title={intl.formatMessage(messages.looking)}
            >
              {looking && intl.formatMessage(messages.lookingText)}
            </Row>
            <Row
              state={looking ? 'waiting' : 'done'}
              title={intl.formatMessage(messages.folders)}
            >
              {intl.formatMessage(messages.foldersText, {
                folder: run.mediaFolder,
              })}
            </Row>
            {run.apps.map((app) => {
              if (app.state === 'failed') {
                return (
                  <Row key={app.kind} state="failed" title={app.label}>
                    {reasonOf(app)}
                  </Row>
                );
              }
              const [state, message] = STATES[app.state];
              return (
                <Row key={app.kind} state={state} title={app.label}>
                  {intl.formatMessage(message)}
                </Row>
              );
            })}
            <Row
              state={
                run.state === 'setting_up' &&
                run.apps.every(({ state }) =>
                  ['ready', 'failed'].includes(state)
                )
                  ? 'running'
                  : 'waiting'
              }
              title={intl.formatMessage(messages.connect)}
            >
              {intl.formatMessage(messages.connectText)}
            </Row>
          </ul>
          {isQuiet && (
            <div className="mt-3 border-t border-as-line pt-5">
              <h3 className={partTitle}>
                {intl.formatMessage(messages.quiet)}
              </h3>
              <p className={`mt-1.5 ${bodyText}`}>
                {intl.formatMessage(messages.quietText)}
              </p>
              {run.line && <LineToCopy line={run.line} primary={false} />}
            </div>
          )}
        </Card>
      </div>
    </Frame>
  );
};

export default Installing;
