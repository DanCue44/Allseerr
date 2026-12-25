import defineMessages from '@app/utils/defineMessages';
import type { InstallNote } from '@server/lib/stack/installRun';
import type { MessageDescriptor } from 'react-intl';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Notes',
  {
    noAnswer: 'It has not answered yet. Its log on your server may say why.',
    login:
      'It did not take the login you typed, so nothing else was set up in it.',
    connect: 'Allseerr could not connect it.',
    rootFolder:
      'Its folder could not be added. Add it there under Settings, Media Management.',
    downloadApp:
      'NZBGet could not be added. Add it there under Settings, Download Clients.',
    prowlarr:
      'It could not be linked to Prowlarr. Try again with Prowlarr sync on your apps page.',
    linkApp:
      '{name} could not be linked to it. Try again with Prowlarr sync on your apps page.',
    fakeDetector:
      'FakeDetector could not be turned on. Try again under Extras on your apps page.',
    fileNames:
      'Real file names could not be turned on. Try again under Extras on your apps page.',
    noDownloadApp:
      'Add your download app there under Settings, Download Clients. Allseerr could not tell whether both use the same folder.',
    otherApps:
      'It is not in {names} yet, because they use folders of their own. Add it there under Settings, Download Clients.',
  }
);

const NOTES: Record<InstallNote['code'], MessageDescriptor> = {
  no_answer: messages.noAnswer,
  login: messages.login,
  connect: messages.connect,
  root_folder: messages.rootFolder,
  download_app: messages.downloadApp,
  prowlarr: messages.prowlarr,
  link_app: messages.linkApp,
  fake_detector: messages.fakeDetector,
  file_names: messages.fileNames,
  no_download_app: messages.noDownloadApp,
  other_apps: messages.otherApps,
};

/** What did not work in a new app, or is left to do in it */
const useNoteWords = () => {
  const intl = useIntl();
  return ({ code, detail }: InstallNote): string => {
    if (code === 'link_app' || code === 'other_apps') {
      return intl.formatMessage(NOTES[code], { name: detail, names: detail });
    }
    const sentence = intl.formatMessage(NOTES[code]);
    // The app's own words help more than ours can
    return detail ? `${sentence} ${detail}` : sentence;
  };
};

export default useNoteWords;
