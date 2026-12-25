import globalMessages from '@app/i18n/globalMessages';
import type { StackAppKind } from '@server/lib/stack/apps';
import { stackApp } from '@server/lib/stack/apps';
import type { StackCheck } from '@server/lib/stack/checks';
import type {
  DiscoveredApp,
  DiscoveryResult,
} from '@server/lib/stack/discovery';
import type {
  ArrInspection,
  ProwlarrInspection,
} from '@server/lib/stack/inspect';
import axios, { isAxiosError } from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import type { TypedLogin } from './LoginForm';
import type { AppDetails } from './plan';

export const STACK_API = '/api/v1/settings/stack';

type Inspection =
  | ArrInspection
  | ProwlarrInspection
  | { kind: 'nzbget'; appName: string; version?: string };

/** An app with a key can be read, whether it is saved yet or not */
const isReadable = (app: DiscoveredApp) =>
  app.family === 'servarr' &&
  app.reachable &&
  (app.state === 'connected' || app.state === 'ready');

export const isExpired = (e: unknown) =>
  isAxiosError(e) && e.response?.status === 404;

/**
 * The search for apps and everything that is read from them. It runs when
 * the page opens. Reading only: nothing here changes an app.
 */
const useStack = () => {
  const intl = useIntl();
  const [result, setResult] = useState<DiscoveryResult>();
  const [looking, setLooking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [details, setDetails] = useState<Record<string, AppDetails>>({});
  const [checks, setChecks] = useState<StackCheck[]>();
  const [checksFailed, setChecksFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  // How many typed keys and passwords are being tried right now
  const [opening, setOpening] = useState(0);

  // Only the answers to the newest search and the newest checks count
  const searches = useRef(0);
  const checkRuns = useRef(0);
  const typed = useRef<string[]>([]);
  const resultRef = useRef<DiscoveryResult>(undefined);

  const messageOf = useCallback(
    (e: unknown): string =>
      (isAxiosError(e) &&
        (e.response?.data as { message?: string })?.message) ||
      intl.formatMessage(globalMessages.error),
    [intl]
  );

  const show = (next: DiscoveryResult) => {
    resultRef.current = next;
    setResult(next);
  };

  const setDetail = (appId: string, detail: AppDetails) =>
    setDetails((current) => ({ ...current, [appId]: detail }));

  const runChecks = useCallback(async (discoveryId: string) => {
    const run = ++checkRuns.current;
    setChecking(true);
    setChecksFailed(false);
    try {
      const { data } = await axios.post<{ checks: StackCheck[] }>(
        `${STACK_API}/checks`,
        { discoveryId }
      );
      if (run === checkRuns.current) {
        setChecks(data.checks);
      }
    } catch {
      if (run === checkRuns.current) {
        setChecks(undefined);
        setChecksFailed(true);
      }
    } finally {
      if (run === checkRuns.current) {
        setChecking(false);
      }
    }
  }, []);

  /** Reads one app, trying a key or password first when one was typed */
  const read = useCallback(
    async (
      discoveryId: string,
      appId: string,
      login?: TypedLogin
    ): Promise<unknown> => {
      const search = searches.current;
      if (!login) {
        setDetail(appId, { reading: true });
      }
      try {
        const { data } = await axios.post<Inspection>(`${STACK_API}/inspect`, {
          discoveryId,
          appId,
          ...login,
        });
        if (search !== searches.current) {
          return undefined;
        }
        setDetail(
          appId,
          'rootFolders' in data
            ? { arr: data }
            : 'indexers' in data
              ? { indexers: data.indexers }
              : {}
        );
        const current = resultRef.current;
        if (login && current) {
          show({
            ...current,
            apps: current.apps.map((app) => {
              if (app.id !== appId) {
                return app;
              }
              const kind = data.kind as StackAppKind;
              const label = stackApp(kind)?.label ?? app.label;
              return {
                ...app,
                kind,
                label,
                name: label === app.label ? app.name : label,
                version: data.version ?? app.version,
                state: 'ready',
                keySource: login.apiKey ? 'typed' : app.keySource,
                keyHint: login.apiKey?.slice(-4),
              };
            }),
          });
          await runChecks(discoveryId);
        }
        return undefined;
      } catch (e) {
        if (!login && search === searches.current) {
          setDetail(appId, { problem: messageOf(e) });
        }
        return e;
      }
    },
    [messageOf, runChecks]
  );

  const look = useCallback(async () => {
    const search = ++searches.current;
    setLooking(true);
    setFailed(false);
    try {
      const { data } = await axios.post<DiscoveryResult>(
        `${STACK_API}/discover`,
        { addresses: typed.current, discoveryId: resultRef.current?.id }
      );
      if (search !== searches.current) {
        return;
      }
      show(data);
      // What was read belongs to the apps of the search before
      setDetails({});
      setChecks(undefined);
      for (const app of data.apps.filter(isReadable)) {
        void read(data.id, app.id);
      }
      void runChecks(data.id);
    } catch {
      if (search === searches.current) {
        setFailed(true);
      }
    } finally {
      if (search === searches.current) {
        setLooking(false);
      }
    }
  }, [read, runChecks]);

  useEffect(() => {
    void look();
  }, [look]);

  /** Tries a typed key or password. Answers with what went wrong. */
  const open = async (
    appId: string,
    login: TypedLogin
  ): Promise<string | undefined> => {
    setOpening((count) => count + 1);
    const problem = result && (await read(result.id, appId, login));
    setOpening((count) => count - 1);
    if (!problem) {
      return undefined;
    }
    if (isExpired(problem)) {
      // The search was forgotten while the page stood open
      void look();
    }
    return messageOf(problem);
  };

  /** Looks at one more address, and keeps it for the next searches */
  const addAddress = async (
    address: string
  ): Promise<{ found: string[]; problem?: string }> => {
    try {
      const { data } = await axios.post<DiscoveryResult>(`${STACK_API}/probe`, {
        address,
      });
      if (data.apps.length > 0) {
        typed.current = [...new Set([...typed.current, address])];
        await look();
      }
      return { found: data.apps.map((app) => app.name) };
    } catch (e) {
      return { found: [], problem: messageOf(e) };
    }
  };

  return {
    result,
    looking,
    failed,
    details,
    checks,
    checksFailed,
    checking,
    opening: opening > 0,
    look,
    retryChecks: () => result && runChecks(result.id),
    retryApp: (appId: string) => result && void read(result.id, appId),
    open,
    addAddress,
    messageOf,
  };
};

export default useStack;
