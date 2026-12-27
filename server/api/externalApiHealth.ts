import logger from '@server/logger';
import { LRUCache } from 'lru-cache';

/**
 * Remembers when an external service stops answering, so every page that
 * needs it fails at once instead of each request waiting in the rate limit
 * queue for a connection that is refused or times out. The service is tried
 * again after a short pause that grows while it stays down.
 */

// First pause after a failure, in ms
const FIRST_PAUSE = 30 * 1000;
// Longest pause while a service stays down, in ms
const LONGEST_PAUSE = 5 * 60 * 1000;
// Busy answers (503, 429) in a row before a service is paused. A busy
// service refuses some requests and answers the rest (MusicBrainz refuses
// with 503 whenever it is over its global limit), so one refusal is not an
// outage; a service that is really down refuses every request.
const BUSY_ANSWERS_BEFORE_PAUSE = 6;

export const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

interface ServiceState {
  failures: number;
  // Busy answers since the last good answer or other failure
  busy: number;
  pausedUntil: number;
}

const services = new Map<string, ServiceState>();

export class ServiceUnavailableError extends Error {
  public readonly code = 'ESERVICEUNAVAILABLE';

  constructor(service: string, retryInMs: number) {
    super(
      `${service} is not answering, trying again in ${Math.ceil(
        retryInMs / 1000
      )}s`
    );
    this.name = 'ServiceUnavailableError';
  }
}

export const getServiceKey = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return baseUrl;
  }
};

/**
 * Whether an error means the service itself is down or overloaded, rather than
 * a problem with one request (a 404 or a bad parameter)
 */
export const isServiceFailure = (error: unknown): boolean => {
  const e = error as {
    code?: string;
    response?: { status?: number };
  };

  if (e?.response?.status !== undefined) {
    return e.response.status >= 500 || e.response.status === 429;
  }

  return !!e?.code && NETWORK_ERROR_CODES.has(e.code);
};

/**
 * Whether the service answered that it is busy (503 or 429): worth asking
 * again shortly, unlike a refused connection or another server error
 */
export const isBusyAnswer = (error: unknown): boolean => {
  const status = (error as { response?: { status?: number } })?.response
    ?.status;
  return status === 503 || status === 429;
};

/**
 * Throws a ServiceUnavailableError while the service is paused
 */
export const assertServiceAvailable = (
  service: string,
  now = Date.now()
): void => {
  const state = services.get(service);

  if (state && state.pausedUntil > now) {
    throw new ServiceUnavailableError(service, state.pausedUntil - now);
  }
};

export const recordServiceSuccess = (service: string): void => {
  const state = services.get(service);

  if (state) {
    services.delete(service);
    // Only a service that was paused comes back; busy answers alone never paused it
    if (state.failures > 0) {
      logger.info(`${service} is answering again`, { label: 'External API' });
    }
  }
};

export const recordServiceFailure = (
  service: string,
  error: unknown,
  now = Date.now()
): void => {
  if (!isServiceFailure(error)) {
    return;
  }

  const state = services.get(service) ?? {
    failures: 0,
    busy: 0,
    pausedUntil: 0,
  };

  if (isBusyAnswer(error) && state.busy + 1 < BUSY_ANSWERS_BEFORE_PAUSE) {
    services.set(service, { ...state, busy: state.busy + 1 });
    return;
  }

  const failures = state.failures + 1;
  const pause = Math.min(FIRST_PAUSE * 2 ** (failures - 1), LONGEST_PAUSE);

  services.set(service, { failures, busy: 0, pausedUntil: now + pause });

  if (failures === 1 || pause === LONGEST_PAUSE) {
    logger.warn(`${service} is not answering, pausing requests`, {
      label: 'External API',
      pauseSeconds: pause / 1000,
      errorMessage: (error as Error)?.message,
    });
  }
};

export const resetServiceHealth = (): void => {
  services.clear();
};

/**
 * The last good answer of a request, kept for a week so a page can still
 * show something while the service is down. Only clients that opt in with
 * staleIfError use it, so private data from local services is never kept.
 */
const staleAnswers = new LRUCache<string, { value: unknown }>({
  max: 5000,
  ttl: 7 * 24 * 60 * 60 * 1000,
});

export const rememberStaleAnswer = (key: string, value: unknown): void => {
  staleAnswers.set(key, { value });
};

export const getStaleAnswer = <T>(key: string): T | undefined =>
  staleAnswers.get(key)?.value as T | undefined;

export const clearStaleAnswers = (): void => {
  staleAnswers.clear();
};
