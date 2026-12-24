import Button from '@app/components/Common/Button';
import defineMessages from '@app/utils/defineMessages';
import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import type { StackApplyStep } from '@server/lib/stack/apply';
import type { PublicStackChange } from '@server/lib/stack/changes';
import type { StackNote } from '@server/lib/stack/steps';
import type { UndoOutcome } from '@server/lib/stack/undo';
import { useState } from 'react';
import { FormattedRelativeTime, useIntl } from 'react-intl';
import type { TypedLogin } from './LoginForm';
import LoginForm from './LoginForm';
import { AppTile, Card, LinkButton, bodyText, noteText } from './parts';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  whatChanged: 'What changed',
  whatChangedText: 'Everything Allseerr changed in your apps, newest first.',
  nothingChanged: 'Allseerr has not changed anything in your apps yet.',
  undo: 'Undo',
  undoing: 'Undoing…',
  undone: 'Undone {when}.',
  undoneJustNow: 'Undone.',
  interrupted:
    'This was interrupted, so it may be half done. Undo puts back what there is.',
  undoKey: "{app}'s API key",
  undoPassword: '{app} password',
  undoNeedsKey: '{app} has to be opened again to undo this.',
  showAll: 'Show all {count} changes',
});

const SHOWN = 12;

/** Changes of one app, which are shown together */
interface Group {
  key: string;
  changes: PublicStackChange[];
}

const groupByApp = (changes: PublicStackChange[]): Group[] => {
  const groups: Group[] = [];
  for (const change of changes) {
    const key = change.app ? `${change.app.kind} ${change.app.url}` : 'none';
    const group = groups.find((entry) => entry.key === key);
    if (group) {
      group.changes.push(change);
    } else {
      groups.push({ key, changes: [change] });
    }
  }
  return groups;
};

const secondsAgo = (date: string) =>
  Math.min(0, Math.round((new Date(date).getTime() - Date.now()) / 1000));

const ChangeRow = ({
  change,
  notes,
  onUndo,
}: {
  change: PublicStackChange;
  notes: StackNote[];
  onUndo: (
    change: PublicStackChange,
    login?: TypedLogin
  ) => Promise<UndoOutcome | string>;
}) => {
  const intl = useIntl();
  const words = useWords();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<UndoOutcome | string>();

  const app = change.app?.name ?? 'NoBookEnds';
  const failed =
    typeof outcome === 'object' && outcome.state === 'failed'
      ? outcome
      : undefined;
  // A key or password that is no longer in memory, or no longer right
  const needsLogin =
    failed?.reason === 'login_needed' || failed?.reason === 'unauthorized';
  const problem =
    typeof outcome === 'string'
      ? outcome
      : failed && !needsLogin
        ? words.failure({ ...failed, app: change.app, target: change.target })
        : undefined;
  const undone = change.state === 'undone';
  // Allseerr can install an app, but not take it away again
  const canUndo = change.kind !== 'install';
  const after = undone && typeof outcome === 'object' ? outcome.notes : notes;

  const undo = async (login?: TypedLogin): Promise<string | undefined> => {
    setBusy(true);
    const result = await onUndo(change, login);
    setBusy(false);
    setOutcome(result);
    if (typeof result === 'string') {
      return result;
    }
    return result.state === 'failed'
      ? words.failure({ ...result, app: change.app, target: change.target })
      : undefined;
  };

  return (
    <div
      className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
      data-testid={`stack-change-${change.kind}`}
    >
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p
          className={`${noteText} ${undone ? 'line-through opacity-70' : 'sm:text-as-ink-muted'}`}
        >
          {words.change(change)}
        </p>
        {change.state === 'pending' && canUndo && (
          <p className={`${noteText} text-as-warn sm:text-as-warn`}>
            {intl.formatMessage(messages.interrupted)}
          </p>
        )}
        {undone && (
          <p className={noteText}>
            {change.undoneAt && secondsAgo(change.undoneAt) <= -60
              ? intl.formatMessage(messages.undone, {
                  when: (
                    <FormattedRelativeTime
                      key="when"
                      value={secondsAgo(change.undoneAt)}
                      updateIntervalInSeconds={60}
                      numeric="auto"
                    />
                  ),
                })
              : intl.formatMessage(messages.undoneJustNow)}
          </p>
        )}
        {after?.map((code) => (
          <p key={code} className={noteText}>
            {words.note(code)}
          </p>
        ))}
        {problem && (
          <p role="alert" className={`${noteText} text-as-bad sm:text-as-bad`}>
            {problem}
          </p>
        )}
        {needsLogin && (
          <div className="mt-3">
            <LoginForm
              secret={change.app?.kind === 'nzbget' ? 'password' : 'apiKey'}
              label={intl.formatMessage(
                change.app?.kind === 'nzbget'
                  ? messages.undoPassword
                  : messages.undoKey,
                { app }
              )}
              action={intl.formatMessage(messages.undo)}
              busyLabel={intl.formatMessage(messages.undoing)}
              onSubmit={undo}
            >
              {intl.formatMessage(messages.undoNeedsKey, { app })}
            </LoginForm>
          </div>
        )}
      </div>
      {canUndo && !undone && !needsLogin && (
        <Button
          onClick={() => void undo()}
          disabled={busy}
          className="h-12 w-full text-base sm:h-9 sm:w-auto sm:text-[13.5px]"
        >
          <ArrowUturnLeftIcon />
          <span>
            {intl.formatMessage(busy ? messages.undoing : messages.undo)}
          </span>
        </Button>
      )}
    </div>
  );
};

/** Everything Allseerr changed, by app, each with an Undo */
const Changes = ({
  changes,
  steps,
  onUndo,
}: {
  changes: PublicStackChange[];
  /** The last run, for what it had to say about its changes */
  steps: StackApplyStep[];
  onUndo: (
    change: PublicStackChange,
    login?: TypedLogin
  ) => Promise<UndoOutcome | string>;
}) => {
  const intl = useIntl();
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, SHOWN);

  return (
    <Card title={intl.formatMessage(messages.whatChanged)}>
      <p className={`mt-1.5 ${bodyText}`}>
        {intl.formatMessage(
          changes.length > 0
            ? messages.whatChangedText
            : messages.nothingChanged
        )}
      </p>
      <ul className="mt-2.5">
        {groupByApp(shown).map(({ key, changes: group }) => {
          const { app } = group[0];
          return (
            <li
              key={key}
              className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-3 border-t border-as-line py-5 first:border-t-0 first:pt-1.5 last:pb-0.5 sm:gap-x-3.5 sm:py-4 sm:first:pt-1"
            >
              <AppTile
                kind={app?.kind ?? 'nobookends'}
                label={app?.name ?? 'NoBookEnds'}
                className="sm:row-span-2"
              />
              <h4 className="self-center text-[17px] font-extrabold leading-snug text-as-ink sm:self-end sm:text-base sm:leading-snug">
                {app?.name ?? 'NoBookEnds'}
              </h4>
              <div className="col-span-2 mt-3 space-y-5 sm:col-span-1 sm:col-start-2 sm:mt-0 sm:space-y-1.5">
                {group.map((change) => (
                  <ChangeRow
                    key={change.id}
                    change={change}
                    notes={
                      steps.find((step) => step.change?.id === change.id)
                        ?.notes ?? []
                    }
                    onUndo={onUndo}
                  />
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {shown.length < changes.length && (
        <LinkButton onClick={() => setAll(true)}>
          {intl.formatMessage(messages.showAll, { count: changes.length })}
        </LinkButton>
      )}
    </Card>
  );
};

export default Changes;
