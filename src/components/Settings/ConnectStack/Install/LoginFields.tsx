import SensitiveInput from '@app/components/Common/SensitiveInput';
import {
  TextField,
  noteText,
  rowControl,
} from '@app/components/Settings/ConnectStack/parts';
import defineMessages from '@app/utils/defineMessages';
import { loginProblem } from '@server/lib/stack/installPlan';
import { useId, useState } from 'react';
import { useIntl } from 'react-intl';
import { useLoginWords } from './useProblemWords';

const messages = defineMessages(
  'components.Settings.ConnectStack.Install.LoginFields',
  {
    username: 'User name',
    password: 'Password',
    note: 'For when you open one of the apps yourself. Allseerr gives it to them and does not keep it.',
  }
);

/** The one login every new app gets */
const LoginFields = ({
  username,
  password,
  onChange,
}: {
  username: string;
  password: string;
  onChange: (login: { username: string; password: string }) => void;
}) => {
  const intl = useIntl();
  const words = useLoginWords();
  const id = useId();
  // Nobody wants to read that it is too short while still typing
  const [left, setLeft] = useState(false);
  const problem = loginProblem({ username, password });
  const badName = problem === 'username_invalid' && username !== '';
  const badPassword =
    left && password !== '' && !!problem && problem !== 'username_invalid';

  return (
    <>
      <div className="mt-4 grid items-start gap-4 sm:grid-cols-2 sm:gap-3.5">
        <TextField
          label={intl.formatMessage(messages.username)}
          value={username}
          onChange={(e) => onChange({ username: e.target.value, password })}
          problem={badName ? words(problem) : undefined}
          data-testid="install-username"
        />
        <div>
          <label
            htmlFor={id}
            className="block text-base font-semibold text-as-ink-muted sm:text-sm"
          >
            {intl.formatMessage(messages.password)}
          </label>
          <div className="mt-1.5 flex">
            <SensitiveInput
              as="input"
              id={id}
              autoComplete="new-password"
              value={password}
              aria-invalid={badPassword}
              aria-describedby={badPassword ? `${id}-problem` : undefined}
              onBlur={() => setLeft(true)}
              onChange={(e) => onChange({ username, password: e.target.value })}
              className={rowControl}
              data-testid="install-password"
            />
          </div>
          {badPassword && (
            <p
              id={`${id}-problem`}
              className="mt-2 text-base text-as-bad sm:text-sm"
            >
              {words(problem)}
            </p>
          )}
        </div>
      </div>
      <p className={`mt-2.5 ${noteText}`}>
        {intl.formatMessage(messages.note)}
      </p>
    </>
  );
};

export default LoginFields;
