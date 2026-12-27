import { MediaRequestStatus } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import { MediaRequest } from '@server/entity/MediaRequest';
import type { User } from '@server/entity/User';
import requestLock, { requestKey } from '@server/utils/requestLock';

/**
 * Sends a failed request to its service again, for the Retry button and for
 * requests that failed because the service was down. Undefined when the
 * request is not a failed one (any more); throws when there is no such
 * request.
 */
export const retryFailedRequest = (
  requestId: number,
  {
    by,
    quiet = false,
  }: {
    /** Who pressed Retry */
    by?: User;
    /** Do not tell the requester a second time that it was approved */
    quiet?: boolean;
  } = {}
): Promise<MediaRequest | undefined> =>
  requestLock.dispatch(requestKey(requestId), async () => {
    const requestRepository = getRepository(MediaRequest);
    const request = await requestRepository.findOneOrFail({
      where: { id: requestId },
      relations: { requestedBy: true, modifiedBy: true },
    });

    if (request.status !== MediaRequestStatus.FAILED) {
      return undefined;
    }

    // this also triggers updating the parent media's status & sending to *arr
    request.status = MediaRequestStatus.APPROVED;
    if (by) {
      request.modifiedBy = by;
    }
    if (quiet) {
      request.skipNotification = true;
    }
    return requestRepository.save(request);
  });
