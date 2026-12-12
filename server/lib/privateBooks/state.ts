import { AsyncLocalStorage } from 'node:async_hooks';
import type { PrivateBookState, PrivateViewer } from './rules';
import { canSeePrivateBook, maskMediaJson, privateTag } from './rules';

/**
 * Who may see which private book, held in memory so a response can hide a
 * book while it is being written out. The loader in store.ts fills it from
 * the database whenever anything changes. Nothing here touches the database,
 * so entities may import it.
 */
interface PrivateBooksState {
  books: Map<number, PrivateBookState>;
  seesAll: Set<number>;
}

let state: PrivateBooksState = { books: new Map(), seesAll: new Set() };

export const setPrivateBooksState = (next: PrivateBooksState): void => {
  state = next;
};

export const getPrivateBook = (
  mediaId: number | undefined
): PrivateBookState | undefined =>
  mediaId === undefined ? undefined : state.books.get(mediaId);

export const privateMediaIds = (): number[] => [...state.books.keys()];

export const seesAllPrivateBooks = (userId: number): boolean =>
  state.seesAll.has(userId);

// The person a request is answered for, set once they are known
const viewerStorage = new AsyncLocalStorage<PrivateViewer>();

export const runAsPrivateViewer = <T>(
  userId: number | undefined,
  run: () => T
): T =>
  userId === undefined
    ? run()
    : viewerStorage.run({ id: userId, seesAll: false }, run);

/**
 * The person the current request is for. Work outside a request, such as
 * jobs and notifications, has none and sees books as they are.
 */
export const currentPrivateViewer = (): PrivateViewer | undefined => {
  const viewer = viewerStorage.getStore();

  return viewer
    ? { id: viewer.id, seesAll: state.seesAll.has(viewer.id) }
    : undefined;
};

/** Whether the current person may see a book as it is */
export const viewerSeesMedia = (mediaId: number | undefined): boolean =>
  canSeePrivateBook(getPrivateBook(mediaId), currentPrivateViewer());

/**
 * What a book's media looks like to the current person: as it is, or as a
 * book the server never had
 */
export const mediaJsonForViewer = <
  T extends {
    id?: number;
    mediaType?: string;
    requests?: { requestedBy?: { id?: number } | null }[];
  },
>(
  media: T
): T | Record<string, unknown> => {
  const viewer = currentPrivateViewer();

  if (canSeePrivateBook(getPrivateBook(media.id), viewer) || !viewer) {
    return media;
  }

  return maskMediaJson(media, viewer.id);
};

/**
 * Audiobookshelf tags of the private books a person may not see. Someone
 * without an Allseerr account (undefined) sees none of them.
 */
export const hiddenPrivateTags = (userId: number | undefined): string[] => {
  if (userId !== undefined && state.seesAll.has(userId)) {
    return [];
  }

  return [...state.books.entries()]
    .filter(([, book]) => userId === undefined || !book.openedBy.has(userId))
    .map(([mediaId]) => privateTag(mediaId))
    .sort();
};

/** Audiobookshelf tags of the private books a person may see */
export const visiblePrivateTags = (
  userId: number | undefined
): Set<string> | 'all' =>
  userId !== undefined && state.seesAll.has(userId)
    ? 'all'
    : new Set(
        [...state.books.entries()]
          .filter(
            ([, book]) => userId !== undefined && book.openedBy.has(userId)
          )
          .map(([mediaId]) => privateTag(mediaId))
      );

export const allPrivateTags = (): string[] =>
  [...state.books.keys()].map(privateTag).sort();

/** Private books the current person may not see, to leave out of lists */
export const hiddenMediaIdsForViewer = (): number[] => {
  const viewer = currentPrivateViewer();

  if (!viewer || viewer.seesAll) {
    return [];
  }

  return [...state.books.entries()]
    .filter(([, book]) => !book.openedBy.has(viewer.id))
    .map(([mediaId]) => mediaId);
};
