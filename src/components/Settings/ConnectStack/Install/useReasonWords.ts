import defineMessages from '@app/utils/defineMessages';
import type { PublicInstallRun } from '@server/lib/stack/installRun';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Reasons',
  {
    download:
      'It could not be downloaded, so it was left out. Install it again in a moment.',
    start:
      'It was created, but it does not start. Its log on your server says why.',
    create: 'Your server could not create it, so it was left out.',
    stopped: 'The installer ended before it got to this one.',
    setup:
      'It runs, but Allseerr could not set it up. Look for it with the search on your apps page.',
  }
);

/** Why an app is not there, in a sentence */
const useReasonWords = () => {
  const intl = useIntl();
  return ({
    reason = 'create',
  }: Pick<PublicInstallRun['apps'][number], 'reason'>): string =>
    intl.formatMessage(messages[reason]);
};

export default useReasonWords;
