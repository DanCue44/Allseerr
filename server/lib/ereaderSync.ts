import type { NoBookEndsSyncEreaderLogin } from '@server/api/nobookendsSync';
import NoBookEndsSyncAPI, {
  getNoBookEndsSyncReason,
} from '@server/api/nobookendsSync';
import type { User } from '@server/entity/User';
import type { EreaderLogin } from '@server/interfaces/api/userAccessInterfaces';
import {
  getNoBookEndsSyncPublicUrl,
  getNoBookEndsSyncServiceUrl,
} from '@server/lib/nobookendsSync';
import {
  ReadingAppError,
  audiobookshelfKeyOf,
} from '@server/lib/userAccess/readingApps';
import logger from '@server/logger';
import { isAxiosError } from 'axios';

/**
 * An e-reader with KOReader or CrossPoint keeps its place in step with the
 * audiobook through the NoBookEnds Sync server. People sign in there with
 * Audiobookshelf, but someone whose account Allseerr made never had a
 * password for it. So Allseerr connects the e-reader with the key it already
 * keeps for them.
 */

const CAPABILITY_TIMEOUT_MS = 3000;
const CAPABILITY_CACHE_MS = 5 * 60 * 1000;
// A server that did not answer is asked again sooner
const CAPABILITY_RETRY_MS = 30 * 1000;

let capability: { url: string; value: boolean; until: number } | null = null;

/**
 * Forgets what the Sync server said it can do, for tests
 */
export const resetEreaderSync = (): void => {
  capability = null;
};

/**
 * The address typed into the e-reader, or null while the Sync server has
 * none that works away from home
 */
export const getEreaderAddress = (): string | null => {
  const base = getNoBookEndsSyncPublicUrl();

  return base ? `${base}/kosync` : null;
};

/**
 * The address of the library an e-reader downloads books from
 */
const getEreaderLibraryAddress = (): string =>
  `${getNoBookEndsSyncPublicUrl()}/opds`;

/**
 * Whether people can connect an e-reader: the Sync server has an address
 * and its admin turned e-reader sync on
 */
export const isEreaderSyncAvailable = async (
  now: number = Date.now()
): Promise<boolean> => {
  const url = getNoBookEndsSyncServiceUrl();

  if (!url || !getEreaderAddress()) {
    return false;
  }
  if (capability?.url === url && capability.until > now) {
    return capability.value;
  }

  try {
    const value = await new NoBookEndsSyncAPI({
      url,
      timeout: CAPABILITY_TIMEOUT_MS,
    }).hasEreaderSync();
    capability = { url, value, until: now + CAPABILITY_CACHE_MS };
  } catch (e) {
    logger.debug('NoBookEnds Sync did not say whether e-readers can sync', {
      label: 'NoBookEnds Sync',
      errorMessage: (e as Error).message,
    });
    capability = { url, value: false, until: now + CAPABILITY_RETRY_MS };
  }

  return capability.value;
};

/**
 * Makes the sign in for the person's e-reader. Connecting again replaces
 * the password, so an e-reader connected before has to sign in again.
 */
export const connectEreader = async (user: User): Promise<EreaderLogin> => {
  const url = getNoBookEndsSyncServiceUrl();
  const address = getEreaderAddress();

  if (!url || !address || !(await isEreaderSyncAvailable())) {
    throw new ReadingAppError(404, 'E-readers cannot be connected here.');
  }

  try {
    const apiKey = await audiobookshelfKeyOf(user);
    const { booksPerWeek, ...login }: NoBookEndsSyncEreaderLogin =
      await new NoBookEndsSyncAPI({ url }).connectEreader(apiKey);

    logger.info('Connected an e-reader', {
      label: 'NoBookEnds Sync',
      userId: user.id,
    });

    return {
      address,
      ...login,
      ...(booksPerWeek
        ? { library: { address: getEreaderLibraryAddress(), booksPerWeek } }
        : {}),
    };
  } catch (e) {
    if (e instanceof ReadingAppError) {
      throw e;
    }
    // Never the request itself, which holds the key
    logger.warn('Failed to connect an e-reader', {
      label: 'NoBookEnds Sync',
      userId: user.id,
      status: isAxiosError(e) ? e.response?.status : undefined,
      reason: getNoBookEndsSyncReason(e),
      errorMessage: (e as Error).message,
    });
    throw new ReadingAppError(
      409,
      'The e-reader could not be connected right now. Try again later.'
    );
  }
};
