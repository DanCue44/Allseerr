import type { StackApplyItem } from '@server/lib/stack/apply';
import { StackRequestError } from '@server/lib/stack/apply';
import type { InstallKind } from '@server/lib/stack/catalog';
import { isInstallKind } from '@server/lib/stack/catalog';
import { getDiscovery } from '@server/lib/stack/discovery';
import type {
  InstallAppChoice,
  InstallChoices,
} from '@server/lib/stack/installPlan';
import {
  isServerPort,
  loginProblem,
  planInstall,
} from '@server/lib/stack/installPlan';
import type { InstallLogin } from '@server/lib/stack/installRun';
import {
  dropInstallRun,
  getInstallRun,
  giveInstallLogin,
  readableScript,
  startInstallRun,
  toPublicInstallRun,
} from '@server/lib/stack/installRun';
import type { InstallTarget } from '@server/lib/stack/installTarget';
import {
  findTakenPorts,
  getInstallTarget,
} from '@server/lib/stack/installTarget';
import logger from '@server/logger';
import type { NextFunction } from 'express';
import { Router } from 'express';

/**
 * "Install my stack": what would be created, the line to paste, and how far
 * the installer has come. Nothing here creates anything on the server: it
 * writes a script that the admin starts there. Admin only, like all of
 * /settings.
 */

export interface InstallRouteOptions {
  /** The defaults are right outside of tests */
  target?: () => Promise<InstallTarget | undefined>;
  takenPorts?: typeof findTakenPorts;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

const choicesOf = (
  body: Record<string, unknown>,
  target: InstallTarget
): InstallChoices => {
  const kinds: unknown[] = Array.isArray(body.apps) ? body.apps : [];
  if (!kinds.every(isInstallKind)) {
    throw new StackRequestError(400, 'Allseerr cannot install that app.');
  }

  const changes: Partial<Record<InstallKind, InstallAppChoice>> = {};
  for (const [kind, value] of Object.entries(body.changes ?? {})) {
    if (!isInstallKind(kind) || typeof value !== 'object' || !value) {
      throw new StackRequestError(400, 'Allseerr cannot install that app.');
    }
    const { name, port, folder } = value as Record<string, unknown>;
    changes[kind] = {
      name: text(name),
      port: typeof port === 'number' ? port : undefined,
      folder: text(folder),
    };
  }

  return {
    platform:
      body.platform === 'unraid' || body.platform === 'docker'
        ? body.platform
        : target.platform,
    apps: [...new Set(kinds)],
    mediaFolder: text(body.mediaFolder),
    stackFolder: text(body.stackFolder),
    changes,
  };
};

const loginOf = (body: Record<string, unknown>): InstallLogin => {
  const username = text(body.username) ?? '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (loginProblem({ username, password })) {
    throw new StackRequestError(
      400,
      'The new apps cannot use that user name or password.'
    );
  }
  return { username, password };
};

const requestError = (e: unknown, next: NextFunction, message: string) => {
  if (e instanceof StackRequestError) {
    return next({ status: e.status, message: e.message });
  }
  logger.error(message, {
    label: 'Stack',
    errorMessage: e instanceof Error ? e.message : String(e),
  });
  return next({ status: 500, message });
};

export const createInstallRoutes = (
  options: InstallRouteOptions,
  /** Reads one entry of the list the button of the one screen sends */
  applyItem: (value: unknown) => StackApplyItem
): Router => {
  const installRoutes = Router();
  const takenPorts = options.takenPorts ?? findTakenPorts;

  const findTarget = async (): Promise<InstallTarget> => {
    const target = await (options.target ?? getInstallTarget)();
    if (!target) {
      throw new StackRequestError(
        409,
        'Allseerr does not run in a container it knows the name of.'
      );
    }
    return target;
  };

  /** What the choices come down to, with the ports that are free right now */
  const plan = async (body: Record<string, unknown>) => {
    const target = await findTarget();
    const choices = choicesOf(body, target);
    const typed = Object.values(choices.changes ?? {}).flatMap(({ port }) =>
      isServerPort(port) ? [port] : []
    );
    const planOptions = {
      takenPorts:
        choices.apps.length > 0
          ? await takenPorts(choices.apps, typed)
          : new Set<number>(),
      timezone:
        process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    return { target, choices, planOptions };
  };

  /**
   * The complete list for what is picked. Creates nothing.
   */
  installRoutes.post('/plan', async (req, res, next) => {
    try {
      const { choices, planOptions } = await plan(req.body ?? {});
      return res.status(200).json(planInstall(choices, planOptions));
    } catch (e) {
      return requestError(e, next, 'Failed to put the list together.');
    }
  });

  /**
   * How far the install has come, or how the last one ended
   */
  installRoutes.get('/', async (_req, res, next) => {
    try {
      return res.status(200).json(toPublicInstallRun(await getInstallRun()));
    } catch (e) {
      return requestError(e, next, 'Failed to read how far the install is.');
    }
  });

  /**
   * Writes the installer and answers with the line that starts it
   */
  installRoutes.post('/', async (req, res, next) => {
    try {
      const body = req.body ?? {};
      const { target, choices, planOptions } = await plan(body);
      const found = getDiscovery(text(body.discoveryId) ?? '');
      const run = await startInstallRun(target, choices, {
        ...planOptions,
        by: req.user && { id: req.user.id, name: req.user.displayName },
        // Left out for a new line after a stop
        login:
          body.username === undefined && body.password === undefined
            ? undefined
            : loginOf(body),
        existing: found && {
          entries: [...found.values()],
          items: Array.isArray(body.items) ? body.items.map(applyItem) : [],
        },
      });
      return res.status(201).json(toPublicInstallRun(run));
    } catch (e) {
      return requestError(e, next, 'Failed to write the installer.');
    }
  });

  /**
   * Takes back a line nobody started, or puts away how an install ended
   */
  installRoutes.delete('/', async (_req, res, next) => {
    try {
      await dropInstallRun();
      return res.status(204).send();
    } catch (e) {
      return requestError(e, next, 'Failed to take the installer back.');
    }
  });

  /**
   * The script to read before starting it, with dots for the API keys
   */
  installRoutes.get('/script', async (_req, res, next) => {
    try {
      const script = await readableScript();
      return script
        ? res.status(200).json({ script })
        : next({ status: 404, message: 'There is no installer right now.' });
    } catch (e) {
      return requestError(e, next, 'Failed to read the installer.');
    }
  });

  /**
   * The login for the new apps, again, after Allseerr was restarted
   */
  installRoutes.post('/login', async (req, res, next) => {
    try {
      const run = await giveInstallLogin(loginOf(req.body ?? {}));
      return res.status(200).json(toPublicInstallRun(run));
    } catch (e) {
      return requestError(e, next, 'Failed to go on with the install.');
    }
  });

  return installRoutes;
};
