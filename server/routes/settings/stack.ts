import DockerAPI from '@server/api/docker';
import { STACK_APPS, stackApp } from '@server/lib/stack/apps';
import type { StackChecksInput } from '@server/lib/stack/checks';
import { runStackChecks, savedArrConnections } from '@server/lib/stack/checks';
import type { DiscoveryOptions } from '@server/lib/stack/discovery';
import { discoverStack, getDiscoveredApp } from '@server/lib/stack/discovery';
import {
  ArrReadError,
  inspectArr,
  inspectProwlarr,
} from '@server/lib/stack/inspect';
import {
  getDefaultGateway,
  isInContainer,
  parseAddress,
} from '@server/lib/stack/network';
import { probeServarrWithKey } from '@server/lib/stack/probe';
import logger from '@server/logger';
import { Router } from 'express';

/**
 * "Connect your stack": finding the apps of a media stack, reading how they
 * are set up and checking the recommended settings. Every route here only
 * reads; nothing is changed in any app. Admin only, like all of /settings.
 */

export interface StackRouteOptions {
  /** Where discovery looks. The defaults are right outside of tests. */
  discovery?: Pick<
    DiscoveryOptions,
    'catalog' | 'lookup' | 'gateway' | 'docker' | 'hosts' | 'timeout'
  >;
}

const trimmed = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** An http or https address with no user name or password in it, or nothing */
const serviceUrl = (value: unknown): string | undefined => {
  const input = trimmed(value);
  const address = input ? parseAddress(input) : null;
  if (!address) {
    return undefined;
  }
  const port = address.port ? `:${address.port}` : '';
  const host = address.host.includes(':') ? `[${address.host}]` : address.host;
  return `${address.protocol}://${host}${port}${address.basePath}`;
};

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

    return res.status(200).json({
      docker:
        socket === 'ok'
          ? 'available'
          : socket === 'no_permission'
            ? 'no_permission'
            : 'not_mounted',
      inContainer,
      gateway: inContainer ? ((await getDefaultGateway()) ?? null) : null,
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
      return next({
        status: 404,
        message: 'That search has expired. Look for your apps again.',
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
   * Runs the checks behind the recommended list. The saved arrs are always
   * checked; NZBGet, Cleanuparr and Prowlarr when their address and login
   * are in the body. Those logins are used for this run only and not saved.
   */
  stackRoutes.post('/checks', async (req, res, next) => {
    const input: StackChecksInput = {};
    const body = req.body ?? {};

    if (body.nzbget) {
      const url = serviceUrl(body.nzbget.url);
      if (!url || typeof body.nzbget.password !== 'string') {
        return next({
          status: 400,
          message: 'NZBGet needs its address, user name and password.',
        });
      }
      input.nzbget = {
        url,
        username: trimmed(body.nzbget.username) ?? '',
        password: body.nzbget.password,
      };
    }

    if (body.cleanuparr) {
      const url = serviceUrl(body.cleanuparr.url);
      if (!url) {
        return next({ status: 400, message: 'Cleanuparr needs its address.' });
      }
      input.cleanuparr = { url, apiKey: trimmed(body.cleanuparr.apiKey) };
    }

    if (body.prowlarr) {
      // Either an address and key, or a Prowlarr a discovery found
      const discoveryId = trimmed(body.prowlarr.discoveryId);
      const appId = trimmed(body.prowlarr.appId);
      const discovered =
        discoveryId && appId ? getDiscoveredApp(discoveryId, appId) : undefined;
      const url =
        discovered?.kind === 'prowlarr'
          ? discovered.url
          : serviceUrl(body.prowlarr.url);
      const apiKey =
        trimmed(body.prowlarr.apiKey) ??
        (discovered?.kind === 'prowlarr' ? discovered.apiKey : undefined);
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

  return stackRoutes;
};

export default createStackRoutes();
