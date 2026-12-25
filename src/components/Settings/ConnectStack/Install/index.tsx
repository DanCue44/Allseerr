import globalMessages from '@app/i18n/globalMessages';
import type { StackApplyItem } from '@server/lib/stack/apply';
import type { InstallKind, InstallPlatform } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';
import type { InstallChoices } from '@server/lib/stack/installPlan';
import type { PublicInstallRun } from '@server/lib/stack/installRun';
import axios, { isAxiosError } from 'axios';
import { useRouter } from 'next/router';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import InTheWay from './InTheWay';
import Installing from './Installing';
import Line from './Line';
import PickAndCheck from './PickAndCheck';
import Ready from './Ready';
import type useInstall from './useInstall';
import type { InstallForm } from './useInstall';
import { INSTALL_API } from './useInstall';

/**
 * "Install my stack", from picking the apps to the finished stack. Which page
 * it shows follows from how far the install has come on the server, so it can
 * be left and opened again at any time.
 */
const Install = ({
  install,
  platform,
  offered,
  wanted,
  empty,
  existing,
  onLeave,
}: {
  install: ReturnType<typeof useInstall>;
  platform: InstallPlatform;
  /** The apps that are not there */
  offered: InstallKind[];
  /** The ones that were picked before this page */
  wanted: InstallKind[];
  /** No app was found on this server */
  empty: boolean;
  /** What to do with the apps that are there, once the new ones run */
  existing?: { discoveryId: string; items: StackApplyItem[] };
  /** The new apps are there: what was found before is out of date */
  onLeave: () => void;
}) => {
  const intl = useIntl();
  const router = useRouter();
  const { run, show, drop } = install;
  const [form, setForm] = useState<InstallForm>({
    apps: empty ? INSTALLABLE_APPS.map(({ kind }) => kind) : wanted,
    changes: {},
    username: 'admin',
    password: '',
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const messageOf = (e: unknown): string =>
    (isAxiosError(e) && (e.response?.data as { message?: string })?.message) ||
    intl.formatMessage(globalMessages.error);

  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
      window.scrollTo({ top: 0 });
    } catch (e) {
      setProblem(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const start = (
    choices: Omit<InstallChoices, 'platform'> & { platform?: InstallPlatform },
    login?: { username: string; password: string }
  ) =>
    attempt(async () => {
      const { data } = await axios.post<PublicInstallRun>(INSTALL_API, {
        ...choices,
        ...login,
        ...existing,
      });
      await show(data);
    });

  switch (run?.state) {
    case 'waiting':
      return <Line run={run} onBack={() => void attempt(drop)} />;
    case 'looking':
    case 'installing':
    case 'setting_up':
    case 'needs_login':
      return (
        <Installing
          run={run}
          onLogin={async (login) => {
            try {
              const { data } = await axios.post<PublicInstallRun>(
                `${INSTALL_API}/login`,
                login
              );
              await show(data);
              return undefined;
            } catch (e) {
              return messageOf(e);
            }
          }}
        />
      );
    case 'stopped':
    case 'expired':
      return (
        <InTheWay
          key={run.id}
          run={run}
          busy={busy}
          problem={problem}
          onStart={(choices) => void start(choices)}
          onBack={() => void attempt(drop)}
        />
      );
    case 'done':
      return (
        <Ready
          run={run}
          onLeave={(href) =>
            void attempt(async () => {
              await drop();
              onLeave();
              await router.push(href);
            })
          }
        />
      );
    default: {
      const { username, password, ...choices } = form;
      return (
        <PickAndCheck
          platform={platform}
          form={form}
          offered={offered}
          empty={empty}
          busy={busy}
          problem={problem}
          onChange={setForm}
          onStart={() =>
            void start(
              { platform, ...choices },
              { username: username.trim(), password }
            )
          }
        />
      );
    }
  }
};

export default Install;
