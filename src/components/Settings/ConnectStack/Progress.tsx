import defineMessages from '@app/utils/defineMessages';
import { CheckIcon, XMarkIcon } from '@heroicons/react/24/solid';
import type { StackApplyRun, StackApplyStep } from '@server/lib/stack/apply';
import { useIntl } from 'react-intl';
import { Card, bodyText, noteText } from './parts';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  working: 'Working on it',
  workingText:
    'You can leave this page. Allseerr finishes by itself and keeps a list of what it changed.',
  restarting: 'NZBGet restarts for this, which can take a minute.',
  waiting: 'Waiting',
  running: 'Working',
  done: 'Done',
  already: 'Was on already',
  failed: 'Not done',
});

export const Mark = ({ state }: { state: StackApplyStep['state'] }) => {
  const base =
    'flex h-[22px] w-[22px] flex-none items-center justify-center rounded-full';

  switch (state) {
    case 'running':
      return (
        <span
          className={`${base} animate-spin border-2 border-as-line-strong border-t-as-accent`}
        />
      );
    case 'done':
    case 'already':
      return (
        <span className={`${base} bg-as-ok-bg text-as-ok`}>
          <CheckIcon className="h-3.5 w-3.5" />
        </span>
      );
    case 'failed':
      return (
        <span className={`${base} bg-as-bad-bg text-as-bad`}>
          <XMarkIcon className="h-3.5 w-3.5" />
        </span>
      );
    default:
      return <span className={`${base} border-2 border-as-line-strong`} />;
  }
};

/** What the button started, one line per step */
const Progress = ({ run }: { run: StackApplyRun }) => {
  const intl = useIntl();
  const words = useWords();

  return (
    <Card title={intl.formatMessage(messages.working)}>
      <p className={`mt-2 ${bodyText}`}>
        {intl.formatMessage(messages.workingText)}
      </p>
      <ul className="mt-4" aria-live="polite">
        {run.steps.map((step) => (
          <li
            key={[step.kind, step.appId, step.targetId].join(' ')}
            className="flex gap-3 py-2.5"
          >
            <Mark state={step.state} />
            <div className="min-w-0 flex-1">
              <div
                className={`text-base leading-[22px] ${
                  step.state === 'waiting'
                    ? 'text-as-ink-faint'
                    : 'font-semibold text-as-ink'
                }`}
              >
                {words.step(step)}
                <span className="sr-only">
                  {' '}
                  {intl.formatMessage(messages[step.state])}
                </span>
              </div>
              {step.state === 'failed' && (
                <p className={noteText}>{words.failure(step)}</p>
              )}
              {step.state === 'running' && step.app?.kind === 'nzbget' && (
                <p className={noteText}>
                  {intl.formatMessage(messages.restarting)}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
};

export default Progress;
