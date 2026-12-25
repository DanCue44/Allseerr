import defineMessages from '@app/utils/defineMessages';
import type { InstallKind } from '@server/lib/stack/catalog';
import type {
  InstallProblem,
  LoginProblem,
} from '@server/lib/stack/installPlan';
import type { MessageDescriptor } from 'react-intl';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.Problems',
  {
    folderInvalid:
      'Use a full path with letters, digits, spaces, dots, dashes and underscores.',
    folderOutside: 'It has to be in a share, such as /mnt/user/data.',
    folderSystem: 'This folder belongs to the server itself. Pick another one.',
    folderShared:
      'Settings and media need folders of their own, not one inside the other.',
    portInvalid: 'Use a port from 1024 to 65535.',
    portTaken: 'Something answers on this port already.',
    portTwice: 'Another app in this list has this port.',
    nameInvalid: 'Use letters, digits, dashes and underscores.',
    nameTwice: 'Another app in this list has this name.',
    usernameInvalid:
      'Use letters and digits. Dots, dashes, underscores and @ work too.',
    passwordShort: 'Use at least 8 characters.',
    passwordInvalid:
      'Use plain letters, digits and signs, without a space at the start or end.',
  }
);

const WORDS: Record<
  Exclude<InstallProblem['code'], 'no_apps'>,
  MessageDescriptor
> = {
  folder_invalid: messages.folderInvalid,
  folder_outside: messages.folderOutside,
  folder_system: messages.folderSystem,
  folder_shared: messages.folderShared,
  port_invalid: messages.portInvalid,
  port_taken: messages.portTaken,
  port_twice: messages.portTwice,
  name_invalid: messages.nameInvalid,
  name_twice: messages.nameTwice,
};

const LOGIN: Record<LoginProblem, MessageDescriptor> = {
  username_invalid: messages.usernameInvalid,
  password_short: messages.passwordShort,
  password_invalid: messages.passwordInvalid,
};

/** What is wrong with a field of the plan, in words */
const useProblemWords = (problems: InstallProblem[]) => {
  const intl = useIntl();

  return (
    field: InstallProblem['field'],
    app?: InstallKind
  ): string | undefined => {
    const problem = problems.find(
      (entry) => entry.field === field && entry.app === app
    );
    return problem && problem.code !== 'no_apps'
      ? intl.formatMessage(WORDS[problem.code])
      : undefined;
  };
};

export const useLoginWords = () => {
  const intl = useIntl();
  return (problem: LoginProblem | undefined): string | undefined =>
    problem && intl.formatMessage(LOGIN[problem]);
};

export default useProblemWords;
