import { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import {
  LINK_INTERVAL_SECONDS,
  LINK_LIFETIME_MS,
  answerDeviceLink,
  createDeviceLink,
  describeDeviceLink,
  isLinkApp,
  isLinkGuessing,
  takeDeviceLink,
} from '@server/lib/deviceLink';
import { getNoBookEndsConnectTarget } from '@server/lib/nobookends';
import { connectNoBookEndsDevice } from '@server/lib/nobookendsDevices';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';

const deviceLinkRoutes = Router();

const limit = (max: number) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: 'Too many tries. Try again in a minute.' },
  });

const GUESSING = {
  status: 429,
  message: 'Too many wrong codes. Try again in a few minutes.',
};

const NOT_FOUND = {
  status: 404,
  message: 'No app is waiting with this code. Check it, or get a new one.',
};

/** An app asks for a code to show. Needs no sign in. */
deviceLinkRoutes.post<
  never,
  unknown,
  { app?: unknown; device?: unknown } | undefined
>('/', limit(10), (req, res, next) => {
  const app = req.body?.app;

  if (!isLinkApp(app)) {
    return next({ status: 400, message: 'Unknown app.' });
  }

  // Checked first, so nobody enters a code for an app that cannot connect
  const target = getNoBookEndsConnectTarget({
    protocol: req.protocol,
    hostname: req.hostname,
    host: req.get('host'),
  });

  if (target.error) {
    return res
      .status(409)
      .json({ error: target.error, message: target.message });
  }

  const link = createDeviceLink({
    app,
    device: req.body?.device,
    allseerrUrl: target.allseerrUrl,
  });

  if (!link) {
    return next({
      status: 429,
      message: 'Too many codes are waiting. Try again in a few minutes.',
    });
  }

  return res.status(201).json({
    ...link,
    linkUrl: `${target.allseerrUrl}/link`,
    expiresIn: LINK_LIFETIME_MS / 1000,
    interval: LINK_INTERVAL_SECONDS,
  });
});

/** The app asks whether its code was entered. Needs no sign in. */
deviceLinkRoutes.post<never, unknown, { secret?: unknown } | undefined>(
  '/poll',
  limit(120),
  async (req, res, next) => {
    const link = takeDeviceLink(req.body?.secret);

    if (link.status === 'expired') {
      return next({ status: 404, message: 'This code expired.' });
    }
    if (link.status !== 'approved') {
      return res.status(200).json({ status: link.status });
    }

    try {
      const user = await getRepository(User).findOne({
        where: { id: link.userId },
      });

      if (!user) {
        return res.status(200).json({ status: 'denied' });
      }

      const { appUrl } = await connectNoBookEndsDevice(
        user,
        link.allseerrUrl,
        link.device
      );

      return res.status(200).json({ status: 'approved', appUrl });
    } catch (e) {
      logger.error('Failed to sign an app in with a code', {
        label: 'API',
        app: link.app,
        errorMessage: e.message,
      });
      return next({ status: 500, message: 'Unable to sign in.' });
    }
  }
);

/** What is asking with a code, shown before the person allows it */
deviceLinkRoutes.get<{ code: string }>(
  '/:code',
  isAuthenticated(),
  (req, res, next) => {
    if (!req.user) {
      return next({ status: 403, message: 'Not signed in.' });
    }
    if (isLinkGuessing(req.user.id)) {
      return next(GUESSING);
    }

    const link = describeDeviceLink(req.params.code, req.user);

    return link ? res.status(200).json(link) : next(NOT_FOUND);
  }
);

/** Signs the app in as the signed in user, or turns it down */
deviceLinkRoutes.post<
  { code: string },
  unknown,
  { allow?: unknown } | undefined
>('/:code', isAuthenticated(), (req, res, next) => {
  const allow = req.body?.allow;

  if (!req.user) {
    return next({ status: 403, message: 'Not signed in.' });
  }
  if (typeof allow !== 'boolean') {
    return next({ status: 400, message: 'Say whether to allow the app.' });
  }
  if (isLinkGuessing(req.user.id)) {
    return next(GUESSING);
  }
  if (!answerDeviceLink(req.params.code, req.user, allow)) {
    return next(NOT_FOUND);
  }

  logger.info(allow ? 'App allowed with a code' : 'App turned down by code', {
    label: 'API',
    userId: req.user.id,
  });

  return res.status(204).send();
});

export default deviceLinkRoutes;
