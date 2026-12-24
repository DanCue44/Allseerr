import Button from '@app/components/Common/Button';
import Frame from '@app/components/Settings/ConnectStack/Frame';
import type { Tone } from '@app/components/Settings/ConnectStack/parts';
import {
  AppTile,
  Card,
  Status,
  bodyText,
  monoText,
  noteText,
  partTitle,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import type { InstallKind } from '@server/lib/stack/catalog';
import type {
  InstallNote,
  PublicInstallRun,
} from '@server/lib/stack/installRun';
import { useIntl } from 'react-intl';
import useNoteWords from './useNoteWords';
import useReasonWords from './useReasonWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Ready',
  {
    title: 'Your stack is ready',
    titlePartly: 'Your stack is nearly ready',
    titleNothing: 'Nothing was installed',
    lead: 'Everything is installed and connected.',
    leadLeft:
      'Everything is installed and connected. {count, plural, one {One thing is} other {# things are}} left that only you can do.',
    leadWork:
      'Everything is installed and connected to Allseerr. What is left to do is below.',
    leadPartly:
      'Not everything worked. What did is installed and connected, the rest is below.',
    leadNothing:
      'Not one app could be installed. Nothing of them was left on your server.',
    services: 'Services',
    first: 'Before your first request',
    firstText:
      '{count, plural, one {Without this,} other {Without these two,}} nothing can be found or downloaded.',
    provider: 'Add your usenet provider to NZBGet',
    providerText:
      'Its address, user name and password go under Settings, News-Servers.',
    indexers: 'Add your indexers to Prowlarr',
    indexersText:
      'The sites that know where to find things. Prowlarr hands them to every app.',
    open: 'Open {app}',
    installed: 'What was installed',
    unraid:
      'Normal apps on your Docker page. Update or remove them there, like any other app.',
    docker:
      'To update them, run these two lines in {folder} on your server. To remove them, run docker compose down there. Your media stays.',
    notInstalled: 'What was not',
    connected: 'Connected',
    running: 'Running',
    noProvider: 'No provider yet',
    noIndexers: 'No indexers yet',
    notSetUp: 'Not set up',
    failed: 'Left out',
    allSet: 'All set?',
    allSetText: 'Allseerr looks again when you come back to your apps.',
    back: 'Back to your apps',
    request: 'Make a request',
  }
);

/** How the install ended: what is left to do, and what is there now */
const Ready = ({
  run,
  onLeave,
}: {
  run: PublicInstallRun;
  onLeave: (href: '/' | '/settings/stack') => void;
}) => {
  const intl = useIntl();
  const reasonOf = useReasonWords();
  const noteOf = useNoteWords();
  const apps = run.apps.filter(
    ({ state, reason }) => state !== 'failed' || reason === 'setup'
  );
  const left = run.apps.filter((app) => !apps.includes(app));
  const notes = run.apps.flatMap((app) => app.notes ?? []);
  // These two say what the owner has to do, not what went wrong
  const isWork = ({ code }: InstallNote) =>
    code === 'no_download_app' || code === 'other_apps';
  const nothingFailed =
    run.apps.every(({ state }) => state !== 'failed') && notes.every(isWork);
  const allWell = nothingFailed && notes.length === 0;

  // The server's own address, or else the one this page was opened at
  const urlOf = ({ url, port }: PublicInstallRun['apps'][number]) =>
    url ?? `http://${window.location.hostname}:${port}`;
  const appOf = (kind: InstallKind) => apps.find((app) => app.kind === kind);
  const toDo = [
    {
      app: appOf('nzbget'),
      title: messages.provider,
      text: messages.providerText,
    },
    {
      app: appOf('prowlarr'),
      title: messages.indexers,
      text: messages.indexersText,
    },
  ].flatMap(({ app, ...entry }) => (app ? [{ app, ...entry }] : []));

  const statusOf = (
    app: PublicInstallRun['apps'][number]
  ): [Tone, keyof typeof messages] => {
    if (app.state === 'failed') {
      return ['bad', 'notSetUp'];
    }
    if (app.kind === 'nzbget') {
      return ['warn', 'noProvider'];
    }
    if (app.kind === 'prowlarr') {
      return ['warn', 'noIndexers'];
    }
    return app.state === 'ready' ? ['ok', 'connected'] : ['ok', 'running'];
  };

  return (
    <Frame
      title={intl.formatMessage(
        apps.length === 0
          ? messages.titleNothing
          : allWell
            ? messages.title
            : messages.titlePartly
      )}
      lead={intl.formatMessage(
        apps.length === 0
          ? messages.leadNothing
          : !nothingFailed
            ? messages.leadPartly
            : !allWell
              ? messages.leadWork
              : toDo.length > 0
                ? messages.leadLeft
                : messages.lead,
        { count: toDo.length }
      )}
      back={{
        href: '/settings/services',
        label: intl.formatMessage(messages.services),
      }}
    >
      <div className="mt-5 space-y-3 sm:space-y-3.5">
        {left.length > 0 && (
          <Card title={intl.formatMessage(messages.notInstalled)}>
            <ul>
              {left.map((app) => (
                <li
                  key={app.kind}
                  className="border-b border-as-line py-5 last:border-b-0 last:pb-0 sm:flex sm:items-center sm:gap-3.5 sm:py-3.5"
                >
                  <div className="flex items-center gap-3.5">
                    <AppTile kind={app.kind} label={app.label} />
                    <div className="sm:hidden">
                      <div className="text-base font-bold text-as-ink">
                        {app.label}
                      </div>
                      <Status tone="bad">
                        {intl.formatMessage(messages.failed)}
                      </Status>
                    </div>
                  </div>
                  <div className={`mt-2.5 min-w-0 flex-1 sm:mt-0 ${noteText}`}>
                    <span className="hidden font-bold text-as-ink sm:block sm:text-[14.5px]">
                      {app.label}
                    </span>
                    {reasonOf(app)}
                  </div>
                  <div className="hidden sm:block">
                    <Status tone="bad">
                      {intl.formatMessage(messages.failed)}
                    </Status>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {toDo.length > 0 && (
          <Card title={intl.formatMessage(messages.first)}>
            <p className={`mt-1.5 ${bodyText}`}>
              {intl.formatMessage(messages.firstText, { count: toDo.length })}
            </p>
            <ul className="mt-1.5">
              {toDo.map(({ app, title, text }) => (
                <li
                  key={app.kind}
                  className="border-b border-as-line py-5 last:border-b-0 last:pb-0 sm:flex sm:items-center sm:gap-3.5 sm:py-3.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3.5">
                    <AppTile kind={app.kind} label={app.label} />
                    <div className="min-w-0">
                      <div className="text-base font-bold text-as-ink">
                        {intl.formatMessage(title)}
                      </div>
                      <p className={`hidden sm:block ${noteText}`}>
                        {intl.formatMessage(text)}
                      </p>
                    </div>
                  </div>
                  <p className={`mt-2.5 sm:hidden ${noteText}`}>
                    {intl.formatMessage(text)}
                  </p>
                  <Button
                    as="a"
                    href={urlOf(app)}
                    target="_blank"
                    rel="noreferrer"
                    className={`mt-3.5 w-full sm:mt-0 sm:w-auto ${rowControl}`}
                  >
                    {intl.formatMessage(messages.open, { app: app.label })}
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {apps.length > 0 && (
          <Card title={intl.formatMessage(messages.installed)}>
            <p className={`mt-1.5 [overflow-wrap:anywhere] ${bodyText}`}>
              {intl.formatMessage(
                run.platform === 'unraid' ? messages.unraid : messages.docker,
                { folder: run.stackFolder }
              )}
            </p>
            {run.platform !== 'unraid' && (
              <pre
                className={`mt-2.5 whitespace-pre-wrap text-as-ink ${monoText}`}
              >
                {'docker compose pull\ndocker compose up -d'}
              </pre>
            )}
            <ul className="mt-1.5">
              {apps.map((app) => {
                const [tone, message] = statusOf(app);
                const status = (
                  <Status tone={tone}>
                    {intl.formatMessage(messages[message])}
                  </Status>
                );
                return (
                  <li
                    key={app.kind}
                    className="border-b border-as-line py-5 last:border-b-0 last:pb-0 sm:py-3.5"
                    data-testid={`installed-${app.kind}`}
                  >
                    <div className="flex items-center gap-3.5">
                      <AppTile kind={app.kind} label={app.label} />
                      <div className="min-w-0 flex-1">
                        <div className="text-base font-bold text-as-ink">
                          {app.label}
                        </div>
                        <div className="sm:hidden">{status}</div>
                        <p className={`hidden sm:block ${monoText}`}>
                          {urlOf(app)}
                        </p>
                      </div>
                      <div className="hidden sm:block">{status}</div>
                    </div>
                    <p className={`mt-2.5 sm:hidden ${monoText}`}>
                      {urlOf(app)}
                    </p>
                    {(app.reason || app.notes) && (
                      <div
                        className={`mt-1.5 [overflow-wrap:anywhere] sm:pl-[58px] ${noteText}`}
                      >
                        {app.reason && <p>{reasonOf(app)}</p>}
                        {app.notes?.map((note) => (
                          <p key={note.code}>{noteOf(note)}</p>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        <Card>
          <div className="lg:flex lg:items-center lg:gap-4">
            <div className="min-w-0 flex-1">
              <h3 className={partTitle}>
                {intl.formatMessage(messages.allSet)}
              </h3>
              <p className={`mt-1.5 ${bodyText}`}>
                {intl.formatMessage(messages.allSetText)}
              </p>
            </div>
            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row-reverse sm:justify-end lg:mt-0">
              {apps.length > 0 && (
                <Button
                  buttonType="primary"
                  className={`w-full sm:w-auto ${rowControl}`}
                  onClick={() => onLeave('/')}
                >
                  {intl.formatMessage(messages.request)}
                </Button>
              )}
              <Button
                className={`w-full sm:w-auto ${rowControl}`}
                onClick={() => onLeave('/settings/stack')}
              >
                {intl.formatMessage(messages.back)}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </Frame>
  );
};

export default Ready;
