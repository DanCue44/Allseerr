import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import Frame from '@app/components/Settings/ConnectStack/Frame';
import {
  AppTile,
  Card,
  TextField,
  bodyText,
  linkStyle,
  noteText,
  partTitle,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import type { InstallKind } from '@server/lib/stack/catalog';
import type {
  InstallAppChoice,
  InstallChoices,
} from '@server/lib/stack/installPlan';
import {
  folderProblem,
  isContainerName,
  isServerPort,
} from '@server/lib/stack/installPlan';
import type { TakenThing } from '@server/lib/stack/installReport';
import type { PublicInstallRun } from '@server/lib/stack/installRun';
import Link from 'next/link';
import { useState } from 'react';
import type { MessageDescriptor } from 'react-intl';
import { useIntl } from 'react-intl';
import useProblemWords from './useProblemWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.InTheWay',
  {
    title: 'The installer stopped',
    titleExpired: 'The line is too old',
    services: 'Services',
    leadTaken:
      'Nothing was changed. {count, plural, one {Something on your server was} other {# things on your server were}} already in use, so Allseerr picked something else.',
    leadPlace:
      'Nothing was changed. The installer does not write into this folder, so pick another one.',
    leadOther: 'Nothing was changed.',
    leadExpired:
      'It works for one hour and was not started in that time. Nothing was changed on your server.',
    inUse: 'Already in use',
    why: 'Why it stopped',
    portOwner: 'Port {value} belongs to another app, {owner}.',
    port: 'Port {value} is in use already.',
    name: 'There is an app called {value} already.',
    template:
      'There is a saved template called {value} already, from an app that was there before.',
    folder: 'There are files in {value} already. They stay as they are.',
    place: '{value} is a link to another place, or it is not there.',
    stack: 'There are apps in {value} already. They stay as they are.',
    looksLike: 'Is that your {app}?',
    connect: 'Connect it instead',
    newPort: 'Port for the new {app}',
    newName: 'Name for the new {app}',
    newFolder: 'Settings folder for the new {app}',
    newStack: 'Folder for the new apps',
    mediaFolder: 'Media folder on your server',
    root: 'The line was not pasted as root. Use the terminal of the Unraid page: the button at the top right.',
    server:
      'This does not look like the server Allseerr runs on, or its array is not started. Open the terminal of the server itself.',
    unraid:
      'This is an Unraid server, so the apps go on its Docker page. The new line does that.',
    compose:
      'Docker Compose is missing on your server. Install it, then get a new line.',
    home: 'Your own folder on the server has a name the installer cannot use. Go back to the list and pick full paths.',
    docker:
      'Docker did not say where it keeps its apps, or how much room is left there.',
    ports: 'The ports in use could not be read on your server.',
    room: 'Docker has {free} GB left for apps, and these need about {needed} GB. Make room on your server, then get a new line.',
    otherFolder:
      'A folder for your files could not be created. Check the media folder, then get a new line.',
    newLine: 'Get a new line to paste',
    writing: 'One moment…',
    backToList: 'Back to the list',
  }
);

const inGb = (mb: number) => Math.round(mb / 102.4) / 10;

/** Whether what has the name or port could be the app itself */
const looksLike = (kind: InstallKind, taken: TakenThing[]): boolean =>
  taken.some(
    ({ app, what, value, owner }) =>
      app === kind &&
      ((what === 'port' && !!owner?.toLowerCase().includes(kind)) ||
        (what === 'name' && value.toLowerCase().includes(kind)))
  );

/**
 * The installer stopped before it changed anything. What was in the way is
 * named, with something else already filled in for it.
 */
const InTheWay = ({
  run,
  busy,
  problem,
  onStart,
  onBack,
}: {
  run: PublicInstallRun;
  busy: boolean;
  problem?: string;
  onStart: (choices: InstallChoices) => void;
  onBack: () => void;
}) => {
  const intl = useIntl();
  const { taken = [], stopped, proposal, room } = run;
  const expired = run.state === 'expired';
  const [choices, setChoices] = useState(proposal?.choices);
  const words = useProblemWords([
    { code: 'port_invalid', field: 'port' },
    { code: 'name_invalid', field: 'name' },
    { code: 'folder_invalid', field: 'folder' },
  ]);
  const platform = choices?.platform ?? 'docker';

  const apps = run.apps.filter(({ kind }) =>
    taken.some(({ app }) => app === kind)
  );
  const places = taken.filter(({ what }) => what === 'place');
  const stack = taken.find(({ what }) => what === 'stack');
  const placesOnly = places.length > 0 && places.length === taken.length;

  const change = (kind: InstallKind, changed: InstallAppChoice) =>
    choices &&
    setChoices({
      ...choices,
      changes: {
        ...choices.changes,
        [kind]: { ...choices.changes?.[kind], ...changed },
      },
    });

  const saying = (thing: TakenThing) =>
    intl.formatMessage(
      thing.what === 'port' && thing.owner
        ? messages.portOwner
        : messages[thing.what],
      { value: thing.value, owner: thing.owner }
    );

  const OTHER: Partial<Record<string, MessageDescriptor>> = {
    root: messages.root,
    server: messages.server,
    unraid: messages.unraid,
    compose: messages.compose,
    home: messages.home,
    docker: messages.docker,
    ports: messages.ports,
    room: messages.room,
    folder: messages.otherFolder,
  };
  const other = OTHER[stopped ?? ''];

  const wrong =
    !choices ||
    // Nothing new can be proposed for a folder that is a link
    (places.some(({ app }) => !app) &&
      (choices.mediaFolder ?? run.mediaFolder) === run.mediaFolder) ||
    places.some(({ app: kind }) => {
      const app = run.apps.find((entry) => entry.kind === kind);
      const folder = kind && choices.changes?.[kind]?.folder;
      return !!app && (!folder || folder === app.folder);
    }) ||
    !!folderProblem(choices.mediaFolder ?? run.mediaFolder, platform) ||
    Object.values(choices.changes ?? {}).some(
      ({ port, name, folder }) =>
        (port !== undefined && !isServerPort(port)) ||
        (name !== undefined && !isContainerName(name)) ||
        (folder !== undefined && !!folderProblem(folder, platform))
    );

  return (
    <Frame
      title={intl.formatMessage(
        expired ? messages.titleExpired : messages.title
      )}
      lead={intl.formatMessage(
        expired
          ? messages.leadExpired
          : placesOnly
            ? messages.leadPlace
            : taken.length > 0
              ? messages.leadTaken
              : messages.leadOther,
        { count: taken.length }
      )}
      back={{
        href: '/settings/services',
        label: intl.formatMessage(messages.services),
      }}
    >
      <div className="mt-5 max-w-[720px]">
        {taken.length > 0 && (
          <Card title={intl.formatMessage(messages.inUse)}>
            <ul>
              {apps.map((app) => {
                const things = taken.filter((thing) => thing.app === app.kind);
                const has = (...what: TakenThing['what'][]) =>
                  things.some((thing) => what.includes(thing.what));
                const chosen = choices?.changes?.[app.kind];
                return (
                  <li
                    key={app.kind}
                    className="border-b border-as-line py-5 last:border-b-0 last:pb-0"
                    data-testid={`in-the-way-${app.kind}`}
                  >
                    <div className="flex items-center gap-3.5">
                      <AppTile kind={app.kind} label={app.label} />
                      <h3 className={partTitle}>{app.label}</h3>
                    </div>
                    <div
                      className={`mt-2.5 space-y-1.5 [overflow-wrap:anywhere] ${bodyText}`}
                    >
                      {things.map((thing) => (
                        <p key={thing.what}>{saying(thing)}</p>
                      ))}
                      {looksLike(app.kind, things) && (
                        <div>
                          {intl.formatMessage(messages.looksLike, {
                            app: app.label,
                          })}{' '}
                          <Link
                            href="/settings/stack?view=apps"
                            className={linkStyle}
                          >
                            {intl.formatMessage(messages.connect)}
                          </Link>
                        </div>
                      )}
                    </div>
                    <div className="mt-3.5 space-y-3.5">
                      {has('port') && (
                        <TextField
                          label={intl.formatMessage(messages.newPort, {
                            app: app.label,
                          })}
                          inputMode="numeric"
                          defaultValue={chosen?.port}
                          onChange={(e) =>
                            change(app.kind, {
                              port: Number(e.target.value.trim()) || 0,
                            })
                          }
                          problem={
                            isServerPort(chosen?.port)
                              ? undefined
                              : words('port')
                          }
                        />
                      )}
                      {has('name', 'template') && (
                        <TextField
                          label={intl.formatMessage(messages.newName, {
                            app: app.label,
                          })}
                          value={chosen?.name ?? ''}
                          onChange={(e) =>
                            change(app.kind, { name: e.target.value })
                          }
                          problem={
                            isContainerName(chosen?.name)
                              ? undefined
                              : words('name')
                          }
                        />
                      )}
                      {run.platform === 'unraid' && has('folder', 'place') && (
                        <TextField
                          label={intl.formatMessage(messages.newFolder, {
                            app: app.label,
                          })}
                          value={chosen?.folder ?? app.folder}
                          onChange={(e) =>
                            change(app.kind, { folder: e.target.value })
                          }
                          problem={
                            folderProblem(
                              chosen?.folder ?? app.folder,
                              platform
                            )
                              ? words('folder')
                              : undefined
                          }
                        />
                      )}
                    </div>
                  </li>
                );
              })}
              {stack && (
                <li className="border-b border-as-line py-5 last:border-b-0 last:pb-0">
                  <p className={`[overflow-wrap:anywhere] ${bodyText}`}>
                    {saying(stack)}
                  </p>
                  <TextField
                    className="mt-3.5"
                    label={intl.formatMessage(messages.newStack)}
                    value={choices?.stackFolder ?? ''}
                    onChange={(e) =>
                      choices &&
                      setChoices({ ...choices, stackFolder: e.target.value })
                    }
                  />
                </li>
              )}
              {places.some(({ app }) => !app) && (
                <li className="border-b border-as-line py-5 last:border-b-0 last:pb-0">
                  {places
                    .filter(({ app }) => !app)
                    .map((place) => (
                      <p
                        key={place.value}
                        className={`[overflow-wrap:anywhere] ${bodyText}`}
                      >
                        {saying(place)}
                      </p>
                    ))}
                  <TextField
                    className="mt-3.5"
                    label={intl.formatMessage(messages.mediaFolder)}
                    value={choices?.mediaFolder ?? run.mediaFolder ?? ''}
                    onChange={(e) =>
                      choices &&
                      setChoices({ ...choices, mediaFolder: e.target.value })
                    }
                  />
                </li>
              )}
            </ul>
          </Card>
        )}
        {taken.length === 0 && other && (
          <Card title={intl.formatMessage(messages.why)}>
            <p className={`mt-1.5 ${bodyText}`}>
              {intl.formatMessage(other, {
                free: inGb(room?.free ?? 0),
                needed: inGb(room?.needed ?? 0),
              })}
            </p>
          </Card>
        )}
        {problem && (
          <div className="mt-4">
            <Alert type="error" title={problem} />
          </div>
        )}
        <p className={`sr-only ${noteText}`} role="status">
          {intl.formatMessage(expired ? messages.titleExpired : messages.title)}
        </p>
        <div className="mt-5 flex flex-col gap-2.5 sm:flex-row-reverse sm:items-center sm:justify-between">
          {!expired && (
            <Button
              buttonType="primary"
              buttonSize="lg"
              disabled={busy || wrong}
              onClick={() => choices && onStart(choices)}
              className="min-h-[52px] w-full px-4 font-extrabold sm:w-auto sm:px-7"
              data-testid="install-new-line"
            >
              {intl.formatMessage(busy ? messages.writing : messages.newLine)}
            </Button>
          )}
          {expired ? (
            <Button
              buttonType="primary"
              buttonSize="lg"
              onClick={onBack}
              className="min-h-[52px] w-full px-4 font-extrabold sm:w-auto sm:px-7"
            >
              {intl.formatMessage(messages.backToList)}
            </Button>
          ) : (
            <button
              type="button"
              onClick={onBack}
              className="flex min-h-[48px] items-center justify-center rounded-full px-5 text-base font-bold text-as-ink-muted transition hover:text-as-ink sm:min-h-[42px] sm:px-0 sm:text-[14.5px]"
            >
              {intl.formatMessage(messages.backToList)}
            </button>
          )}
        </div>
      </div>
    </Frame>
  );
};

export default InTheWay;
