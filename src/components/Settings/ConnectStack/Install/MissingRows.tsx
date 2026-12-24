import Button from '@app/components/Common/Button';
import {
  AppTile,
  Card,
  LinkButton,
  Status,
  bodyText,
  noteText,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import type { InstallKind } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.MissingRows',
  {
    title: 'Not installed yet',
    text: 'Allseerr can install these and connect them to the rest. You see the whole list before anything happens.',
    movies: 'For movies.',
    series: 'For series.',
    music: 'For music.',
    books: 'For books and audiobooks.',
    prowlarr: 'Hands your indexers to every app.',
    nzbget: 'Does the downloading, from usenet.',
    install: 'Install',
    installApp: 'Install {app}',
    will: 'Will be installed',
    leaveOut: 'Leave it out',
  }
);

/** The apps that were not found and that Allseerr can install */
const MissingRows = ({
  kinds,
  wanted,
  onChange,
}: {
  kinds: InstallKind[];
  wanted: InstallKind[];
  onChange: (wanted: InstallKind[]) => void;
}) => {
  const intl = useIntl();
  const apps = INSTALLABLE_APPS.filter(({ kind }) => kinds.includes(kind)).sort(
    (a, b) => Number(!a.requests) - Number(!b.requests)
  );

  return (
    <Card title={intl.formatMessage(messages.title)}>
      <p className={`mt-1.5 ${bodyText}`}>
        {intl.formatMessage(messages.text)}
      </p>
      <ul className="mt-1.5">
        {apps.map((app) => {
          const isWanted = wanted.includes(app.kind);
          const about = intl.formatMessage(
            messages[app.requests ?? (app.kind as 'prowlarr' | 'nzbget')]
          );
          return (
            <li
              key={app.kind}
              className="border-b border-as-line py-5 last:border-b-0 last:pb-0 sm:flex sm:items-center sm:gap-3.5 sm:py-3.5"
              data-testid={`missing-${app.kind}`}
            >
              <div className="flex items-center gap-3.5">
                <AppTile kind={app.kind} label={app.label} />
                <div className="sm:hidden">
                  <div className="text-base font-bold text-as-ink">
                    {app.label}
                  </div>
                  {isWanted && (
                    <Status tone="info">
                      {intl.formatMessage(messages.will)}
                    </Status>
                  )}
                </div>
              </div>
              <div className={`mt-2.5 min-w-0 flex-1 sm:mt-0 ${noteText}`}>
                <span className="hidden font-bold text-as-ink sm:block sm:text-[15px]">
                  {app.label}
                </span>
                {about}
                {isWanted && (
                  <>
                    {' '}
                    <LinkButton
                      onClick={() =>
                        onChange(wanted.filter((kind) => kind !== app.kind))
                      }
                      className="-mb-2.5 sm:mb-0"
                    >
                      {intl.formatMessage(messages.leaveOut)}
                    </LinkButton>
                  </>
                )}
              </div>
              {isWanted ? (
                <div className="hidden sm:block">
                  <Status tone="info">
                    {intl.formatMessage(messages.will)}
                  </Status>
                </div>
              ) : (
                <Button
                  aria-label={intl.formatMessage(messages.installApp, {
                    app: app.label,
                  })}
                  className={`mt-3.5 w-full sm:mt-0 sm:w-auto ${rowControl}`}
                  onClick={() => onChange([...wanted, app.kind])}
                >
                  {intl.formatMessage(messages.install)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
};

export default MissingRows;
