import OpenLibrary from '@server/api/openlibrary';
import { MediaStatus, MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { MediaRequest } from '@server/entity/MediaRequest';
import { User } from '@server/entity/User';
import { UserSettings } from '@server/entity/UserSettings';
import { getLibraryMetadata, getMediaMetadata } from '@server/lib/mediaLibrary';
import { Permission } from '@server/lib/permissions';
import { normalizePrivateBooksSettings } from '@server/lib/privateBooks/rules';
import {
  getPrivateBooksSettings,
  privateBookOpeners,
  runPrivateBooksSync,
  setBookPrivate,
} from '@server/lib/privateBooks/service';
import { seesAllPrivateBooks } from '@server/lib/privateBooks/state';
import {
  loadPrivateBooks,
  seesAllByDefault,
} from '@server/lib/privateBooks/store';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';

const privateBooksRoutes = Router();

interface BookSummary {
  title: string | null;
  authors: string[];
}

// Titles for the lists: from the book service's library first, as it
// answers for every book at once, then from OpenLibrary a few at a time
const summarizeAll = async (
  media: Pick<Media, 'id' | 'olId' | 'foreignBookId' | 'mbId'>[]
): Promise<Map<number, BookSummary>> => {
  const summaries = new Map<number, BookSummary>();
  const index = await getLibraryMetadata(MediaType.BOOK).catch(
    () => new Map() as Awaited<ReturnType<typeof getLibraryMetadata>>
  );
  const missing: typeof media = [];

  for (const item of media) {
    const known = getMediaMetadata(item, index);

    if (known?.title) {
      summaries.set(item.id, {
        title: known.title,
        authors: known.creator ? [known.creator] : [],
      });
    } else {
      missing.push(item);
    }
  }

  const openLibrary = new OpenLibrary();

  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(
      missing.slice(i, i + 6).map(async (item) => {
        if (!item.olId) {
          return;
        }

        try {
          const doc = await openLibrary.getWorkSummary(item.olId);

          summaries.set(item.id, {
            title: doc?.title ?? null,
            authors: doc?.author_name ?? [],
          });
        } catch {
          // Shown as an unknown title, still with its link
        }
      })
    );
  }

  return summaries;
};

const noSummary: BookSummary = { title: null, authors: [] };

const formatsOnServer = (media: Media) => ({
  ebook: media.status === MediaStatus.AVAILABLE,
  audiobook: media.statusAudio === MediaStatus.AVAILABLE,
});

privateBooksRoutes.get(
  '/',
  isAuthenticated(Permission.ADMIN),
  async (_req, res, next) => {
    try {
      const books = await getRepository(Media).find({
        where: { isPrivate: true, mediaType: MediaType.BOOK },
        order: { updatedAt: 'DESC' },
      });
      const openers = await privateBookOpeners(books.map((book) => book.id));
      const summaries = await summarizeAll(books);
      const users = await getRepository(User).find();
      const managers = users.filter((user) =>
        user.hasPermission([Permission.ADMIN, Permission.MANAGE_REQUESTS], {
          type: 'or',
        })
      );

      return res.status(200).json({
        settings: getPrivateBooksSettings(),
        books: books.map((book) => ({
          mediaId: book.id,
          olId: book.olId,
          source: book.privateSource ?? null,
          ...formatsOnServer(book),
          ...(summaries.get(book.id) ?? noSummary),
          openedBy: openers
            .filter((row) => row.media.id === book.id)
            .map((row) => ({
              id: row.user.id,
              displayName: row.user.displayName,
            })),
        })),
        viewers: managers.map((user) => ({
          id: user.id,
          displayName: user.displayName,
          seesAll: seesAllPrivateBooks(user.id),
        })),
      });
    } catch (e) {
      next({ status: 500, message: e.message });
    }
  }
);

privateBooksRoutes.post(
  '/settings',
  isAuthenticated(Permission.ADMIN),
  async (req, res) => {
    const settings = getSettings();
    settings.main.privateBooks = normalizePrivateBooksSettings(req.body);
    await settings.save();

    return res.status(200).json(settings.main.privateBooks);
  }
);

// Whether an admin sees every private book, in Allseerr and Audiobookshelf
privateBooksRoutes.post(
  '/viewers/:userId',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    const user = await getRepository(User).findOne({
      where: { id: Number(req.params.userId) },
    });

    if (!user) {
      return next({ status: 404, message: 'User not found.' });
    }

    const seesAll = !!req.body?.seesAll;

    if (!user.settings) {
      user.settings = new UserSettings({ user });
    }

    // The owner's default is yes, so unset means the same as on for them;
    // null, not undefined, so the old choice is cleared on save
    user.settings.seePrivateBooks =
      seesAll === seesAllByDefault(user.id) ? null : seesAll;
    await getRepository(User).save(user);
    await loadPrivateBooks();
    void runPrivateBooksSync();

    return res.status(200).json({ id: user.id, seesAll });
  }
);

// A person's book requests, to pick which to make private
privateBooksRoutes.get(
  '/requests/:userId',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    try {
      const requests = await getRepository(MediaRequest).find({
        relations: { media: true },
        where: {
          type: MediaType.BOOK,
          requestedBy: { id: Number(req.params.userId) },
        },
        order: { createdAt: 'DESC' },
        take: 200,
      });
      const seen = new Set<number>();
      const books = requests.filter((request) => {
        if (seen.has(request.media.id)) {
          return false;
        }

        seen.add(request.media.id);
        return true;
      });

      const summaries = await summarizeAll(
        books.map((request) => request.media)
      );

      return res.status(200).json({
        results: books.map((request) => ({
          mediaId: request.media.id,
          olId: request.media.olId,
          isPrivate: request.media.isPrivate,
          requestedAt: request.createdAt,
          ...formatsOnServer(request.media),
          ...(summaries.get(request.media.id) ?? noSummary),
        })),
      });
    } catch (e) {
      next({ status: 500, message: e.message });
    }
  }
);

// Makes a book private or public
privateBooksRoutes.post(
  '/book/:olId',
  isAuthenticated(Permission.MANAGE_REQUESTS),
  async (req, res, next) => {
    try {
      const olId = String(req.params.olId);
      const makePrivate = !!req.body?.private;
      const repository = getRepository(Media);
      let media = await repository.findOne({
        where: { olId, mediaType: MediaType.BOOK },
      });

      if (!media) {
        if (!makePrivate) {
          return res.status(200).json({ olId, isPrivate: false });
        }

        media = await repository.save(
          new Media({ olId, mediaType: MediaType.BOOK })
        );
      }

      await setBookPrivate(media, makePrivate, 'admin');

      logger.info(
        makePrivate ? 'Book made private' : 'Book made public again',
        { label: 'Private Books', olId, userId: req.user?.id }
      );

      return res.status(200).json({ olId, isPrivate: makePrivate });
    } catch (e) {
      next({ status: 500, message: e.message });
    }
  }
);

export default privateBooksRoutes;
