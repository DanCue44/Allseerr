import defineMessages from '@app/utils/defineMessages';
import { formatBytes } from '@app/utils/numberHelpers';
import type { HealthApp, HealthProblem } from '@server/lib/stack/health';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Settings.StackHealth', {
  unreachable: 'Nothing answers at this address. Check that {app} is running.',
  unknownReach:
    'Allseerr cannot get through to it from here. That can be fine: {apps} may reach it another way, and says so when it cannot.',
  unauthorized: '{app} does not accept the API key saved in Allseerr.',
  otherApp: 'This is the address of {other}, not {app}.',
  wrongAddress: 'Something answers at this address, but it is not {app}.',
  appError:
    '{app} answers with an error ({status}). A restart or its own log may tell more.',
  noRoot:
    '{app} has no root folder, so it cannot save anything. Add one there under Settings, Media Management.',
  missingFolder:
    'Requests are sent to {folder}, but {app} does not have that folder.',
  closedFolder:
    '{app} cannot open its folder {folder}. A drive or share may be missing.',
  low: 'Only {size} left in {folder}.',
  full: 'There is no space left in {folder}.',
  warning: '{app} says: {detail}',
  downloadsOff: '{app} does not look for another copy when a download fails.',
});

const useHealthWords = (app: HealthApp) => {
  const intl = useIntl();
  return (problem: HealthProblem): string => {
    const values = { app: app.label, folder: problem.folder };
    switch (problem.kind) {
      case 'unreachable':
        return app.state === 'unknown'
          ? intl.formatMessage(messages.unknownReach, {
              apps: intl.formatList(app.usedBy ?? []),
            })
          : intl.formatMessage(messages.unreachable, values);
      case 'unauthorized':
        return intl.formatMessage(messages.unauthorized, values);
      case 'wrong_address':
        return intl.formatMessage(
          problem.app ? messages.otherApp : messages.wrongAddress,
          { ...values, other: problem.app }
        );
      case 'app_error':
        return intl.formatMessage(messages.appError, {
          ...values,
          status: problem.status,
        });
      case 'no_root_folder':
        return intl.formatMessage(messages.noRoot, values);
      case 'folder_not_in_app':
        return intl.formatMessage(messages.missingFolder, values);
      case 'folder_unreachable':
        return intl.formatMessage(messages.closedFolder, values);
      case 'disk_low':
        return problem.freeSpace
          ? intl.formatMessage(messages.low, {
              ...values,
              size: formatBytes(problem.freeSpace),
            })
          : intl.formatMessage(messages.full, values);
      case 'app_warning':
        return intl.formatMessage(messages.warning, {
          ...values,
          detail: problem.detail,
        });
      case 'failed_downloads_off':
        return intl.formatMessage(messages.downloadsOff, values);
    }
  };
};

export default useHealthWords;
