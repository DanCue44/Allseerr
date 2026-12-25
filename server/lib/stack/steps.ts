import type { StackChange, StackLogins } from '@server/lib/stack/changes';
import {
  dropStackChange,
  forgetLogins,
  recordStackChange,
  rememberLogins,
  updateStackChange,
} from '@server/lib/stack/changes';
import type { StackFailure } from '@server/lib/stack/outcome';
import {
  StackStepError,
  failureOf,
  wasRefused,
} from '@server/lib/stack/outcome';
import logger from '@server/logger';

/**
 * How every change of the stack flow is made: written down first, then done,
 * then read back. Whatever goes wrong, what is on record is what may have
 * been changed, so Undo always has the right thing to put back.
 */

/** Something worth saying about a step that went well */
export type StackNote =
  /** Connect: another server of this kind stays the default */
  | 'not_default'
  /** Connect: book requests still go to LazyLibrarian */
  | 'book_service_unchanged'
  /** Prowlarr: linked already, but not kept in sync */
  | 'not_full_sync'
  /** NZBGet: installed and on, but NZBGet cannot run it (no Python) */
  | 'not_runnable'
  /** Undo: it had been changed again since, and was left as it is */
  | 'changed_since'
  /** Undo: somebody had taken it out already */
  | 'already_gone'
  /** Undo: the indexers Prowlarr added are still in the app */
  | 'indexers_left'
  /** Undo: the extension could not be deleted, but it is off */
  | 'extension_left';

/** What became of one step */
export interface StepOutcome {
  state: 'done' | 'already' | 'failed';
  reason?: StackFailure;
  /** The app's own words */
  detail?: string;
  notes?: StackNote[];
  /** What was changed. With `failed`: what was changed before it failed. */
  change?: StackChange;
}

type ChangeUpdate = Partial<Pick<StackChange, 'values' | 'undo'>>;

/** Thrown when it is certain that nothing was changed */
export class NotMadeError extends Error {
  constructor(public readonly reason: unknown) {
    super('The change was not made');
    this.name = 'NotMadeError';
  }
}

/** Thrown when a part of a change was made and the rest was not */
export class PartlyMadeError extends Error {
  constructor(
    public readonly reason: unknown,
    /** The change as far as it was made */
    public readonly update: ChangeUpdate = {}
  ) {
    super('The change was partly made');
    this.name = 'PartlyMadeError';
  }
}

/**
 * Reads back what was just changed. The change is made by then, so whatever
 * goes wrong here must never look as if it was not.
 */
export const confirmChange = async (
  isThere: () => Promise<boolean>,
  update: ChangeUpdate = {}
): Promise<void> => {
  const confirmed = await isThere().catch(() => false);
  if (!confirmed) {
    throw new PartlyMadeError(new StackStepError('not_confirmed'), update);
  }
};

/**
 * Records a change and makes it. `make` only writes: everything it needs to
 * know is read before, so a failure in it is a failure to write.
 *
 * - The app turned it down, or `NotMadeError`: nothing was changed, and the
 *   record is taken back.
 * - `PartlyMadeError`: the record is cut down to what was made.
 * - Anything else, such as no answer: the change may have been made, and the
 *   record stays as `pending`.
 */
export const makeChange = async (
  draft: Omit<StackChange, 'id' | 'state' | 'createdAt'>,
  logins: StackLogins,
  make: (change: StackChange) => Promise<ChangeUpdate | void>
): Promise<StepOutcome> => {
  let change: StackChange;
  try {
    change = await recordStackChange(draft);
  } catch (e) {
    logger.error('A change could not be written down, so it was not made', {
      label: 'Stack',
      errorMessage: e instanceof Error ? e.message : String(e),
    });
    throw new StackStepError('not_recorded');
  }
  rememberLogins(change.id, logins);

  try {
    const update = await make(change);
    return {
      state: 'done',
      change: await updateStackChange(change.id, {
        ...update,
        state: 'applied',
      }),
    };
  } catch (e) {
    if (e instanceof PartlyMadeError) {
      return {
        state: 'failed',
        ...failureOf(e.reason),
        change: await updateStackChange(change.id, {
          ...e.update,
          state: 'applied',
        }),
      };
    }
    if (e instanceof NotMadeError || wasRefused(e)) {
      forgetLogins(change.id);
      await dropStackChange(change.id);
      return {
        state: 'failed',
        ...failureOf(e instanceof NotMadeError ? e.reason : e),
      };
    }
    return { state: 'failed', ...failureOf(e), change };
  }
};
