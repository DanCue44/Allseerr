import Button from '@app/components/Common/Button';
import Frame from '@app/components/Settings/ConnectStack/Frame';
import { Mark } from '@app/components/Settings/ConnectStack/Progress';
import {
  Card,
  LinkButton,
  bodyText,
  noteText,
  partTitle,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import type { PublicInstallRun } from '@server/lib/stack/installRun';
import axios from 'axios';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import useClipboard from 'react-use-clipboard';
import { INSTALL_API } from './useInstall';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Line',
  {
    title: 'One line to paste',
    lead: 'Allseerr cannot create apps on your server by itself, and that is on purpose. You start the installer once, and nothing keeps access afterwards.',
    services: 'Services',
    open: "Open your server's terminal",
    openUnraid:
      'On your Unraid page, press the terminal button at the top right.',
    openDocker:
      'On the machine Allseerr runs on, or from another one over SSH.',
    paste: 'Paste this line and press Enter',
    copy: 'Copy the line',
    copied: 'Copied',
    sudo: 'If Docker turns you away, put sudo in front of docker and in front of bash.',
    comeBack: 'Come back here',
    comeBackText:
      'This page carries on by itself as soon as your server answers.',
    waiting: 'Waiting for your server',
    does: 'What the line does',
    looks: 'Looks first',
    looksText: 'If something is in the way it stops, with nothing changed.',
    creates: 'Creates what you just saw',
    createsText:
      'The folders and {count, plural, one {the app} other {the # apps}}, nothing more.',
    tells: 'Tells Allseerr when it is done',
    tellsText: 'Allseerr then connects the apps to each other.',
    read: 'Read the whole script',
    hide: 'Hide the script',
    dots: 'The dots are the new API keys.',
    works:
      'The line works for one hour. The script is deleted when it is done.',
    backToList: 'Back to the list',
  }
);

/** The line itself, in a box it wraps in, with a button to copy it */
export const LineToCopy = ({
  line,
  primary = true,
}: {
  line: string;
  primary?: boolean;
}) => {
  const intl = useIntl();
  // Works on a plain http page too, where the browser's own way does not
  const [copied, copy] = useClipboard(line, { successDuration: 3000 });

  return (
    <>
      <code
        className="mt-3 block rounded-2xl border border-as-line-strong bg-as-ground px-4 py-3.5 font-mono text-[15px] leading-relaxed text-as-ink [overflow-wrap:anywhere] sm:text-sm"
        data-testid="install-line"
      >
        {line}
      </code>
      <Button
        buttonType={primary ? 'primary' : 'default'}
        className={`mt-3.5 w-full sm:w-auto ${rowControl}`}
        onClick={copy}
      >
        <span aria-live="polite">
          {intl.formatMessage(copied ? messages.copied : messages.copy)}
        </span>
      </Button>
    </>
  );
};

const Step = ({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) => (
  <li className="border-b border-as-line py-5 first:pt-0 last:border-b-0 last:pb-0 sm:flex sm:gap-4">
    <div className="flex items-center gap-3.5 sm:items-start">
      <span
        aria-hidden="true"
        className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-as-raised text-[15px] font-bold text-as-ink"
      >
        {number}
      </span>
      <h3 className={`sm:hidden ${partTitle}`}>{title}</h3>
    </div>
    <div className="mt-2.5 min-w-0 flex-1 sm:mt-1.5">
      <h3 className={`hidden sm:block ${partTitle}`}>{title}</h3>
      {children}
    </div>
  </li>
);

/** The installer is written: where to paste its line, and what it will do */
const Line = ({
  run,
  onBack,
}: {
  run: PublicInstallRun;
  onBack: () => void;
}) => {
  const intl = useIntl();
  const [script, setScript] = useState<string>();
  const [failed, setFailed] = useState(false);

  const read = async () => {
    if (script) {
      return setScript(undefined);
    }
    setFailed(false);
    try {
      const { data } = await axios.get<{ script: string }>(
        `${INSTALL_API}/script`
      );
      setScript(data.script);
    } catch {
      setFailed(true);
    }
  };

  const does = [
    [messages.looks, messages.looksText],
    [messages.creates, messages.createsText],
    [messages.tells, messages.tellsText],
  ] as const;

  return (
    <Frame
      title={intl.formatMessage(messages.title)}
      lead={intl.formatMessage(messages.lead)}
      back={{
        href: '/settings/services',
        label: intl.formatMessage(messages.services),
      }}
    >
      <div className="mt-5 grid items-start gap-3 sm:gap-3.5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Card>
          <ol>
            <Step number={1} title={intl.formatMessage(messages.open)}>
              <p className={`sm:mt-1.5 ${bodyText}`}>
                {intl.formatMessage(
                  run.platform === 'unraid'
                    ? messages.openUnraid
                    : messages.openDocker
                )}
              </p>
            </Step>
            <Step number={2} title={intl.formatMessage(messages.paste)}>
              <LineToCopy line={run.line ?? ''} />
              {run.platform !== 'unraid' && (
                <p className={`mt-3 ${noteText}`}>
                  {intl.formatMessage(messages.sudo)}
                </p>
              )}
            </Step>
            <Step number={3} title={intl.formatMessage(messages.comeBack)}>
              <p className={`sm:mt-1.5 ${bodyText}`}>
                {intl.formatMessage(messages.comeBackText)}
              </p>
              <p
                role="status"
                className="mt-3.5 flex items-center gap-3 text-base font-semibold text-as-ink sm:text-[14.5px]"
              >
                <Mark state="running" />
                {intl.formatMessage(messages.waiting)}
              </p>
            </Step>
          </ol>
        </Card>

        <Card title={intl.formatMessage(messages.does)}>
          <ul className="mt-3 space-y-3.5">
            {does.map(([title, text]) => (
              <li key={title.id} className={noteText}>
                <span className="block font-bold text-as-ink sm:text-[14.5px]">
                  {intl.formatMessage(title)}
                </span>
                {intl.formatMessage(text, { count: run.apps.length })}
              </li>
            ))}
          </ul>
          <div className={`mt-2 sm:mt-3.5 ${bodyText}`}>
            <LinkButton aria-expanded={!!script} onClick={() => void read()}>
              {intl.formatMessage(script ? messages.hide : messages.read)}
            </LinkButton>
          </div>
          <p className={`mt-1 sm:mt-2.5 ${noteText}`}>
            {intl.formatMessage(messages.works)}
          </p>
          {failed && (
            <p role="alert" className="mt-2 text-base text-as-bad sm:text-sm">
              {intl.formatMessage(globalMessages.error)}
            </p>
          )}
        </Card>

        {script && (
          <Card className="lg:col-span-2">
            <p className={noteText}>{intl.formatMessage(messages.dots)}</p>
            <pre
              tabIndex={0}
              className="mt-3 max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded-2xl border border-as-line-strong bg-as-ground p-4 font-mono text-[14px] leading-relaxed text-as-ink-muted [overflow-wrap:anywhere] sm:text-[12.5px]"
              data-testid="install-script"
            >
              {script}
            </pre>
          </Card>
        )}
      </div>
      <div className="mt-4">
        <button
          type="button"
          onClick={onBack}
          className="flex min-h-[48px] w-full items-center justify-center rounded-full px-5 text-base font-bold text-as-ink-muted transition hover:text-as-ink sm:min-h-[42px] sm:w-auto sm:px-0 sm:text-[14.5px]"
        >
          {intl.formatMessage(messages.backToList)}
        </button>
      </div>
    </Frame>
  );
};

export default Line;
