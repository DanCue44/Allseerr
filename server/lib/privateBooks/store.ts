import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import PrivateBookAccess from '@server/entity/PrivateBookAccess';
import { UserSettings } from '@server/entity/UserSettings';
import logger from '@server/logger';
import type { PrivateBookState } from './rules';
import { setPrivateBooksState } from './state';

// The owner account sees private books unless it turned that off
export const OWNER_USER_ID = 1;

export const seesAllByDefault = (userId: number): boolean =>
  userId === OWNER_USER_ID;

/** Reads who may see which private book into memory */
export const loadPrivateBooks = async (): Promise<void> => {
  try {
    const media = await getRepository(Media).find({
      select: { id: true },
      where: { isPrivate: true },
    });
    const access = await getRepository(PrivateBookAccess).find({
      relations: { media: true, user: true },
      select: { id: true, media: { id: true }, user: { id: true } },
    });
    const settings = await getRepository(UserSettings).find({
      relations: { user: true },
      select: { id: true, seePrivateBooks: true, user: { id: true } },
    });

    const books = new Map<number, PrivateBookState>(
      media.map((m) => [m.id, { openedBy: new Set<number>() }])
    );

    for (const row of access) {
      books.get(row.media.id)?.openedBy.add(row.user.id);
    }

    const seesAll = new Set<number>();
    const choices = new Map(
      settings.filter((s) => s.user).map((s) => [s.user.id, s.seePrivateBooks])
    );

    if (choices.get(OWNER_USER_ID) !== false) {
      seesAll.add(OWNER_USER_ID);
    }

    for (const [userId, choice] of choices) {
      if (choice === true) {
        seesAll.add(userId);
      }
    }

    setPrivateBooksState({ books, seesAll });
  } catch (e) {
    logger.error('Could not load private books', {
      label: 'Private Books',
      errorMessage: e instanceof Error ? e.message : String(e),
    });
  }
};
