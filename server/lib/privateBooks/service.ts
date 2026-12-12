import type { AudiobookshelfAdminAPI } from '@server/api/userAccess/audiobookshelfAdmin';
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
} from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import PrivateBookAccess from '@server/entity/PrivateBookAccess';
import { User } from '@server/entity/User';
import { UserAppAccount } from '@server/entity/UserAppAccount';
import { getRequestStatusKey } from '@server/lib/bookRequests';
import { getSettings } from '@server/lib/settings';
import { getAppClient } from '@server/lib/userAccess';
import logger from '@server/logger';
import type { EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type { PrivateSource } from './rules';
import {
  absTagPermissions,
  itemTags,
  matchPrivateSubjects,
  normalizePrivateBooksSettings,
  privateTag,
  sameTagPermissions,
} from './rules';
import { allPrivateTags, getPrivateBook, visiblePrivateTags } from './state';
import { loadPrivateBooks } from './store';

const LABEL = 'Private Books';

// Requests that still count toward opening a book for their requester
const ACTIVE_REQUEST = [
  MediaRequestStatus.PENDING,
  MediaRequestStatus.APPROVED,
  MediaRequestStatus.COMPLETED,
];

export const getPrivateBooksSettings = () =>
  normalizePrivateBooksSettings(getSettings().main.privateBooks);

/** Whether subject rules need a book's subjects when it is requested */
export const hasPrivateSubjectRules = (): boolean =>
  !!getPrivateBooksSettings().subjects;

/**
 * Why a new request makes its book private, or null when it does not. Only
 * a book the server does not have yet turns private, so a book people
 * already read never disappears from them.
 */
export const privateSourceForRequest = (input: {
  media: Media;
  subjects: string[] | undefined;
  askedPrivate: boolean;
  mayAskPrivate: boolean;
}): PrivateSource | null => {
  const { media } = input;

  if (media.isPrivate) {
    return (media.privateSource as PrivateSource) ?? 'admin';
  }

  const onServer =
    media.status === MediaStatus.AVAILABLE ||
    media.status === MediaStatus.PARTIALLY_AVAILABLE ||
    media.statusAudio === MediaStatus.AVAILABLE ||
    media.statusAudio === MediaStatus.PARTIALLY_AVAILABLE;

  if (onServer) {
    return null;
  }

  if (input.askedPrivate && input.mayAskPrivate) {
    return 'requester';
  }

  return matchPrivateSubjects(input.subjects, getPrivateBooksSettings()).length
    ? 'rule'
    : null;
};

export const grantPrivateBook = async (
  mediaId: number,
  userIds: number[],
  manager?: EntityManager
): Promise<void> => {
  const repository = manager
    ? manager.getRepository(PrivateBookAccess)
    : getRepository(PrivateBookAccess);
  const existing = await repository.find({
    relations: { user: true },
    where: { media: { id: mediaId } },
  });
  const have = new Set(existing.map((row) => row.user.id));

  for (const userId of new Set(userIds)) {
    if (!have.has(userId)) {
      await repository.save(
        new PrivateBookAccess({
          media: { id: mediaId } as Media,
          user: { id: userId } as PrivateBookAccess['user'],
        })
      );
    }
  }
};

/**
 * Makes a book private or public. A book made private opens for everyone
 * who asked for it before; a public book loses its tag in Audiobookshelf.
 */
export const setBookPrivate = async (
  media: Media,
  isPrivate: boolean,
  source: PrivateSource = 'admin'
): Promise<void> => {
  const mediaRepository = getRepository(Media);

  if (isPrivate) {
    await mediaRepository.update(media.id, {
      isPrivate: true,
      privateSource: source,
    });

    const requests = await getRepository(MediaRequest).find({
      relations: { requestedBy: true },
      where: { media: { id: media.id }, status: In(ACTIVE_REQUEST) },
    });

    await grantPrivateBook(
      media.id,
      requests
        .filter((request) => request.status !== MediaRequestStatus.PENDING)
        .map((request) => request.requestedBy.id)
    );
  } else {
    await mediaRepository.update(media.id, {
      isPrivate: false,
      privateSource: null,
    });
    await getRepository(PrivateBookAccess).delete({ media: { id: media.id } });
  }

  media.isPrivate = isPrivate;
  media.privateSource = isPrivate ? source : null;
  await loadPrivateBooks();
  schedulePrivateBooksSync({ untag: isPrivate ? [] : [media] });
};

/**
 * Runs when a book request is approved. Opens a private book for its
 * requester, and answers true when the book needs no download: the format
 * is on the server already, or someone else's approved request is getting
 * it. The sync completes such a request once Audiobookshelf shows the book.
 */
export const openPrivateBookForRequest = async (
  request: MediaRequest,
  manager: EntityManager
): Promise<boolean> => {
  if (
    request.type !== MediaType.BOOK ||
    request.status !== MediaRequestStatus.APPROVED ||
    request.recording ||
    !request.media?.id
  ) {
    return false;
  }

  const media = await manager.getRepository(Media).findOne({
    where: { id: request.media.id },
    relations: { requests: { requestedBy: true } },
  });

  if (!media?.isPrivate || !request.requestedBy?.id) {
    return false;
  }

  await grantPrivateBook(media.id, [request.requestedBy.id], manager);
  await loadPrivateBooks();

  const statusKey = getRequestStatusKey(request);
  const onServer = media[statusKey] === MediaStatus.AVAILABLE;
  const alreadyComing = (media.requests ?? []).some(
    (other) =>
      other.id !== request.id &&
      !!other.isAudiobook === !!request.isAudiobook &&
      !other.recording &&
      other.status === MediaRequestStatus.APPROVED &&
      other.createdAt < request.createdAt
  );

  schedulePrivateBooksSync();

  return onServer || alreadyComing;
};

/**
 * Tags private books in Audiobookshelf and sets every account's hidden
 * tags, then completes requests that only had to open a book
 */
export const syncPrivateBooks = async (
  options: { untag?: Media[] } = {}
): Promise<void> => {
  await loadPrivateBooks();

  const client = getAppClient(
    'audiobookshelf'
  ) as AudiobookshelfAdminAPI | null;

  // An instance with no private books leaves Audiobookshelf alone, so a
  // second copy of Allseerr on the same server (a test copy) never undoes
  // what the one in use set
  const untag = options.untag ?? [];

  if (client && (allPrivateTags().length > 0 || untag.length > 0)) {
    await syncItemTags(client, untag);
    await syncAccountTags(client);
  }

  await completeOpenedRequests();
};

const syncItemTags = async (
  client: AudiobookshelfAdminAPI,
  untag: Media[]
): Promise<void> => {
  const books = await getRepository(Media).find({
    where: { isPrivate: true, mediaType: MediaType.BOOK },
  });
  const work: { itemId: string; tag: string | null }[] = [];

  for (const media of books) {
    for (const itemId of [media.absEbookItemId, media.absAudiobookItemId]) {
      if (itemId) {
        work.push({ itemId, tag: privateTag(media.id) });
      }
    }
  }

  for (const media of untag) {
    for (const itemId of [media.absEbookItemId, media.absAudiobookItemId]) {
      if (itemId) {
        work.push({ itemId, tag: null });
      }
    }
  }

  for (const { itemId, tag } of work) {
    try {
      const current = await client.getItemTags(itemId);

      if (current === null) {
        continue;
      }

      const next = itemTags(current, tag);

      if (next.join('\n') !== current.join('\n')) {
        await client.setItemTags(itemId, next);
      }
    } catch (e) {
      logger.warn('Could not tag a private book in Audiobookshelf', {
        label: LABEL,
        itemId,
        errorMessage: e instanceof Error ? e.message : String(e),
      });
    }
  }
};

const syncAccountTags = async (
  client: AudiobookshelfAdminAPI
): Promise<void> => {
  let accounts;

  try {
    accounts = await client.listTagPermissions();
  } catch (e) {
    logger.warn('Could not read Audiobookshelf accounts', {
      label: LABEL,
      errorMessage: e instanceof Error ? e.message : String(e),
    });
    return;
  }

  const links = await getRepository(UserAppAccount).find({
    relations: { user: true },
    where: { app: 'audiobookshelf' },
  });
  const owners = new Map(
    links
      .filter((link) => link.remoteUserId && link.user)
      .map((link) => [link.remoteUserId as string, link.user.id])
  );
  // Accounts Allseerr did not link are matched by name, as people often
  // use the same name in both
  const users = await getRepository(User).find();
  const byName = new Map<string, number>();

  for (const user of users) {
    for (const name of [
      user.username,
      user.plexUsername,
      user.jellyfinUsername,
      user.email,
    ]) {
      const key = name?.trim().toLowerCase();

      if (key && !byName.has(key)) {
        byName.set(key, user.id);
      }
    }
  }

  const tags = allPrivateTags();

  for (const account of accounts) {
    const userId =
      owners.get(account.id) ??
      byName.get(account.username?.trim().toLowerCase() ?? '');
    const next = absTagPermissions(
      account.permissions,
      tags,
      visiblePrivateTags(userId)
    );

    if (!next || sameTagPermissions(account.permissions, next)) {
      continue;
    }

    try {
      await client.setTagPermissions(account.id, next);
    } catch (e) {
      // The root account can only be changed by itself
      logger.warn(
        'Could not set the hidden tags of an Audiobookshelf account',
        {
          label: LABEL,
          account: account.username,
          errorMessage: e instanceof Error ? e.message : String(e),
        }
      );
    }
  }
};

/**
 * Approved requests for a private book that is on the server were only
 * waiting for the book to open for their requester
 */
const completeOpenedRequests = async (): Promise<void> => {
  const requests = await getRepository(MediaRequest).find({
    relations: { media: true, requestedBy: true },
    where: {
      type: MediaType.BOOK,
      status: MediaRequestStatus.APPROVED,
      media: { isPrivate: true },
    },
  });

  for (const request of requests) {
    if (
      request.recording ||
      request.media[getRequestStatusKey(request)] !== MediaStatus.AVAILABLE ||
      !getPrivateBook(request.media.id)?.openedBy.has(request.requestedBy.id)
    ) {
      continue;
    }

    request.status = MediaRequestStatus.COMPLETED;
    await getRepository(MediaRequest).save(request);
  }
};

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let pendingUntag: Media[] = [];

// Long enough that opening a book does not look instant
const SYNC_DELAY_MS = 90 * 1000;

/** Runs the sync soon, once for a burst of changes */
export const schedulePrivateBooksSync = (
  options: { untag?: Media[]; delayMs?: number } = {}
): void => {
  pendingUntag.push(...(options.untag ?? []));

  if (timer) {
    clearTimeout(timer);
  }

  timer = setTimeout(() => {
    timer = undefined;
    void runPrivateBooksSync();
  }, options.delayMs ?? SYNC_DELAY_MS);
};

export const runPrivateBooksSync = async (): Promise<void> => {
  if (running) {
    schedulePrivateBooksSync();
    return;
  }

  running = true;
  const untag = pendingUntag;
  pendingUntag = [];

  try {
    await syncPrivateBooks({ untag });
  } catch (e) {
    logger.error('Private books sync failed', {
      label: LABEL,
      errorMessage: e instanceof Error ? e.message : String(e),
    });
  } finally {
    running = false;
  }
};

/** People who opened a private book, for the admin list */
export const privateBookOpeners = async (mediaIds: number[]) =>
  mediaIds.length
    ? getRepository(PrivateBookAccess).find({
        relations: { media: true, user: true },
        where: { media: { id: In(mediaIds) } },
      })
    : [];
