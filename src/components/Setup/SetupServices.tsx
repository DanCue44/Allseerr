import Button from '@app/components/Common/Button';
import useInstall from '@app/components/Settings/ConnectStack/Install/useInstall';
import {
  bodyText,
  noteText,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import SettingsServices from '@app/components/Settings/SettingsServices';
import defineMessages from '@app/utils/defineMessages';
import { useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Setup', {
  connectApps: 'Connect your apps',
  connectAppsText:
    'Allseerr can look for Sonarr, Radarr, Lidarr, Talearr and Prowlarr on this server and connect them for you. You see what it found first, and nothing changes before you press the button.',
  noAppsYet: 'No apps yet? It can install them too.',
  findMyApps: 'Find my apps',
  setUpByHand: 'Set up by hand',
  laterText: 'You can do either one later in Settings, Services.',
  finish: 'Finish Setup',
  finishing: 'Finishing…',
});

interface SetupServicesProps {
  isFinishing: boolean;
  /** Ends the setup and goes to a page */
  onFinish: (page: string) => void;
}

/**
 * The last step of the setup. Finding the apps has a page of its own, which
 * needs a finished setup, so the button does both.
 */
const SetupServices = ({ isFinishing, onFinish }: SetupServicesProps) => {
  const intl = useIntl();
  const { platform } = useInstall();
  const [isByHand, setIsByHand] = useState(false);

  if (isByHand) {
    return (
      <div>
        <SettingsServices isSetupSettings />
        <div className="actions">
          <div className="flex justify-end">
            <span className="ml-3 inline-flex rounded-md shadow-sm">
              <Button
                buttonType="primary"
                onClick={() => onFinish('/')}
                disabled={isFinishing}
              >
                {intl.formatMessage(
                  isFinishing ? messages.finishing : messages.finish
                )}
              </Button>
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-2" data-testid="setup-connect-apps">
      <h3 className="heading">{intl.formatMessage(messages.connectApps)}</h3>
      <p className={`mt-2 max-w-[640px] ${bodyText}`}>
        {intl.formatMessage(messages.connectAppsText)}
        {platform && ` ${intl.formatMessage(messages.noAppsYet)}`}
      </p>
      <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
        <Button
          buttonType="primary"
          className={`w-full sm:w-auto sm:px-6 ${rowControl}`}
          onClick={() => onFinish('/settings/stack/connect')}
          disabled={isFinishing}
        >
          {intl.formatMessage(
            isFinishing ? messages.finishing : messages.findMyApps
          )}
        </Button>
        <Button
          className={`w-full sm:w-auto sm:px-6 ${rowControl}`}
          onClick={() => setIsByHand(true)}
          disabled={isFinishing}
        >
          {intl.formatMessage(messages.setUpByHand)}
        </Button>
      </div>
      <p className={`mt-4 ${noteText}`}>
        {intl.formatMessage(messages.laterText)}
      </p>
    </div>
  );
};

export default SetupServices;
