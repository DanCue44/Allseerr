import defineMessages from '@app/utils/defineMessages';
import type { StackApplyStep } from '@server/lib/stack/apply';
import type { PublicStackChange } from '@server/lib/stack/changes';
import type { StackFailure } from '@server/lib/stack/outcome';
import type { StackNote } from '@server/lib/stack/steps';
import type { MessageDescriptor } from 'react-intl';
import { useIntl } from 'react-intl';
import type { Destination } from './plan';

const messages = defineMessages('components.Settings.ConnectStack', {
  goesSeries: 'Series requests go to {folder} in {profile}.',
  goesSeries4k: '4K series requests go to {folder} in {profile}.',
  goesMovies: 'Movie requests go to {folder} in {profile}.',
  goesMovies4k: '4K movie requests go to {folder} in {profile}.',
  goesMusic: 'Music requests go to {folder} in {profile}.',
  goesEbooks: 'Ebooks go to {folder} in {profile}.',
  goesAudiobooks: 'Audiobooks go to {folder} in {profile}.',

  stepConnect: 'Connect {app}',
  stepProwlarrLink: 'Link {target} to {app}',
  stepProwlarrFullSync: 'Keep the indexers in {target} in sync',
  stepFailedDownloadHandling: 'Retry failed downloads in {app}',
  stepNzbgetFakeDetector: 'Turn on FakeDetector in {app}',
  stepNzbgetFileNames: 'Turn on real file names in {app}',
  stepNobookendsDirectory: 'List this server in the NoBookEnds directory',

  changedInstall:
    'Installed as {name}. Remove it on your server, like any other container.',
  changedInstallFolders: 'It saves into {folders}.',
  changedInstallDownloads: 'It downloads with {app}.',
  changedConnect: 'Connected to Allseerr as {name}.',
  changedProwlarrLink: 'Linked {target}, with full sync.',
  changedProwlarrFullSync: 'Set {target} to full sync.',
  changedRedownload: 'Turned on Redownload Failed.',
  changedRemoveFailed: 'Failed downloads are now removed from {clients}.',
  changedFakeDetectorInstalled:
    'Installed FakeDetector {version} and turned it on.',
  changedFakeDetector: 'Turned on FakeDetector.',
  changedFileNames: 'Turned on {options}.',
  changedNobookendsDirectory: 'Listed this server in the directory.',

  failUnreachable: '{app} did not answer.',
  failUnauthorized: '{app} did not accept its key or password.',
  failRefused: '{app} turned it down.',
  failRefusedDetail: '{app} turned it down: {detail}',
  failUnexpected: '{app} gave an answer Allseerr does not understand.',
  failNotRecorded:
    'Allseerr could not write the change down first, so it was not made. Check that its config folder can be written to.',
  failNotConfirmed: '{app} took the change, but still shows the old value.',
  failNoRootFolder:
    '{app} has no root folder yet. Add one there, then try again.',
  failNoProfile: '{app} has no quality profile that fits.',
  failChoiceGone: 'What was picked for {app} is no longer there.',
  failNotLinked: '{target} is not linked to {app}.',
  failNotSupported: '{app} cannot be linked to this kind of app.',
  failNzbgetTooOld: '{app} is too old for this. It needs version 23 or newer.',
  failListUnreachable:
    "NZBGet's list of extensions could not be read. It is on the internet, so check that Allseerr can get there.",
  failInstall: '{app} could not install the extension.',
  failSave: '{app} could not save its settings.',
  failRestart:
    '{app} has not come back after its restart. Have a look at it, then try again.',
  failApplicationUrl: 'Set the Application URL under Settings, General first.',
  failPlex: 'Set up Plex first.',
  failDirectory: 'The NoBookEnds directory did not take the address.',
  failLogin: '{app} needs its key or password again.',

  noteNotDefault: 'Another one of its kind stays the default.',
  noteBookService: 'Book requests still go to LazyLibrarian.',
  noteNotFullSync: 'It was linked before, but without full sync.',
  noteNotRunnable: 'NZBGet cannot run it yet: Python is missing there.',
  noteChangedSince: 'Something was changed again since, and was left as it is.',
  noteAlreadyGone: 'It had been taken out already.',
  noteIndexersLeft: 'The indexers it had been given are still there.',
  noteExtensionLeft: 'It is off, but could not be deleted from NZBGet.',
});

const DESTINATIONS: Record<Destination['what'], MessageDescriptor> = {
  series: messages.goesSeries,
  series4k: messages.goesSeries4k,
  movies: messages.goesMovies,
  movies4k: messages.goesMovies4k,
  music: messages.goesMusic,
  ebooks: messages.goesEbooks,
  audiobooks: messages.goesAudiobooks,
};

const STEPS: Record<StackApplyStep['kind'], MessageDescriptor> = {
  connect: messages.stepConnect,
  prowlarrLink: messages.stepProwlarrLink,
  prowlarrFullSync: messages.stepProwlarrFullSync,
  failedDownloadHandling: messages.stepFailedDownloadHandling,
  nzbgetFakeDetector: messages.stepNzbgetFakeDetector,
  nzbgetFileNames: messages.stepNzbgetFileNames,
  nobookendsDirectory: messages.stepNobookendsDirectory,
};

const FAILURES: Record<StackFailure, MessageDescriptor> = {
  unreachable: messages.failUnreachable,
  unauthorized: messages.failUnauthorized,
  refused: messages.failRefused,
  unexpected: messages.failUnexpected,
  not_recorded: messages.failNotRecorded,
  not_confirmed: messages.failNotConfirmed,
  no_root_folder: messages.failNoRootFolder,
  no_profile: messages.failNoProfile,
  choice_gone: messages.failChoiceGone,
  not_linked: messages.failNotLinked,
  not_supported: messages.failNotSupported,
  nzbget_too_old: messages.failNzbgetTooOld,
  list_unreachable: messages.failListUnreachable,
  install_failed: messages.failInstall,
  save_failed: messages.failSave,
  no_answer_after_restart: messages.failRestart,
  application_url_missing: messages.failApplicationUrl,
  plex_missing: messages.failPlex,
  directory_failed: messages.failDirectory,
  login_needed: messages.failLogin,
};

const NOTES: Record<StackNote, MessageDescriptor> = {
  not_default: messages.noteNotDefault,
  book_service_unchanged: messages.noteBookService,
  not_full_sync: messages.noteNotFullSync,
  not_runnable: messages.noteNotRunnable,
  changed_since: messages.noteChangedSince,
  already_gone: messages.noteAlreadyGone,
  indexers_left: messages.noteIndexersLeft,
  extension_left: messages.noteExtensionLeft,
};

type About = Pick<StackApplyStep, 'app' | 'target'>;

/** Plain sentences for the codes the server answers with */
const useWords = () => {
  const intl = useIntl();

  const list = (names: string[]) =>
    intl.formatList(names, { type: 'conjunction' });
  const names = ({ app, target }: About) => ({
    // Only the NoBookEnds directory is not about an app
    app: app?.name ?? 'NoBookEnds',
    target: target?.name ?? '',
  });

  const destination = ({ what, folder, profile }: Destination) =>
    intl.formatMessage(DESTINATIONS[what], { folder, profile });

  const step = (entry: Pick<StackApplyStep, 'kind'> & About) =>
    intl.formatMessage(STEPS[entry.kind], names(entry));

  const failure = (
    entry: { reason?: StackFailure; detail?: string } & About
  ) => {
    const reason = entry.reason ?? 'unexpected';
    const { detail } = entry;
    if (reason === 'refused' && detail) {
      return intl.formatMessage(messages.failRefusedDetail, {
        ...names(entry),
        detail,
      });
    }
    const sentence = intl.formatMessage(FAILURES[reason], names(entry));
    // The app's own words help with everything but a missing choice
    return detail && reason !== 'choice_gone'
      ? `${sentence} ${detail}`
      : sentence;
  };

  const note = (code: StackNote) => intl.formatMessage(NOTES[code]);

  /** What a change did, as one or two sentences */
  const change = (entry: PublicStackChange): string => {
    const value = (key: string) =>
      entry.values.find((candidate) => candidate.key === key);

    switch (entry.kind) {
      case 'connect':
        return intl.formatMessage(messages.changedConnect, {
          name: String(value('name')?.after ?? entry.app?.name ?? ''),
        });
      case 'prowlarrLink':
        return intl.formatMessage(messages.changedProwlarrLink, names(entry));
      case 'prowlarrFullSync':
        return intl.formatMessage(
          messages.changedProwlarrFullSync,
          names(entry)
        );
      case 'failedDownloadHandling': {
        const clients = entry.values
          .filter(({ key }) => key.startsWith('removeFailedDownloads'))
          .flatMap(({ label }) => label ?? []);
        return [
          entry.values.some(({ key }) => key.startsWith('autoRedownload')) &&
            intl.formatMessage(messages.changedRedownload),
          clients.length > 0 &&
            intl.formatMessage(messages.changedRemoveFailed, {
              clients: list(clients),
            }),
        ]
          .filter(Boolean)
          .join(' ');
      }
      case 'nzbgetFakeDetector': {
        const version = value('installed')?.after;
        return version
          ? intl.formatMessage(messages.changedFakeDetectorInstalled, {
              version: String(version),
            })
          : intl.formatMessage(messages.changedFakeDetector);
      }
      case 'nzbgetFileNames':
        return intl.formatMessage(messages.changedFileNames, {
          options: list(entry.values.map(({ key }) => key)),
        });
      case 'nobookendsDirectory':
        return intl.formatMessage(messages.changedNobookendsDirectory);
      case 'install': {
        const folders = entry.values
          .filter(({ key }) => key === 'rootFolder')
          .map(({ after }) => String(after));
        const downloads = value('downloadClient')?.after;
        return [
          intl.formatMessage(messages.changedInstall, {
            name: String(value('name')?.after ?? entry.app?.name ?? ''),
          }),
          folders.length > 0 &&
            intl.formatMessage(messages.changedInstallFolders, {
              folders: list(folders),
            }),
          downloads &&
            intl.formatMessage(messages.changedInstallDownloads, {
              app: String(downloads),
            }),
        ]
          .filter(Boolean)
          .join(' ');
      }
    }
  };

  return { list, destination, step, failure, note, change };
};

export default useWords;
