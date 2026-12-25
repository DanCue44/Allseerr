import Button from '@app/components/Common/Button';
import defineMessages from '@app/utils/defineMessages';
import type { StackAppKind } from '@server/lib/stack/apps';
import { stackApp } from '@server/lib/stack/apps';
import type { DiscoveryResult } from '@server/lib/stack/discovery';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { Card, LinkButton, bodyText, noteText, rowControl } from './parts';
import useWords from './useWords';

const messages = defineMessages('components.Settings.ConnectStack', {
  missingApp: 'Missing an app?',
  notFound: '{apps} {count, plural, one {was} other {were}} not found.',
  allFound: 'One of everything was found. Add an address if there is more.',
  addAddress: 'Add an address',
  address: 'Such as 192.168.1.10:8989',
  look: 'Look there',
  looking: 'Looking…',
  nothingThere: 'No app Allseerr knows answered at {address}.',
  foundThere: 'Found {apps}.',
  whereLooked: 'Where Allseerr looked',
  hideWhere: 'Hide',
  lookedDocker:
    'Docker was asked which containers run, because its socket is there.',
  lookedNoDocker:
    'Docker was not asked: Allseerr has no access to its socket, which is fine.',
  lookedDockerDenied:
    "Docker's socket is there, but Allseerr is not allowed to read it.",
  lookedDockerSilent: "Docker's socket is there, but gave no answer.",
  lookedNames: 'Container names tried: {names}.',
  lookedHosts: 'On {hosts}, the usual ports: {ports}.',
  lookedNoHosts: 'No other machine was looked at.',
  lookedLimits:
    'The rest of your network is not searched. An app on another machine, or with a name or port of its own, needs its address typed here.',
});

const DOCKER = {
  used: messages.lookedDocker,
  not_mounted: messages.lookedNoDocker,
  no_permission: messages.lookedDockerDenied,
  no_answer: messages.lookedDockerSilent,
};

/** What was not found, a way to add it by address, and where was looked */
const MissingApps = ({
  missing,
  searched,
  disabled,
  onAddress,
}: {
  missing: StackAppKind[];
  searched: DiscoveryResult['searched'];
  disabled: boolean;
  /** Answers with the names of what is there, or with what went wrong */
  onAddress: (
    address: string
  ) => Promise<{ found: string[]; problem?: string }>;
}) => {
  const intl = useIntl();
  const { list } = useWords();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState('');
  const [looking, setLooking] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; bad: boolean }>();

  const look = async () => {
    const typed = address.trim();
    if (!typed || looking) {
      return;
    }
    setLooking(true);
    setAnswer(undefined);
    const { found, problem } = await onAddress(typed);
    setLooking(false);
    if (found.length > 0) {
      setAddress('');
    }
    setAnswer({
      bad: found.length === 0,
      text:
        found.length > 0
          ? intl.formatMessage(messages.foundThere, { apps: list(found) })
          : (problem ??
            intl.formatMessage(messages.nothingThere, { address: typed })),
    });
  };

  return (
    <Card title={intl.formatMessage(messages.missingApp)}>
      <p className={`mt-1.5 ${bodyText}`}>
        {missing.length > 0
          ? intl.formatMessage(messages.notFound, {
              apps: list(missing.map((kind) => stackApp(kind)?.label ?? kind)),
              count: missing.length,
            })
          : intl.formatMessage(messages.allFound)}
      </p>
      <div className={`mt-1 sm:mt-3 ${bodyText}`}>
        {adding ? (
          <form
            className="mt-2 flex flex-col gap-3 sm:mt-0 sm:flex-row sm:gap-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void look();
            }}
          >
            <input
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-label={intl.formatMessage(messages.addAddress)}
              placeholder={intl.formatMessage(messages.address)}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className={`flex-none sm:flex-1 ${rowControl}`}
            />
            <Button
              type="submit"
              disabled={disabled || looking || !address.trim()}
              className={`w-full sm:w-auto ${rowControl}`}
            >
              {intl.formatMessage(looking ? messages.looking : messages.look)}
            </Button>
          </form>
        ) : (
          <LinkButton onClick={() => setAdding(true)}>
            {intl.formatMessage(messages.addAddress)}
          </LinkButton>
        )}
        {answer && (
          <p
            role="status"
            className={`mt-2.5 [overflow-wrap:anywhere] ${
              answer.bad ? 'text-as-bad' : 'text-as-ok'
            }`}
          >
            {answer.text}
          </p>
        )}
      </div>
      <div className={`sm:mt-2.5 ${bodyText}`}>
        <LinkButton aria-expanded={open} onClick={() => setOpen(!open)}>
          {intl.formatMessage(open ? messages.hideWhere : messages.whereLooked)}
        </LinkButton>
      </div>
      {open && (
        <div
          className={`mt-1 space-y-2.5 [overflow-wrap:anywhere] sm:mt-2 ${noteText}`}
        >
          <p>{intl.formatMessage(DOCKER[searched.docker])}</p>
          <p>
            {intl.formatMessage(messages.lookedNames, {
              names: searched.names.join(', '),
            })}
          </p>
          <p>
            {searched.hosts.length > 0
              ? intl.formatMessage(messages.lookedHosts, {
                  hosts: list(searched.hosts),
                  ports: searched.ports.join(', '),
                })
              : intl.formatMessage(messages.lookedNoHosts)}
          </p>
          <p>{intl.formatMessage(messages.lookedLimits)}</p>
        </div>
      )}
    </Card>
  );
};

export default MissingApps;
