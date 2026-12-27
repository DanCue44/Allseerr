import type { User } from '@server/entity/User';
import { sanitizeNoBookEndsDeviceLabel } from '@server/utils/nobookendsDeviceLabel';
import { randomBytes, randomInt } from 'node:crypto';

/**
 * Signing an app in with a short code: the app asks for a code and shows it,
 * the person enters it on the /link page of this Allseerr on any device, and
 * the app gets its sign in the next time it asks. Codes are only kept in
 * memory, as they work for a few minutes and once.
 */

/** The apps that can sign in with a code */
export const LINK_APPS = { nobookends: 'NoBookEnds' } as const;

export type LinkApp = keyof typeof LINK_APPS;

export const isLinkApp = (app: unknown): app is LinkApp =>
  typeof app === 'string' && Object.hasOwn(LINK_APPS, app);

export const LINK_LIFETIME_MS = 15 * 60 * 1000;

/** How often the app may ask whether the code was entered */
export const LINK_INTERVAL_SECONDS = 3;

// Enough for any server, and keeps a flood of codes from filling the memory
// or making a guess likely
export const MAX_LINKS = 200;

// Wrong codes one user may enter before waiting
export const MAX_WRONG_CODES = 10;

// No letters or digits that are easily read as another one
const CODE_CHARACTERS = '2346789ABCDEFGHJKMNPQRTUVWXYZ';
const CODE_LENGTH = 4;

interface DeviceLink {
  code: string;
  secret: string;
  app: LinkApp;
  device: string | null;
  allseerrUrl: string;
  createdAt: number;
  /** Undefined while nobody answered, null when it was turned down */
  userId?: number | null;
}

const links = new Map<string, DeviceLink>();
const wrongCodes = new Map<number, number[]>();

const removeExpired = (now: number) => {
  for (const [code, link] of links) {
    if (now - link.createdAt >= LINK_LIFETIME_MS) {
      links.delete(code);
    }
  }
};

const newCode = (): string =>
  Array.from(
    { length: CODE_LENGTH },
    () => CODE_CHARACTERS[randomInt(CODE_CHARACTERS.length)]
  ).join('');

/** A code as people type it: any case, with spaces or dashes */
export const cleanLinkCode = (code: unknown): string =>
  typeof code === 'string'
    ? code
        .slice(0, 20)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
    : '';

/** Makes a code for an app on a device. Null when too many are waiting. */
export const createDeviceLink = (
  params: { app: LinkApp; device?: unknown; allseerrUrl: string },
  now: number = Date.now()
): { code: string; secret: string } | null => {
  removeExpired(now);

  if (links.size >= MAX_LINKS) {
    return null;
  }

  let code = newCode();

  while (links.has(code)) {
    code = newCode();
  }

  const secret = randomBytes(32).toString('hex');

  links.set(code, {
    code,
    secret,
    app: params.app,
    device: sanitizeNoBookEndsDeviceLabel(params.device),
    allseerrUrl: params.allseerrUrl,
    createdAt: now,
  });

  return { code, secret };
};

/** Whether a user entered too many wrong codes lately */
export const isLinkGuessing = (
  userId: number,
  now: number = Date.now()
): boolean => {
  const recent = (wrongCodes.get(userId) ?? []).filter(
    (at) => now - at < LINK_LIFETIME_MS
  );

  if (recent.length > 0) {
    wrongCodes.set(userId, recent);
  } else {
    wrongCodes.delete(userId);
  }

  return recent.length >= MAX_WRONG_CODES;
};

/** The link waiting with a code. A code nobody waits with counts as wrong. */
const findOpen = (
  code: unknown,
  user: User,
  now: number
): DeviceLink | undefined => {
  removeExpired(now);

  const link = links.get(cleanLinkCode(code));

  if (!link || link.userId !== undefined) {
    wrongCodes.set(user.id, [...(wrongCodes.get(user.id) ?? []), now]);
    return undefined;
  }

  return link;
};

/**
 * What is asking with a code, for the person to check before they allow it.
 * Null when no app is waiting with it.
 */
export const describeDeviceLink = (
  code: unknown,
  user: User,
  now: number = Date.now()
): { code: string; app: string; device: string | null } | null => {
  const link = findOpen(code, user, now);

  if (!link) {
    return null;
  }

  return { code: link.code, app: LINK_APPS[link.app], device: link.device };
};

/** Lets the app with this code sign in as the user, or turns it down */
export const answerDeviceLink = (
  code: unknown,
  user: User,
  allow: boolean,
  now: number = Date.now()
): boolean => {
  const link = findOpen(code, user, now);

  if (!link) {
    return false;
  }

  link.userId = allow ? user.id : null;
  return true;
};

export type DeviceLinkState =
  | { status: 'pending' | 'denied' | 'expired' }
  | {
      status: 'approved';
      userId: number;
      app: LinkApp;
      device: string | null;
      allseerrUrl: string;
    };

/** Where a code stands. Once there is an answer it can only be read once. */
export const takeDeviceLink = (
  secret: unknown,
  now: number = Date.now()
): DeviceLinkState => {
  removeExpired(now);

  const link =
    typeof secret === 'string'
      ? [...links.values()].find((entry) => entry.secret === secret)
      : undefined;

  if (!link) {
    return { status: 'expired' };
  }
  if (link.userId === undefined) {
    return { status: 'pending' };
  }

  links.delete(link.code);

  if (link.userId === null) {
    return { status: 'denied' };
  }

  return {
    status: 'approved',
    userId: link.userId,
    app: link.app,
    device: link.device,
    allseerrUrl: link.allseerrUrl,
  };
};

// Lets tests start each case with no codes
export const resetDeviceLinks = (): void => {
  links.clear();
  wrongCodes.clear();
};
