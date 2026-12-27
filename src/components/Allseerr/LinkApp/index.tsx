import {
  AuthBackdrop,
  authCard,
  authHeading,
  authPage,
  authPrimary,
} from '@app/components/Allseerr/Auth';
import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import PageTitle from '@app/components/Common/PageTitle';
import useSettings from '@app/hooks/useSettings';
import { useUser } from '@app/hooks/useUser';
import defineMessages from '@app/utils/defineMessages';
import { getLoginPath } from '@app/utils/loginRedirect';
import { CheckCircleIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.Allseerr.LinkApp', {
  title: 'Sign in to an app',
  enterCode: 'Enter the code the app shows',
  codeLabel: 'Code',
  continue: 'Continue',
  allowTitle: 'Sign in to {app} as {name}?',
  allows:
    '{app} will be able to do what you can do on {applicationTitle}, and nothing more.',
  device: 'It is running on: {device}',
  check:
    'Only allow this if {code} is on the screen of your own device right now.',
  allow: 'Sign in',
  deny: 'Do not sign in',
  anotherCode: 'Enter another code',
  done: '{app} is signed in',
  doneText: 'Go back to {app}. It opens by itself in a few seconds.',
  denied: '{app} was not signed in',
  switchUser: 'Not {name}? Sign in as someone else',
  notFound: 'No app is waiting with this code. Check it, or get a new one.',
  tooMany: 'Too many wrong codes. Try again in a few minutes.',
  failed: 'Something went wrong. Try again.',
});

interface WaitingApp {
  code: string;
  app: string;
  device: string | null;
}

const errorMessage = (e: unknown) => {
  const status = axios.isAxiosError(e) ? e.response?.status : undefined;

  return status === 404
    ? messages.notFound
    : status === 429
      ? messages.tooMany
      : messages.failed;
};

/**
 * Where people enter the code an app shows to sign in to it. The code can
 * come in the address, but the app is only let in after a tap here.
 */
const LinkApp = () => {
  const intl = useIntl();
  const router = useRouter();
  const { currentSettings } = useSettings();
  const { user } = useUser();
  const [code, setCode] = useState('');
  const [waiting, setWaiting] = useState<WaitingApp | null>(null);
  const [answer, setAnswer] = useState<'allowed' | 'denied' | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof errorMessage> | null>(
    null
  );
  const lookedUp = useRef(false);

  const lookUp = useCallback(async (value: string) => {
    const typed = value.replace(/[^0-9a-z]/gi, '');

    if (!typed) {
      return;
    }

    setIsBusy(true);
    setError(null);

    try {
      const response = await axios.get<WaitingApp>(
        `/api/v1/auth/link/${encodeURIComponent(typed)}`
      );
      setWaiting(response.data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setIsBusy(false);
    }
  }, []);

  useEffect(() => {
    const fromAddress = router.query.code;

    if (user && !lookedUp.current && typeof fromAddress === 'string') {
      lookedUp.current = true;
      setCode(fromAddress.slice(0, 8).toUpperCase());
      lookUp(fromAddress);
    }
  }, [router.query.code, user, lookUp]);

  const reply = async (allow: boolean) => {
    if (!waiting) {
      return;
    }

    setIsBusy(true);
    setError(null);

    try {
      await axios.post(`/api/v1/auth/link/${waiting.code}`, { allow });
      setAnswer(allow ? 'allowed' : 'denied');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const startOver = () => {
    setCode('');
    setWaiting(null);
    setAnswer(null);
    setError(null);
  };

  const switchUser = async () => {
    try {
      await axios.post('/api/v1/auth/logout');
    } finally {
      window.location.href = getLoginPath(
        waiting ? `/link?code=${waiting.code}` : '/link'
      );
    }
  };

  const renderBody = () => {
    if (!user) {
      return <LoadingSpinner />;
    }

    if (waiting && answer) {
      return (
        <div className="flex flex-col items-center gap-5 text-center">
          {answer === 'allowed' && (
            <CheckCircleIcon className="h-14 w-14 text-as-ink" />
          )}
          <h1 className={`${authHeading} text-[22px] leading-8`}>
            {intl.formatMessage(
              answer === 'allowed' ? messages.done : messages.denied,
              { app: waiting.app }
            )}
          </h1>
          {answer === 'allowed' ? (
            <p className="text-sm leading-6 text-as-ink-muted">
              {intl.formatMessage(messages.doneText, { app: waiting.app })}
            </p>
          ) : (
            <Button
              buttonType="ghost"
              className={`w-full ${authPrimary}`}
              onClick={() => startOver()}
            >
              {intl.formatMessage(messages.anotherCode)}
            </Button>
          )}
        </div>
      );
    }

    if (waiting) {
      return (
        <div className="flex flex-col gap-6">
          <div className="text-center">
            <h1 className={`${authHeading} text-[22px] leading-8`}>
              {intl.formatMessage(messages.allowTitle, {
                app: waiting.app,
                name: user.displayName,
              })}
            </h1>
            {waiting.device && (
              <p className="mt-3 text-[15px] text-as-ink-soft">
                {intl.formatMessage(messages.device, {
                  device: waiting.device,
                })}
              </p>
            )}
            <p className="mt-3 text-sm leading-6 text-as-ink-muted">
              {intl.formatMessage(messages.allows, {
                app: waiting.app,
                applicationTitle: currentSettings.applicationTitle,
              })}
            </p>
            <p className="mt-3 text-sm leading-6 text-as-ink-muted">
              {intl.formatMessage(messages.check, {
                code: (
                  <strong key="code" className="tracking-wider text-as-ink">
                    {waiting.code}
                  </strong>
                ),
              })}
            </p>
          </div>
          {error && <Alert title={intl.formatMessage(error)} type="error" />}
          <div className="flex flex-col gap-3">
            <Button
              buttonType="primary"
              className={`w-full ${authPrimary}`}
              onClick={() => reply(true)}
              disabled={isBusy}
              data-testid="link-allow"
            >
              {intl.formatMessage(messages.allow)}
            </Button>
            <Button
              buttonType="ghost"
              className={`w-full ${authPrimary}`}
              onClick={() => reply(false)}
              disabled={isBusy}
              data-testid="link-deny"
            >
              {intl.formatMessage(messages.deny)}
            </Button>
          </div>
          <button
            type="button"
            className="text-center text-sm text-as-ink-faint underline-offset-4 hover:text-as-ink-muted hover:underline"
            onClick={() => switchUser()}
            disabled={isBusy}
          >
            {intl.formatMessage(messages.switchUser, {
              name: user.displayName,
            })}
          </button>
        </div>
      );
    }

    return (
      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          lookUp(code);
        }}
      >
        <h1 className={`${authHeading} text-center text-[22px] leading-8`}>
          {intl.formatMessage(messages.enterCode)}
        </h1>
        <input
          type="text"
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            setError(null);
          }}
          className="!h-[72px] text-center !text-[32px] font-semibold uppercase tracking-[0.35em]"
          style={{ textIndent: '0.35em' }}
          aria-label={intl.formatMessage(messages.codeLabel)}
          autoCapitalize="characters"
          autoComplete="one-time-code"
          autoCorrect="off"
          spellCheck={false}
          maxLength={8}
          data-testid="link-code"
        />
        {error && <Alert title={intl.formatMessage(error)} type="warning" />}
        <Button
          buttonType="primary"
          type="submit"
          className={`w-full ${authPrimary}`}
          disabled={isBusy || !code.trim()}
          data-testid="link-continue"
        >
          {intl.formatMessage(messages.continue)}
        </Button>
      </form>
    );
  };

  return (
    <div className={authPage}>
      <PageTitle title={intl.formatMessage(messages.title)} />
      <AuthBackdrop />
      <div className="relative z-50 my-auto px-4 sm:mx-auto sm:w-full sm:max-w-md">
        <div className={`${authCard} px-6 py-8 sm:px-10`}>{renderBody()}</div>
      </div>
    </div>
  );
};

export default LinkApp;
