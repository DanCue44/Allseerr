import Button from '@app/components/Common/Button';
import SensitiveInput from '@app/components/Common/SensitiveInput';
import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { noteText, rowControl } from './parts';

/** What the admin types to open an app */
export interface TypedLogin {
  apiKey?: string;
  username?: string;
  password?: string;
}

/**
 * One field for an app's API key or password, with a button that tries it.
 * It is also tried when the admin moves on without pressing the button, so
 * that nothing that was typed is quietly left out of the plan.
 */
const LoginForm = ({
  secret,
  label,
  usernameLabel,
  username: knownUsername,
  action,
  busyLabel,
  children,
  tryWhenLeft = false,
  onSubmit,
}: {
  secret: 'apiKey' | 'password';
  label: string;
  /** Given when the user name has to be typed too */
  usernameLabel?: string;
  /** The user name another app already knows */
  username?: string;
  action: string;
  busyLabel: string;
  children?: ReactNode;
  tryWhenLeft?: boolean;
  /** Answers with what went wrong, or with nothing when it worked */
  onSubmit: (login: TypedLogin) => Promise<string | undefined>;
}) => {
  const id = useId();
  const [value, setValue] = useState('');
  const [username, setUsername] = useState('');
  const [tried, setTried] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const tryIt = async () => {
    if (busy || !value.trim()) {
      return;
    }
    setBusy(true);
    setProblem(undefined);
    setTried(value);
    setProblem(
      await onSubmit({
        [secret]: secret === 'apiKey' ? value.trim() : value,
        ...(secret === 'password'
          ? { username: usernameLabel ? username.trim() : knownUsername }
          : {}),
      })
    );
    setBusy(false);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void tryIt();
      }}
      onBlur={(e) => {
        if (
          tryWhenLeft &&
          value !== tried &&
          !e.currentTarget.contains(e.relatedTarget)
        ) {
          void tryIt();
        }
      }}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:gap-2.5">
        {usernameLabel && (
          <input
            type="text"
            aria-label={usernameLabel}
            placeholder={usernameLabel}
            autoComplete="off"
            data-1pignore="true"
            data-lpignore="true"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={`flex-none sm:w-36 ${rowControl}`}
          />
        )}
        <div className="flex min-w-0 flex-1">
          <SensitiveInput
            as="input"
            id={id}
            aria-label={label}
            aria-invalid={!!problem}
            aria-describedby={problem ? `${id}-problem` : undefined}
            placeholder={label}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className={rowControl}
          />
        </div>
        <Button
          type="submit"
          disabled={busy || !value.trim()}
          className={`w-full sm:w-auto ${rowControl}`}
        >
          {busy ? busyLabel : action}
        </Button>
      </div>
      {problem && (
        <p
          id={`${id}-problem`}
          role="alert"
          className="mt-2.5 text-base text-as-bad sm:text-sm"
        >
          {problem}
        </p>
      )}
      {children && <div className={`mt-2.5 ${noteText}`}>{children}</div>}
    </form>
  );
};

export default LoginForm;
