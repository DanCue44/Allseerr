import fs from 'node:fs/promises';
import path from 'node:path';

import { NETWORK_ERROR_CODES } from '@server/api/externalApiHealth';
import LazyLibrarianAPI from '@server/api/lazylibrarian';
import ServarrBase from '@server/api/servarr/base';
import { MediaRequestStatus } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import { MediaRequest } from '@server/entity/MediaRequest';
import { retryFailedRequest } from '@server/lib/retryRequest';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { runInBackground } from '@server/utils/backgroundTasks';
import { In } from 'typeorm';

/**
 * Requests that could not be sent because the app they go to did not answer.
 * They are marked failed like any other, and noted here, so they can be sent
 * again by themselves once the app is back. A request that failed for any
 * other reason is not noted: sending it again would fail the same way.
 *
 * Kept in a file in the config folder, because the app and Allseerr often
 * go down together. It holds ids and times, nothing else.
 */

export interface UnsentRequest {
  requestId: number;
  /** The server it goes to, such as `radarr:0` */
  server: string;
  failedAt: string;
  /** How often it was sent again by itself */
  tries: number;
  triedAt?: string;
}

/** After this many tries it stays failed, and Retry is left to a person */
export const MOST_TRIES = 3;
const MINUTE = 60 * 1000;
// Tries are apart from each other, however often the apps are checked
const BETWEEN_TRIES = 5 * MINUTE;
// A request is done with when it is no longer failed. One that was just sent
// again may still fail, and its tries have to count on, so it is kept a while.
// One that was just noted may not be marked failed yet.
const SETTLED_AFTER = 60 * MINUTE;
const FORGOTTEN_AFTER = 30 * 24 * 60 * MINUTE;
// Sent per server and check, so an app that just started is not flooded
const MOST_AT_ONCE = 20;
const MOST_KEPT = 1000;

export const UNSENT_REQUESTS_PATH = process.env.CONFIG_DIRECTORY
  ? `${process.env.CONFIG_DIRECTORY}/unsent-requests.json`
  : path.join(__dirname, '../../config/unsent-requests.json');

const SERVICES = ['radarr', 'sonarr', 'lidarr', 'chaptarr'] as const;

const errorMessage = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/** The base URL of every server requests are sent to, by its id here */
const sendTargets = (): { server: string; url: string }[] => {
  const settings = getSettings();

  return [
    ...SERVICES.flatMap((service) =>
      settings[service].map((server) => ({
        server: `${service}:${server.id}`,
        url: ServarrBase.buildUrl(server, ''),
      }))
    ),
    ...(settings.lazylibrarian?.hostname
      ? [
          {
            server: 'lazylibrarian',
            url: LazyLibrarianAPI.buildUrl(settings.lazylibrarian),
          },
        ]
      : []),
  ];
};

/**
 * The server a send did not reach, or undefined when it failed for another
 * reason. The clients wrap what went wrong, so the causes are looked through
 * for a call to one of the servers: TMDB being down is not this.
 */
export const serverNotReached = (error: unknown): string | undefined => {
  let link = error as
    | {
        cause?: unknown;
        code?: string;
        config?: { baseURL?: string };
        response?: { status?: number };
      }
    | undefined;

  for (let depth = 0; link && depth < 8; depth++) {
    const { code, config, response } = link;
    if (typeof config?.baseURL === 'string') {
      const called = `${config.baseURL.replace(/\/+$/, '')}/`;
      const target = sendTargets().find(({ url }) =>
        called.startsWith(`${url.replace(/\/+$/, '')}/`)
      );
      // A proxy in front of an app that is down answers 502 or 504. A 503
      // is left out: the book servers say that when they are busy.
      const notReached = response
        ? response.status === 502 || response.status === 504
        : !!code && NETWORK_ERROR_CODES.has(code);
      return notReached ? target?.server : undefined;
    }
    link = link.cause as typeof link;
  }

  return undefined;
};

const isRecord = (value: unknown): value is UnsentRequest => {
  const record = value as Partial<UnsentRequest> | null;
  return (
    typeof record?.requestId === 'number' &&
    typeof record.server === 'string' &&
    typeof record.failedAt === 'string' &&
    typeof record.tries === 'number'
  );
};

const read = async (): Promise<UnsentRequest[]> => {
  try {
    const parsed: unknown = JSON.parse(
      await fs.readFile(UNSENT_REQUESTS_PATH, 'utf-8')
    );
    return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Not worth stopping for: Retry is still there for every request
      logger.warn('The list of unsent requests could not be read', {
        label: 'Media Request',
        errorMessage: errorMessage(e),
      });
    }
    return [];
  }
};

const write = async (records: UnsentRequest[]): Promise<void> => {
  const tmp = `${UNSENT_REQUESTS_PATH}.tmp`;
  await fs.mkdir(path.dirname(UNSENT_REQUESTS_PATH), { recursive: true });
  await fs.writeFile(tmp, JSON.stringify(records, null, 1));
  await fs.rename(tmp, UNSENT_REQUESTS_PATH);
};

// Reads and changes of the list, one after the other
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const result = queue.then(work, work);
  queue = result.catch(() => undefined);
  return result;
};

const updateNote = (requestId: number, error: unknown): Promise<void> =>
  inTurn(async () => {
    const server = serverNotReached(error);
    const records = await read();
    const before = records.find((record) => record.requestId === requestId);
    if (!server && !before) {
      return;
    }

    const others = records.filter((record) => record !== before);
    await write(
      server
        ? [
            ...others,
            {
              requestId,
              server,
              failedAt: new Date().toISOString(),
              tries: before?.tries ?? 0,
              triedAt: before?.triedAt,
            },
          ].slice(-MOST_KEPT)
        : others
    );
  });

/**
 * Called whenever a request could not be sent. Notes it when its server did
 * not answer, and takes an earlier note back when it failed otherwise now.
 */
export const noteFailedSend = (requestId: number, error: unknown): void =>
  runInBackground(
    updateNote(requestId, error).catch((e) => {
      logger.warn('A request that was not sent could not be noted', {
        label: 'Media Request',
        requestId,
        errorMessage: errorMessage(e),
      });
    })
  );

const since = (time: string | undefined, now: number): number =>
  time ? now - new Date(time).getTime() : Infinity;

/** The notes that still matter, and which of their requests are failed */
const current = async (
  now: number
): Promise<{ records: UnsentRequest[]; failed: Set<number> }> => {
  const records = await read();
  if (records.length === 0) {
    return { records, failed: new Set() };
  }

  const servers = new Set(sendTargets().map(({ server }) => server));
  const requests = await getRepository(MediaRequest).find({
    select: { id: true, status: true },
    where: { id: In(records.map((record) => record.requestId)) },
    loadEagerRelations: false,
  });
  const failed = new Set(
    requests
      .filter((request) => request.status === MediaRequestStatus.FAILED)
      .map((request) => request.id)
  );
  const known = new Set(requests.map((request) => request.id));

  return {
    failed,
    records: records.filter(
      (record) =>
        known.has(record.requestId) &&
        servers.has(record.server) &&
        since(record.failedAt, now) < FORGOTTEN_AFTER &&
        (failed.has(record.requestId) ||
          since(record.triedAt ?? record.failedAt, now) < SETTLED_AFTER)
    ),
  };
};

const countByServer = (records: UnsentRequest[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { server } of records) {
    counts.set(server, (counts.get(server) ?? 0) + 1);
  }
  return counts;
};

/** How many requests wait for each server, by the server's id */
export const countUnsentRequests = (
  now = Date.now()
): Promise<Map<string, number>> =>
  inTurn(async () => {
    const { records, failed } = await current(now);
    return countByServer(
      records.filter(
        (record) => failed.has(record.requestId) && record.tries < MOST_TRIES
      )
    );
  });

/**
 * Sends the requests that were waiting for these servers, which answer
 * again. Answers with how many went out for each.
 */
export const resendUnsentRequests = async (
  answering: string[],
  now = Date.now()
): Promise<Map<string, number>> => {
  const due = await inTurn(async () => {
    const all = await read();
    const { records, failed } = await current(now);
    const perServer = new Map<string, number>();
    const picked = records.filter((record) => {
      const count = perServer.get(record.server) ?? 0;
      if (
        !failed.has(record.requestId) ||
        !answering.includes(record.server) ||
        record.tries >= MOST_TRIES ||
        since(record.triedAt, now) < BETWEEN_TRIES ||
        count >= MOST_AT_ONCE
      ) {
        return false;
      }
      perServer.set(record.server, count + 1);
      return true;
    });

    // Counted before anything is sent, so a crash cannot make it go round
    for (const record of picked) {
      record.tries += 1;
      record.triedAt = new Date(now).toISOString();
    }
    if (picked.length > 0 || records.length !== all.length) {
      await write(records);
    }
    return picked;
  });

  const sent: UnsentRequest[] = [];
  for (const record of due) {
    try {
      if (await retryFailedRequest(record.requestId, { quiet: true })) {
        sent.push(record);
        logger.info('Sent a request again, its service answers again', {
          label: 'Media Request',
          requestId: record.requestId,
          server: record.server,
          tries: record.tries,
        });
      }
    } catch (e) {
      logger.warn('A request could not be sent again', {
        label: 'Media Request',
        requestId: record.requestId,
        errorMessage: errorMessage(e),
      });
    }
  }
  return countByServer(sent);
};

/** Forgets everything (tests) */
export const clearUnsentRequests = (): Promise<void> => inTurn(() => write([]));
