import EmbyLogo from '@app/assets/services/emby.svg';
import JellyfinLogo from '@app/assets/services/jellyfin.svg';
import PlexLogo from '@app/assets/services/plex.svg';
import {
  AuthBackdrop,
  authCard,
  authPage,
} from '@app/components/Allseerr/Auth';
import AppDataWarning from '@app/components/AppDataWarning';
import Alert from '@app/components/Common/Alert';
import AppLogo from '@app/components/Common/AppLogo';
import Button from '@app/components/Common/Button';
import ImageFader from '@app/components/Common/ImageFader';
import PageTitle from '@app/components/Common/PageTitle';
import LanguagePicker from '@app/components/Layout/LanguagePicker';
import SettingsJellyfin from '@app/components/Settings/SettingsJellyfin';
import SettingsPlex from '@app/components/Settings/SettingsPlex';
import SetupServices from '@app/components/Setup/SetupServices';
import SetupSteps from '@app/components/Setup/SetupSteps';
import useInterfaceStyle from '@app/hooks/useInterfaceStyle';
import useLocale from '@app/hooks/useLocale';
import useSettings from '@app/hooks/useSettings';
import defineMessages from '@app/utils/defineMessages';
import { MediaServerType } from '@server/constants/server';
import type { Library } from '@server/lib/settings';
import axios from 'axios';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import useSWR, { mutate } from 'swr';
import SetupLogin from './SetupLogin';

const messages = defineMessages('components.Setup', {
  welcome: 'Welcome to Allseerr',
  subtitle: 'Get started by choosing your media server',
  configjellyfin: 'Configure Jellyfin',
  configplex: 'Configure Plex',
  configemby: 'Configure Emby',
  setup: 'Setup',
  continue: 'Continue',
  servertype: 'Choose Server Type',
  signin: 'Sign In',
  configuremediaserver: 'Configure Media Server',
  configureservices: 'Configure Services',
  librarieserror:
    'Unable to load libraries from your media server. Check that it is reachable and still configured correctly.',
});

const Setup = () => {
  const intl = useIntl();
  const [interfaceStyle] = useInterfaceStyle();
  const ambient = interfaceStyle === 'ambient';
  const [isUpdating, setIsUpdating] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [mediaServerType, setMediaServerType] = useState(
    MediaServerType.NOT_CONFIGURED
  );
  const router = useRouter();
  const { locale } = useLocale();
  const settings = useSettings();

  // Where to go when the setup is done. The effect below goes there as well.
  const nextPage = useRef('/');

  const finishSetup = async (page: string) => {
    nextPage.current = page;
    setIsUpdating(true);
    const response = await axios.post<{ initialized: boolean }>(
      '/api/v1/settings/initialize'
    );

    setIsUpdating(false);
    if (response.data.initialized) {
      await axios.post('/api/v1/settings/main', { locale });
      mutate('/api/v1/settings/public');

      router.push(page);
    }
  };

  const mediaServerSettingsEndpoint: Record<MediaServerType, string | null> = {
    [MediaServerType.JELLYFIN]: '/api/v1/settings/jellyfin',
    [MediaServerType.EMBY]: '/api/v1/settings/jellyfin',
    [MediaServerType.PLEX]: '/api/v1/settings/plex',
    [MediaServerType.NOT_CONFIGURED]: null,
  };

  const { data: mediaServerSettings, error: mediaServerSettingsError } =
    useSWR<{ libraries: Library[] }>(
      currentStep === 3 ? mediaServerSettingsEndpoint[mediaServerType] : null
    );

  const mediaServerSettingsComplete = !!mediaServerSettings?.libraries?.some(
    (library) => library.enabled
  );

  const { data: backdrops } = useSWR<string[]>('/api/v1/backdrops', {
    refreshInterval: 0,
    refreshWhenHidden: false,
    revalidateOnFocus: false,
  });

  useEffect(() => {
    if (settings.currentSettings.initialized) {
      router.push(nextPage.current);
    }

    if (
      settings.currentSettings.mediaServerType !==
      MediaServerType.NOT_CONFIGURED
    ) {
      setMediaServerType(settings.currentSettings.mediaServerType);
      if (currentStep < 3) {
        setCurrentStep(3);
      }
    }
  }, [
    settings.currentSettings.mediaServerType,
    settings.currentSettings.initialized,
    router,
    intl,
    currentStep,
    mediaServerType,
  ]);

  if (settings.currentSettings.initialized) return <></>;

  const backdropImages =
    backdrops?.map(
      (backdrop) => `https://image.tmdb.org/t/p/original${backdrop}`
    ) ?? [];

  // Server choice tiles on the first step
  const serverColumn = ambient
    ? [
        'flex flex-col items-center gap-4 rounded-[22px] bg-as-tile p-5',
        'flex flex-col items-center gap-4 rounded-[22px] bg-as-tile p-5',
        'flex flex-col items-center gap-4 rounded-[22px] bg-as-tile p-5',
      ]
    : [
        'flex flex-col divide-y divide-gray-600 rounded-l border border-gray-600 py-2',
        'flex flex-col divide-y divide-gray-600 border-y border-gray-600 py-2',
        'flex flex-col divide-y divide-gray-600 rounded-r border border-gray-600 py-2',
      ];
  const serverLogo = ambient
    ? 'flex h-14 flex-1 items-center justify-center px-2'
    : 'mb-2 flex flex-1 items-center justify-center px-2 py-2';
  const serverButtonWrap = ambient ? 'w-full' : 'px-2 pt-2';
  const serverButton = ambient
    ? 'button-md relative z-10 inline-flex h-11 w-full items-center justify-center rounded-full border border-as-line-strong bg-as-raised px-4 text-sm font-semibold text-as-ink transition hover:bg-as-line focus:outline-none focus-visible:ring-2 focus-visible:ring-as-accent'
    : 'button-md relative z-10 inline-flex h-full w-full items-center justify-center rounded-md border border-gray-600 bg-transparent px-4 py-2 text-sm font-medium leading-5 text-white transition duration-150 ease-in-out hover:z-20 hover:border-gray-200 focus:z-20 focus:border-gray-100 focus:outline-none active:border-gray-100';

  return (
    <div
      className={
        ambient
          ? `${authPage} justify-center !py-12`
          : 'relative flex min-h-screen flex-col justify-center bg-gray-900 py-12'
      }
    >
      <PageTitle title={intl.formatMessage(messages.setup)} />
      {ambient ? (
        <AuthBackdrop images={backdropImages} />
      ) : (
        <ImageFader backgroundImages={backdropImages} />
      )}
      <div className="absolute right-4 top-4 z-50">
        <LanguagePicker />
      </div>
      <div className="relative z-40 px-4 sm:mx-auto sm:w-full sm:max-w-4xl">
        <div className="relative mb-10 h-48 max-w-full sm:mx-auto sm:h-64 sm:max-w-md">
          <AppLogo variant="stacked" />
        </div>
        <AppDataWarning />
        <nav className="relative z-50">
          <ul
            className={
              ambient
                ? 'divide-y divide-as-line overflow-hidden rounded-[22px] bg-as-surface/80 ring-1 ring-as-line backdrop-blur-xl md:flex md:divide-y-0'
                : 'divide-y divide-gray-600 rounded-md border border-gray-600 bg-gray-800/50 md:flex md:divide-y-0'
            }
            style={ambient ? undefined : { backdropFilter: 'blur(5px)' }}
          >
            <SetupSteps
              stepNumber={1}
              description={intl.formatMessage(messages.servertype)}
              active={currentStep === 1}
              completed={currentStep > 1}
            />
            <SetupSteps
              stepNumber={2}
              description={intl.formatMessage(messages.signin)}
              active={currentStep === 2}
              completed={currentStep > 2}
            />
            <SetupSteps
              stepNumber={3}
              description={intl.formatMessage(messages.configuremediaserver)}
              active={currentStep === 3}
              completed={currentStep > 3}
            />
            <SetupSteps
              stepNumber={4}
              description={intl.formatMessage(messages.configureservices)}
              active={currentStep === 4}
              isLastStep
            />
          </ul>
        </nav>
        <div
          className={
            ambient
              ? `mt-6 w-full p-4 text-as-ink sm:p-6 ${authCard}`
              : 'mt-10 w-full rounded-md border border-gray-600 bg-gray-800/50 p-4 text-white'
          }
        >
          {currentStep === 1 && (
            <div className="flex flex-col items-center pb-6">
              <div
                className={`mb-2 flex justify-center ${
                  ambient
                    ? 'font-display text-[22px] font-medium'
                    : 'text-xl font-bold'
                }`}
              >
                {intl.formatMessage(messages.welcome)}
              </div>
              <div
                className={`mb-2 flex justify-center pb-6 text-sm ${
                  ambient ? 'text-as-ink-faint' : ''
                }`}
              >
                {intl.formatMessage(messages.subtitle)}
              </div>
              <div
                className={
                  ambient
                    ? 'grid w-full gap-3 sm:grid-cols-3'
                    : 'grid grid-cols-3'
                }
              >
                <div className={serverColumn[0]}>
                  <div className={serverLogo}>
                    <JellyfinLogo className="h-10" />
                  </div>
                  <div className={serverButtonWrap}>
                    <button
                      onClick={() => {
                        setMediaServerType(MediaServerType.JELLYFIN);
                        setCurrentStep(2);
                      }}
                      className={serverButton}
                    >
                      {intl.formatMessage(messages.configjellyfin)}
                    </button>
                  </div>
                </div>
                <div className={serverColumn[1]}>
                  <div className={serverLogo}>
                    <PlexLogo className="h-8" />
                  </div>
                  <div className={serverButtonWrap}>
                    <button
                      onClick={() => {
                        setMediaServerType(MediaServerType.PLEX);
                        setCurrentStep(2);
                      }}
                      className={serverButton}
                    >
                      {intl.formatMessage(messages.configplex)}
                    </button>
                  </div>
                </div>
                <div className={serverColumn[2]}>
                  <div className={serverLogo}>
                    <EmbyLogo className="h-9" />
                  </div>
                  <div className={serverButtonWrap}>
                    <button
                      onClick={() => {
                        setMediaServerType(MediaServerType.EMBY);
                        setCurrentStep(2);
                      }}
                      className={serverButton}
                    >
                      {intl.formatMessage(messages.configemby)}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
          {currentStep === 2 && (
            <SetupLogin
              serverType={mediaServerType}
              onCancel={() => {
                setMediaServerType(MediaServerType.NOT_CONFIGURED);
                setCurrentStep(1);
              }}
              onComplete={() => setCurrentStep(3)}
            />
          )}
          {currentStep === 3 && (
            <div className="p-2">
              {!!mediaServerSettingsError && (
                <Alert
                  title={intl.formatMessage(messages.librarieserror)}
                  type="error"
                />
              )}
              {mediaServerType === MediaServerType.PLEX ? (
                <SettingsPlex isSetupSettings />
              ) : (
                <SettingsJellyfin isSetupSettings />
              )}
              <div className="actions">
                <div className="flex justify-end">
                  <span className="ml-3 inline-flex rounded-md shadow-sm">
                    <Button
                      buttonType="primary"
                      disabled={!mediaServerSettingsComplete}
                      onClick={() => setCurrentStep(4)}
                    >
                      {intl.formatMessage(messages.continue)}
                    </Button>
                  </span>
                </div>
              </div>
            </div>
          )}
          {currentStep === 4 && (
            <SetupServices
              isFinishing={isUpdating}
              onFinish={(page) => void finishSetup(page)}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default Setup;
