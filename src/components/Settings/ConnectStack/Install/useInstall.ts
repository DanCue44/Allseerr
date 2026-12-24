import { STACK_API } from '@app/components/Settings/ConnectStack/useStack';
import type { InstallKind } from '@server/lib/stack/catalog';
import type {
  InstallAppChoice,
  InstallChoices,
} from '@server/lib/stack/installPlan';
import type {
  InstallRunState,
  PublicInstallRun,
} from '@server/lib/stack/installRun';
import axios from 'axios';
import useSWR from 'swr';

export const INSTALL_API = `${STACK_API}/install`;

/** What is picked on the page, kept while going back and forth */
export interface InstallForm {
  apps: InstallKind[];
  mediaFolder?: string;
  stackFolder?: string;
  changes: Partial<Record<InstallKind, InstallAppChoice>>;
  username: string;
  password: string;
}

const RUNNING: PublicInstallRun['state'][] = [
  'looking',
  'installing',
  'setting_up',
  'needs_login',
];

/** The installer is at work: nothing else can be started now */
export const isInstalling = (state: InstallRunState | 'none' | undefined) =>
  !!state && RUNNING.includes(state);

/** The install that is going on, asked for again while something can change */
const useInstall = () => {
  const { data: environment, error } = useSWR<{
    install: { platform: InstallChoices['platform'] } | null;
  }>(`${STACK_API}/environment`, { revalidateOnFocus: false });
  const { data: run, mutate } = useSWR<PublicInstallRun>(INSTALL_API, {
    refreshInterval: (latest) =>
      latest?.state === 'waiting' || isInstalling(latest?.state) ? 2000 : 0,
  });

  return {
    run,
    /** Undefined as long as it is not known whether apps can be installed */
    platform: environment
      ? (environment.install?.platform ?? null)
      : error
        ? null
        : undefined,
    show: (next: PublicInstallRun) => mutate(next, { revalidate: false }),
    /** Takes back a line, or puts away how the last install ended */
    drop: async () => {
      await axios.delete(INSTALL_API);
      await mutate({ state: 'none', apps: [] }, { revalidate: false });
    },
  };
};

export default useInstall;
