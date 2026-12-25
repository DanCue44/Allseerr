import { NzbgetError } from '@server/api/nzbget';
import { ArrReadError } from '@server/lib/stack/inspect';
import logger from '@server/logger';

/**
 * Why a step of the stack flow could not be done, as a code the page has
 * words for. What the app itself said goes next to it, in `detail`.
 */
export type StackFailure =
  /** The app did not answer */
  | 'unreachable'
  /** The app did not accept its key or login */
  | 'unauthorized'
  /** The app refused the change: `detail` holds its words */
  | 'refused'
  /** The app answered with something that makes no sense */
  | 'unexpected'
  /** The change could not be written down first, so it was not made */
  | 'not_recorded'
  /** The app took the change, but reading it back shows the old value */
  | 'not_confirmed'
  /** Connect: the app has no folder or profile to save into yet */
  | 'no_root_folder'
  | 'no_profile'
  /** Connect: the folder or profile that was picked is gone from the app */
  | 'choice_gone'
  /** Prowlarr: it has no link to that app, or no type for it */
  | 'not_linked'
  | 'not_supported'
  /** NZBGet */
  | 'nzbget_too_old'
  | 'list_unreachable'
  | 'install_failed'
  | 'save_failed'
  | 'no_answer_after_restart'
  /** The NoBookEnds directory */
  | 'application_url_missing'
  | 'plex_missing'
  | 'directory_failed'
  /** Undo: the app wants its key or login again */
  | 'login_needed';

export class StackStepError extends Error {
  constructor(
    public readonly reason: StackFailure,
    public readonly detail?: string
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'StackStepError';
  }
}

/** Why something failed, from whatever was thrown */
export const failureOf = (
  error: unknown
): { reason: StackFailure; detail?: string } => {
  if (error instanceof StackStepError) {
    return { reason: error.reason, detail: error.detail };
  }
  if (error instanceof ArrReadError) {
    return error.detail
      ? { reason: 'refused', detail: error.detail }
      : { reason: error.reason };
  }
  if (error instanceof NzbgetError) {
    return error.reason === 'rpc'
      ? { reason: 'refused', detail: error.message }
      : {
          reason: error.reason === 'not_nzbget' ? 'unexpected' : error.reason,
        };
  }

  logger.error('A step of the stack flow failed', {
    label: 'Stack',
    errorMessage: error instanceof Error ? error.message : String(error),
  });
  return { reason: 'unexpected' };
};

/**
 * Whether the app turned a change down, so that nothing was changed. Without
 * an answer, or with an error on its side, the change may have been made.
 */
export const wasRefused = (error: unknown): boolean =>
  (error instanceof ArrReadError &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500) ||
  (error instanceof NzbgetError &&
    (error.reason === 'rpc' || error.reason === 'unauthorized'));
