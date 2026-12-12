import { MediaRequestStatus, MediaStatus } from '@server/constants/media';
import { findBlockedGenres, parseGenreList } from '@server/lib/genreBlock';

/**
 * Private books: a book only the people who asked for it can see. Everyone
 * else finds it the way they would find a book the server does not have, so
 * they can request it, and that request quietly opens it for them instead of
 * downloading it again.
 *
 * Audiobookshelf hides a book from an account when one of the book's tags is
 * on the account's list of tags it may not see. Each private book gets a tag
 * of its own, and each account's list holds the tags of the private books it
 * has not opened. People allowed to see every private book have no such tags
 * on their list.
 */

// Why a book is private
export const PRIVATE_SOURCES = ['rule', 'admin', 'requester'] as const;

export type PrivateSource = (typeof PRIVATE_SOURCES)[number];

export const isPrivateSource = (value: unknown): value is PrivateSource =>
  typeof value === 'string' &&
  (PRIVATE_SOURCES as readonly string[]).includes(value);

export interface PrivateBooksSettings {
  // Subjects that make a requested book private, comma separated like the
  // blocked genres list
  subjects: string;
  // Requesters may tick "Keep this request private"
  requesterChoice: boolean;
}

export const DEFAULT_PRIVATE_BOOKS: PrivateBooksSettings = {
  subjects: '',
  requesterChoice: true,
};

export const normalizePrivateBooksSettings = (
  value: unknown
): PrivateBooksSettings => {
  const input =
    value && typeof value === 'object'
      ? (value as Partial<PrivateBooksSettings>)
      : {};

  return {
    subjects: parseGenreList(
      typeof input.subjects === 'string' ? input.subjects : ''
    )
      .map((subject) => subject.toLowerCase())
      .join(','),
    requesterChoice:
      typeof input.requesterChoice === 'boolean'
        ? input.requesterChoice
        : DEFAULT_PRIVATE_BOOKS.requesterChoice,
  };
};

/**
 * The subjects on the rule list a book has, matched the way blocked book
 * genres are
 */
export const matchPrivateSubjects = (
  subjects: string[] | undefined,
  settings: PrivateBooksSettings
): string[] =>
  findBlockedGenres('book', subjects, {
    movie: '',
    tv: '',
    music: '',
    book: settings.subjects,
  });

const TAG_PREFIX = 'allseerr-p';

/** The Audiobookshelf tag that hides one private book */
export const privateTag = (mediaId: number): string =>
  `${TAG_PREFIX}${mediaId}`;

export const isPrivateTag = (tag: string): boolean =>
  tag.startsWith(TAG_PREFIX) && /^\d+$/.test(tag.slice(TAG_PREFIX.length));

/**
 * The tags an item should carry: its own tags without stale private tags,
 * plus the private book's tag while the book is private
 */
export const itemTags = (current: string[], tag: string | null): string[] => {
  const kept = current.filter((existing) => !isPrivateTag(existing));

  return tag ? [...kept, tag] : kept;
};

export interface AbsTagPermissions {
  accessAllTags: boolean;
  selectedTagsNotAccessible: boolean;
  itemTagsSelected: string[];
}

/**
 * The tag settings an Audiobookshelf account needs so it sees exactly the
 * private books it may see. Tags an admin blocked by hand stay blocked. An
 * account limited to a list of allowed tags is left alone (null): private
 * books carry none of its tags, so it cannot see them anyway.
 */
export const absTagPermissions = (
  current: Partial<AbsTagPermissions> | undefined,
  allPrivateTags: string[],
  visibleTags: Set<string> | 'all'
): AbsTagPermissions | null => {
  const accessAll = current?.accessAllTags !== false;
  const denyList = !!current?.selectedTagsNotAccessible;

  if (!accessAll && !denyList) {
    return null;
  }

  const ownTags = accessAll
    ? []
    : (current?.itemTagsSelected ?? []).filter((tag) => !isPrivateTag(tag));
  const hidden =
    visibleTags === 'all'
      ? []
      : allPrivateTags.filter((tag) => !visibleTags.has(tag));
  const blocked = [...new Set([...ownTags, ...hidden])].sort();

  if (!blocked.length) {
    return {
      accessAllTags: true,
      selectedTagsNotAccessible: false,
      itemTagsSelected: [],
    };
  }

  return {
    accessAllTags: false,
    selectedTagsNotAccessible: true,
    itemTagsSelected: blocked,
  };
};

export const sameTagPermissions = (
  a: Partial<AbsTagPermissions> | undefined,
  b: AbsTagPermissions
): boolean =>
  (a?.accessAllTags !== false) === b.accessAllTags &&
  (b.accessAllTags ||
    (!!a?.selectedTagsNotAccessible === b.selectedTagsNotAccessible &&
      [...(a?.itemTagsSelected ?? [])].sort().join('\n') ===
        b.itemTagsSelected.join('\n')));

export interface PrivateViewer {
  id: number;
  seesAll: boolean;
}

export interface PrivateBookState {
  // People who opened the book: its first requesters and anyone whose
  // request for it was approved since
  openedBy: Set<number>;
}

/** Whether a person sees a private book as it really is */
export const canSeePrivateBook = (
  book: PrivateBookState | undefined,
  viewer: PrivateViewer | undefined
): boolean =>
  !book || !viewer || viewer.seesAll || book.openedBy.has(viewer.id);

interface OwnRequest {
  status: MediaRequestStatus;
  isAudiobook?: boolean;
}

/**
 * The status a person without access sees for one format: nothing, unless
 * their own request for it is waiting (pending) or approved and being opened
 * (processing)
 */
export const maskedStatus = (
  ownRequests: OwnRequest[],
  audiobook: boolean
): MediaStatus => {
  const mine = ownRequests.filter(
    (request) => !!request.isAudiobook === audiobook
  );

  if (mine.some((request) => request.status === MediaRequestStatus.APPROVED)) {
    return MediaStatus.PROCESSING;
  }

  if (mine.some((request) => request.status === MediaRequestStatus.PENDING)) {
    return MediaStatus.PENDING;
  }

  return MediaStatus.UNKNOWN;
};

/**
 * A book's media as someone without access sees it: only what any book the
 * server has never had would show, plus their own requests
 */
export const maskMediaJson = <
  T extends {
    id?: number;
    mediaType?: string;
    requests?: { requestedBy?: { id?: number } | null }[];
  },
>(
  media: T,
  viewerId: number
): Record<string, unknown> => {
  const ownRequests = (media.requests ?? []).filter(
    (request) => request.requestedBy?.id === viewerId
  ) as unknown as OwnRequest[];

  const masked: Record<string, unknown> = {
    id: media.id,
    mediaType: media.mediaType,
    status: maskedStatus(ownRequests, false),
    statusAudio: maskedStatus(ownRequests, true),
    status4k: MediaStatus.UNKNOWN,
    requests: ownRequests,
    issues: [],
    downloadStatus: [],
    downloadStatus4k: [],
  };

  for (const key of ['olId', 'createdAt', 'updatedAt'] as const) {
    if (key in media) {
      masked[key] = (media as Record<string, unknown>)[key];
    }
  }

  return masked;
};
