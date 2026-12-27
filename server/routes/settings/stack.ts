import DockerAPI from '@server/api/docker';
import NzbgetAPI, { NzbgetError } from '@server/api/nzbget';
import type {
  StackApplyItem,
  StackApplyOptions,
} from '@server/lib/stack/apply';
import {
  StackRequestError,
  connectionOf,
  getStackApplyRun,
  startStackApply,
} from '@server/lib/stack/apply';
import { STACK_APPS, stackApp } from '@server/lib/stack/apps';
import { listStackChanges, toPublicChange } from '@server/lib/stack/changes';
import type { StackChecksInput } from '@server/lib/stack/checks';
import { runStackChecks, savedArrConnections } from '@server/lib/stack/checks';
import type { StackConnectChoices } from '@server/lib/stack/connect';
import { serviceOf } from '@server/lib/stack/connect';
import type {
  DiscoveredEntry,
  DiscoveryOptions,
} from '@server/lib/stack/discovery';
import {
  discoverStack,
  getDiscoveredApp,
  getDiscovery,
} from '@server/lib/stack/discovery';
import {
  checkStackHealth,
  fixStackHealth,
  getStackHealth,
} from '@server/lib/stack/health';
import {
  ArrReadError,
  inspectArr,
  inspectProwlarr,
} from '@server/lib/stack/inspect';
import { getInstallTarget } from '@server/lib/stack/installTarget';
import {
  cleanServiceUrl,
  getDefaultGateway,
  isInContainer,
  parseAddress,
} from '@server/lib/stack/network';
import { officialExtensions } from '@server/lib/stack/nzbgetExtensions';
import { probeServarrWithKey } from '@server/lib/stack/probe';
import type { StackUndoOptions } from '@server/lib/stack/undo';
import { undoStackChange } from '@server/lib/stack/undo';
import logger from '@server/logger';
import type { InstallRouteOptions } from '@server/routes/settings/stackInstall';
import { createInstallRoutes } from '@server/routes/settings/stackInstall';
import type { NextFunction } from 'express';
import { Router } from 'express';

/**
 * "Connect your stack": finding the apps of a media stack, reading how they
 * are set up, checking the recommended settings, and turning on what the
 * admin ticked. Only `/apply`, `/health/fix` and `/changes/:changeId/undo`
 * change anything in an app.
 * Admin only, like all of /settings.
 */

export interface StackRouteOptions {
  /** Where discovery looks. The defaults are right outside of tests. */
  discovery?: Pick<
    DiscoveryOptions,
    'catalog' | 'lookup' | 'gateway' | 'docker' | 'hosts' | 'timeout'
  >;
  /** NZBGet's official extension list, and how long its restart may take */
  apply?: StackApplyOptions;
  undo?: StackUndoOptions;
  install?: InstallRouteOptions;
}

const EXPIRED = 'That search has expired. Look for your apps again.';

const trimmed = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const addressList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean)
        // A handful is plenty for something typed by hand
        .slice(0, 10)
    : [];

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** What the checks need to know of the apps a discovery found */
const checksFor = (entries: DiscoveredEntry[]): StackChecksInput => {
  const arrs = entries.filter((entry) => !!serviceOf(entry.app.kind));
  const prowlarrs = entries.filter((entry) => entry.app.kind === 'prowlarr');
  const prowlarr =
    prowlarrs.find((entry) => !!entry.app.apiKey) ?? prowlarrs[0];

  return {
    arrs: arrs
      .filter((entry) => !!entry.app.apiKey)
      .map((entry) => ({ ...connectionOf(entry), appId: entry.id })),
    unreadArrs: arrs
      .filter((entry) => !entry.app.apiKey)
      .map((entry) => ({ kind: entry.app.kind })),
    nzbgets: entries
      .filter((entry) => entry.app.kind === 'nzbget')
      .map((entry) => ({
        url: entry.app.url,
        name: entry.name,
        appId: entry.id,
        addresses: entry.app.addresses,
        login: entry.app.login,
      })),
    prowlarr: prowlarr && {
      url: prowlarr.app.url,
      apiKey: prowlarr.app.apiKey,
      name: prowlarr.name,
      appId: prowlarr.id,
      addresses: prowlarr.app.addresses,
    },
  };
};

/** One entry of the list the button sends */
const applyItem = (value: unknown): StackApplyItem => {
  const item = (value ?? {}) as Record<string, unknown>;
  const address = (given: unknown): string | undefined => {
    const url = cleanServiceUrl(given);
    if (trimmed(given) && !url) {
      throw new StackRequestError(400, 'That is not an address.');
    }
    return url;
  };

  return {
    kind: item.kind as StackApplyItem['kind'],
    appId: trimmed(item.appId),
    targetId: trimmed(item.targetId),
    choices:
      typeof item.choices === 'object' && item.choices !== null
        ? (item.choices as StackConnectChoices)
        : undefined,
    appUrl: address(item.appUrl),
    prowlarrUrl: address(item.prowlarrUrl),
  };
};

export const createStackRoutes = (options: StackRouteOptions = {}): Router => {
  const stackRoutes = Router();
  const catalog = options.discovery?.catalog ?? STACK_APPS;

  // One search at a time: a second one waits for the first to finish
  let searching: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(search: () => Promise<T>): Promise<T> => {
    const result = searching.then(search, search);
    searching = result.catch(() => undefined);
    return result;
  };

  /**
   * What discovery can use here, and what it will look for. Runs nothing.
   */
  stackRoutes.get('/environment', async (_req, res) => {
    const docker =
      options.discovery?.docker === undefined
        ? new DockerAPI()
        : options.discovery.docker;
    const socket = docker ? (await docker.socketState()).state : 'missing';
    const inContainer = await isInContainer();
    const target = await (options.install?.target ?? getInstallTarget)();

    return res.status(200).json({
      docker:
        socket === 'ok'
          ? 'available'
          : socket === 'no_permission'
            ? 'no_permission'
            : 'not_mounted',
      inContainer,
      gateway: inContainer ? ((await getDefaultGateway()) ?? null) : null,
      // Null: there is no line to paste here, so nothing can be installed
      install: target ? { platform: target.platform } : null,
      connected: savedArrConnections().map((connection) => ({
        kind: connection.kind,
        name: connection.name,
        url: connection.url,
      })),
      looksFor: catalog.map((app) => ({
        kind: app.kind,
        label: app.label,
        port: app.port,
        names: app.names,
      })),
    });
  });

  /**
   * Looks for the apps. Keys that are found stay on the server: the answer
   * says a key was found and shows its last four characters.
   */
  stackRoutes.post('/discover', async (req, res, next) => {
    try {
      const result = await oneAtATime(() =>
        discoverStack({
          ...options.discovery,
          addresses: addressList(req.body?.addresses),
          requestHost: req.hostname,
          previousId: trimmed(req.body?.discoveryId),
        })
      );

      return res.status(200).json(result);
    } catch (e) {
      logger.error('Stack discovery failed', {
        label: 'Stack',
        errorMessage: errorMessage(e),
      });
      return next({ status: 500, message: 'Failed to look for apps.' });
    }
  });

  /**
   * Checks one address the admin typed
   */
  stackRoutes.post('/probe', async (req, res, next) => {
    const address = trimmed(req.body?.address);
    if (!address || !parseAddress(address)) {
      return next({
        status: 400,
        message:
          'Enter an address such as sonarr:8989 or http://192.168.1.10:8989.',
      });
    }

    try {
      const result = await oneAtATime(() =>
        discoverStack({
          ...options.discovery,
          addresses: [address],
          typedOnly: true,
        })
      );

      return res.status(200).json(result);
    } catch (e) {
      logger.error('Checking a typed address failed', {
        label: 'Stack',
        errorMessage: errorMessage(e),
      });
      return next({ status: 500, message: 'Failed to check that address.' });
    }
  });

  /**
   * The connection test of the flow: reads an app a discovery found and
   * answers with its folders, profiles, download clients and the defaults
   * Allseerr would pick. With `apiKey`, checks a key the admin pasted first.
   */
  stackRoutes.post('/inspect', async (req, res, next) => {
    const discoveryId = trimmed(req.body?.discoveryId);
    const appId = trimmed(req.body?.appId);
    const pastedKey = trimmed(req.body?.apiKey);
    const app =
      discoveryId && appId ? getDiscoveredApp(discoveryId, appId) : undefined;

    if (!app) {
      return next({ status: 404, message: EXPIRED });
    }
    if (app.family === 'nzbget') {
      if (typeof req.body?.password !== 'string' || !req.body.password) {
        return next({
          status: 400,
          message: `${app.label} needs its password.`,
        });
      }
      const login = {
        username: trimmed(req.body.username) ?? '',
        password: req.body.password,
      };
      try {
        app.version = await new NzbgetAPI({
          url: app.url,
          addresses: app.addresses,
          ...login,
        }).getVersion();
      } catch (e) {
        return next(
          e instanceof NzbgetError && e.reason === 'unauthorized'
            ? {
                status: 400,
                message: `${app.label} did not accept that password.`,
              }
            : { status: 502, message: `${app.label} did not answer.` }
        );
      }
      // Kept with the discovery, on the server, for the checks and extras
      app.login = login;
      app.access = 'key_found';
      return res.status(200).json({
        kind: app.kind,
        appName: app.label,
        version: app.version,
      });
    }
    if (app.family !== 'servarr') {
      return next({
        status: 400,
        message: `${app.label} is not read by this step.`,
      });
    }

    if (pastedKey) {
      const answer = await probeServarrWithKey(app.url, pastedKey, {
        catalog,
        timeout: options.discovery?.timeout,
        addresses: app.addresses,
      });
      if (!answer) {
        return next({
          status: 400,
          message: `${app.label} did not accept that API key.`,
        });
      }
      // Kept with the discovery, on the server, for the connect step
      app.apiKey = pastedKey;
      app.keyTyped = true;
      app.access = 'key_found';
      app.kind = answer.kind;
      app.label = answer.label;
      app.apiVersion = answer.apiVersion;
      app.version = answer.version ?? app.version;
      app.instanceName = answer.instanceName ?? app.instanceName;
    }

    if (!app.apiKey) {
      return next({
        status: 400,
        message: `${app.label} needs its API key.`,
      });
    }

    try {
      const connection = {
        kind: app.kind,
        url: app.url,
        apiKey: app.apiKey,
        apiVersion:
          app.apiVersion ?? stackApp(app.kind, catalog)?.apiVersion ?? 'v3',
        addresses: app.addresses,
      };
      const inspection =
        app.kind === 'prowlarr'
          ? await inspectProwlarr(connection, options.discovery?.timeout)
          : await inspectArr(connection, options.discovery?.timeout);

      return res.status(200).json(inspection);
    } catch (e) {
      if (e instanceof ArrReadError && e.reason === 'unauthorized') {
        return next({
          status: 400,
          message: `${app.label} did not accept its API key.`,
        });
      }
      logger.warn('An app could not be read', {
        label: 'Stack',
        app: app.label,
        errorMessage: errorMessage(e),
      });
      return next({
        status: 502,
        message: `${app.label} did not answer.`,
      });
    }
  });

  /**
   * Runs the checks behind the recommended list. With `discoveryId`, for
   * every app that search found, connected or not. Without it for the saved
   * arrs, and for NZBGet, Cleanuparr and Prowlarr when their address and
   * login are in the body. Those are used for this run only and not saved.
   */
  stackRoutes.post('/checks', async (req, res, next) => {
    const body = req.body ?? {};
    const discoveryId = trimmed(body.discoveryId);
    const found = discoveryId ? getDiscovery(discoveryId) : undefined;
    if (discoveryId && !found) {
      return next({ status: 404, message: EXPIRED });
    }
    const input: StackChecksInput = {
      ...(found ? checksFor([...found.values()]) : {}),
      extensionList: options.apply?.extensionList ?? officialExtensions,
    };

    if (body.nzbget) {
      const url = cleanServiceUrl(body.nzbget.url);
      if (!url || typeof body.nzbget.password !== 'string') {
        return next({
          status: 400,
          message: 'NZBGet needs its address, user name and password.',
        });
      }
      input.nzbgets = [
        {
          url,
          login: {
            username: trimmed(body.nzbget.username) ?? '',
            password: body.nzbget.password,
          },
        },
      ];
    }

    if (body.cleanuparr) {
      const url = cleanServiceUrl(body.cleanuparr.url);
      if (!url) {
        return next({ status: 400, message: 'Cleanuparr needs its address.' });
      }
      input.cleanuparr = { url, apiKey: trimmed(body.cleanuparr.apiKey) };
    }

    if (body.prowlarr) {
      const url = cleanServiceUrl(body.prowlarr.url);
      const apiKey = trimmed(body.prowlarr.apiKey);
      if (!url || !apiKey) {
        return next({
          status: 400,
          message: 'Prowlarr needs its address and API key.',
        });
      }
      input.prowlarr = { url, apiKey };
    }

    try {
      return res.status(200).json(await runStackChecks(input));
    } catch (e) {
      logger.error('The stack checks failed', {
        label: 'Stack',
        errorMessage: errorMessage(e),
      });
      return next({ status: 500, message: 'Failed to run the checks.' });
    }
  });

  const requestError = (e: unknown, next: NextFunction, message: string) => {
    if (e instanceof StackRequestError) {
      return next({ status: e.status, message: e.message });
    }
    logger.error(message, { label: 'Stack', errorMessage: errorMessage(e) });
    return next({ status: 500, message });
  };

  /**
   * How the last run went, or how far the one that is going on has come
   */
  stackRoutes.get('/apply', (_req, res) =>
    res.status(200).json(getStackApplyRun() ?? { running: false, steps: [] })
  );

  /**
   * Does what the admin ticked, in the background: connects apps, links them
   * to Prowlarr and turns on extras. Nothing else is changed.
   */
  stackRoutes.post('/apply', (req, res, next) => {
    try {
      const { items } = req.body ?? {};
      const run = startStackApply(
        trimmed(req.body?.discoveryId) ?? '',
        Array.isArray(items) ? items.map(applyItem) : [],
        req.user && { id: req.user.id, name: req.user.displayName },
        options.apply
      );
      return res.status(202).json(run);
    } catch (e) {
      return requestError(e, next, 'Failed to start.');
    }
  });

  /**
   * Everything this flow changed, newest first
   */
  stackRoutes.get('/changes', async (_req, res, next) => {
    try {
      const changes = await listStackChanges();
      return res.status(200).json({ changes: changes.map(toPublicChange) });
    } catch (e) {
      return requestError(e, next, 'Failed to read what was changed.');
    }
  });

  /**
   * Puts one change back. The login is only needed for an app that is not
   * saved in Allseerr, an hour after the change or later.
   */
  stackRoutes.post<{ changeId: string }>(
    '/changes/:changeId/undo',
    async (req, res, next) => {
      try {
        const outcome = await undoStackChange(
          req.params.changeId,
          {
            apiKey: trimmed(req.body?.apiKey),
            username: trimmed(req.body?.username),
            password:
              typeof req.body?.password === 'string' && req.body.password
                ? req.body.password
                : undefined,
          },
          options.undo
        );
        return res.status(200).json(outcome);
      } catch (e) {
        return requestError(e, next, 'Failed to undo that change.');
      }
    }
  );

  /**
   * How every connected app was doing at the last check. Checks them first
   * when there has not been one since the start.
   */
  stackRoutes.get('/health', async (_req, res, next) => {
    try {
      const health = getStackHealth();
      return res
        .status(200)
        .json(health.checkedAt ? health : await checkStackHealth());
    } catch (e) {
      return requestError(e, next, 'Failed to check your apps.');
    }
  });

  /** Checks every connected app now */
  stackRoutes.post('/health', async (_req, res, next) => {
    try {
      return res.status(200).json(await checkStackHealth());
    } catch (e) {
      return requestError(e, next, 'Failed to check your apps.');
    }
  });

  /**
   * Turns on what a problem offers a fix for, then checks again. What was
   * changed is in the list of changes, with its Undo.
   */
  stackRoutes.post('/health/fix', async (req, res, next) => {
    try {
      const outcome = await fixStackHealth(
        trimmed(req.body?.appId) ?? '',
        req.body?.fix,
        req.user && { id: req.user.id, name: req.user.displayName }
      );
      if (!outcome) {
        return next({ status: 404, message: 'That app is not connected.' });
      }
      return res.status(200).json({
        state: outcome.state,
        reason: outcome.reason,
        detail: outcome.detail,
        health: await checkStackHealth(),
      });
    } catch (e) {
      return requestError(e, next, 'Failed to turn that on.');
    }
  });

  stackRoutes.use(
    '/install',
    createInstallRoutes(options.install ?? {}, applyItem)
  );

  return stackRoutes;
};

export default createStackRoutes();
