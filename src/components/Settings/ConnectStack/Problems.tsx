import Button from '@app/components/Common/Button';
import defineMessages from '@app/utils/defineMessages';
import type { StackApplyItem, StackApplyStep } from '@server/lib/stack/apply';
import { useId, useState } from 'react';
import { useIntl } from 'react-intl';
import { AppTile, Card, bodyText, noteText, rowControl } from './parts';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  notDone: '{count, plural, one {One thing} other {# things}} did not work',
  notDoneText: 'Everything else went on without it.',
  linkAddresses:
    'Prowlarr and {target} have to reach each other. If they know each other by other addresses, correct them here.',
  prowlarrAddress: 'Prowlarr, as {target} reaches it',
  targetAddress: '{target}, as Prowlarr reaches it',
  tryAgain: 'Try again',
  openFirst:
    'An app has to be opened again with its key or password before this can be tried.',
  backToApps: 'Back to your apps',
});

const Address = ({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) => {
  const id = useId();

  return (
    <div className="min-w-0 flex-1">
      <label
        htmlFor={id}
        className="mb-2 text-[15px] font-semibold text-as-ink-muted sm:mb-1.5 sm:text-sm"
      >
        {label}
      </label>
      <input
        type="text"
        inputMode="url"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={rowControl}
      />
    </div>
  );
};

type StepAddresses = Pick<StackApplyItem, 'appUrl' | 'prowlarrUrl'>;

const stepKey = (step: StackApplyStep) =>
  [step.kind, step.appId, step.targetId].join(' ');

/** What the last run could not do, and a button that tries it again */
const Problems = ({
  steps,
  canRetry,
  busy,
  onRetry,
  onBack,
}: {
  /** The steps that failed */
  steps: StackApplyStep[];
  /** Whether the apps they are about are there, and open */
  canRetry: boolean;
  busy: boolean;
  /** With the addresses that were corrected, in the order of the steps */
  onRetry: (addresses: StepAddresses[]) => void;
  onBack: () => void;
}) => {
  const intl = useIntl();
  const words = useWords();
  const [addresses, setAddresses] = useState<Record<string, StepAddresses>>({});

  return (
    <Card title={intl.formatMessage(messages.notDone, { count: steps.length })}>
      <p className={`mt-1.5 ${bodyText}`}>
        {intl.formatMessage(messages.notDoneText)}
      </p>
      <ul className="mt-2.5">
        {steps.map((step) => {
          const key = stepKey(step);
          const typed = addresses[key] ?? {};
          const set = (part: typeof typed) =>
            setAddresses({ ...addresses, [key]: { ...typed, ...part } });

          return (
            <li
              key={key}
              className="grid grid-cols-[44px_minmax(0,1fr)] gap-x-3 border-t border-as-line py-5 first:border-t-0 first:pt-1.5 last:pb-0.5 sm:gap-x-3.5 sm:py-4 sm:first:pt-1"
              data-testid={`stack-problem-${step.kind}`}
            >
              <AppTile
                kind={step.app?.kind ?? 'nobookends'}
                label={step.app?.name ?? 'NoBookEnds'}
                className="sm:row-span-2"
              />
              <h4 className="self-center text-[17px] font-extrabold leading-snug text-as-ink sm:text-base">
                {words.step(step)}
              </h4>
              <div
                className={`col-span-2 mt-3 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-2 sm:mt-1 ${noteText}`}
              >
                <p className="text-as-bad">{words.failure(step)}</p>
                {step.kind === 'prowlarrLink' && canRetry && (
                  <>
                    <p className="mt-2">
                      {intl.formatMessage(messages.linkAddresses, {
                        target: step.target?.name,
                      })}
                    </p>
                    <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:gap-3.5">
                      <Address
                        label={intl.formatMessage(messages.prowlarrAddress, {
                          target: step.target?.name,
                        })}
                        value={typed.prowlarrUrl ?? step.app?.url ?? ''}
                        onChange={(prowlarrUrl) => set({ prowlarrUrl })}
                      />
                      <Address
                        label={intl.formatMessage(messages.targetAddress, {
                          target: step.target?.name,
                        })}
                        value={typed.appUrl ?? step.target?.url ?? ''}
                        onChange={(appUrl) => set({ appUrl })}
                      />
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-5 sm:mt-3">
        {canRetry ? (
          <Button
            disabled={busy}
            className={`w-full sm:w-auto ${rowControl}`}
            onClick={() =>
              onRetry(steps.map((step) => addresses[stepKey(step)] ?? {}))
            }
          >
            {intl.formatMessage(messages.tryAgain)}
          </Button>
        ) : (
          <>
            <p className={`mb-4 ${bodyText}`}>
              {intl.formatMessage(messages.openFirst)}
            </p>
            <Button
              className={`w-full sm:w-auto ${rowControl}`}
              onClick={onBack}
            >
              {intl.formatMessage(messages.backToApps)}
            </Button>
          </>
        )}
      </div>
    </Card>
  );
};

export default Problems;
