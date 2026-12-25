import {
  Card,
  LinkButton,
  TextField,
  bodyText,
  monoText,
  noteText,
  partTitle,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import type { InstallKind } from '@server/lib/stack/catalog';
import type {
  InstallAppChoice,
  InstallPlan,
  InstallProblem,
} from '@server/lib/stack/installPlan';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import useProblemWords from './useProblemWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.PlanList',
  {
    title: 'This is what will be created',
    unraid:
      '{count, plural, one {# app with its own settings folder. It shows} other {# apps, each with its own settings folder. They show}} up on your Docker page like any other app.',
    docker:
      '{count, plural, one {# app} other {# apps, each with its own settings folder}}, from a compose file in {folder}.',
    port: 'Port {port}',
    portMoved: 'Port {usual} is in use already, so it gets {port}.',
    change: 'Change',
    close: 'Close',
    changeApp: 'Change {app}',
    portLabel: 'Port on your server',
    nameLabel: 'Name of the app',
    folderLabel: 'Settings folder',
    folders: 'Folders for your files',
    foldersText: 'In {folder}, only where they are missing:',
    nothingElse: 'Nothing else is touched',
    nothingElseText:
      'If a name, a port or a settings folder is already in use, the installer stops before it changes anything.',
    nothing: 'Nothing yet. Turn on at least one thing.',
  }
);

/** The complete list of what an install creates, where it can be changed */
const PlanList = ({
  plan,
  problems,
  changes,
  onChange,
}: {
  plan: InstallPlan;
  problems: InstallProblem[];
  changes: Partial<Record<InstallKind, InstallAppChoice>>;
  onChange: (kind: InstallKind, change: InstallAppChoice) => void;
}) => {
  const intl = useIntl();
  const problemOf = useProblemWords(problems);
  const [open, setOpen] = useState<InstallKind>();

  if (plan.apps.length === 0) {
    return (
      <Card title={intl.formatMessage(messages.title)}>
        <p className={`mt-1.5 ${bodyText}`}>
          {intl.formatMessage(messages.nothing)}
        </p>
      </Card>
    );
  }

  return (
    <Card title={intl.formatMessage(messages.title)}>
      <p className={`mt-1.5 [overflow-wrap:anywhere] ${bodyText}`}>
        {intl.formatMessage(
          plan.platform === 'unraid' ? messages.unraid : messages.docker,
          { count: plan.apps.length, folder: plan.stackFolder }
        )}
      </p>
      <ul className="mt-1.5">
        {plan.apps.map((app) => {
          const wrong = problems.some((problem) => problem.app === app.kind);
          const isOpen = open === app.kind || wrong;
          const change = (next: InstallAppChoice) =>
            onChange(app.kind, { ...changes[app.kind], ...next });

          return (
            <li
              key={app.kind}
              className="border-b border-as-line py-4 last:border-b-0 sm:py-3.5"
              data-testid={`install-app-${app.kind}`}
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-base font-bold text-as-ink sm:text-[15px]">
                  {app.label}
                </span>
                <span className="flex-none text-base text-as-ink-muted sm:text-[13.5px]">
                  {intl.formatMessage(messages.port, {
                    port: String(app.port),
                  })}
                </span>
              </div>
              <p className={`mt-1 ${monoText}`}>{app.image}</p>
              <p className={monoText}>{app.folder}</p>
              {app.portMoved && (
                <p className={`mt-1.5 ${noteText}`}>
                  {intl.formatMessage(messages.portMoved, {
                    usual: String(app.appPort),
                    port: String(app.port),
                  })}
                </p>
              )}
              {!wrong && (
                <LinkButton
                  aria-expanded={isOpen}
                  aria-label={intl.formatMessage(messages.changeApp, {
                    app: app.label,
                  })}
                  onClick={() => setOpen(isOpen ? undefined : app.kind)}
                  className="-mb-2.5 sm:mb-0 sm:text-[13.5px]"
                >
                  {intl.formatMessage(
                    isOpen ? messages.close : messages.change
                  )}
                </LinkButton>
              )}
              {isOpen && (
                <div className="mt-3 space-y-3.5">
                  <TextField
                    label={intl.formatMessage(messages.portLabel)}
                    inputMode="numeric"
                    defaultValue={changes[app.kind]?.port ?? app.port}
                    onChange={(e) => {
                      const typed = e.target.value.trim();
                      change({
                        // An empty field asks for the usual port again
                        port: typed ? Number(typed) || 0 : undefined,
                      });
                    }}
                    problem={problemOf('port', app.kind)}
                  />
                  <TextField
                    label={intl.formatMessage(messages.nameLabel)}
                    defaultValue={changes[app.kind]?.name ?? app.name}
                    onChange={(e) => change({ name: e.target.value })}
                    problem={problemOf('name', app.kind)}
                  />
                  {plan.platform === 'unraid' && (
                    <TextField
                      label={intl.formatMessage(messages.folderLabel)}
                      defaultValue={changes[app.kind]?.folder ?? app.folder}
                      onChange={(e) => change({ folder: e.target.value })}
                      problem={problemOf('folder', app.kind)}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {plan.folders.length > 0 && (
        <div className="border-t border-as-line pt-5">
          <h3 className={partTitle}>{intl.formatMessage(messages.folders)}</h3>
          <p className={`mt-1.5 [overflow-wrap:anywhere] ${bodyText}`}>
            {intl.formatMessage(messages.foldersText, {
              folder: plan.mediaFolder,
            })}
          </p>
          <ul className={`mt-2 ${monoText}`}>
            {plan.folders.map((folder) => (
              <li key={folder}>{folder}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-5 border-t border-as-line pt-5">
        <h3 className={partTitle}>
          {intl.formatMessage(messages.nothingElse)}
        </h3>
        <p className={`mt-1.5 ${bodyText}`}>
          {intl.formatMessage(messages.nothingElseText)}
        </p>
      </div>
    </Card>
  );
};

export default PlanList;
