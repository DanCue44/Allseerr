import { randomUUID } from 'node:crypto';

import { sameServiceUrl } from '@server/api/cleanuparr';
import {
  getDirectoryStatus,
  setDirectoryListing,
} from '@server/lib/nobookendsDirectory';
import { getSettings } from '@server/lib/settings';
import { stackApp } from '@server/lib/stack/apps';
import type {
  PublicStackChange,
  StackChange,
  StackChangeApp,
  StackChangeKind,
  StackUndo,
} from '@server/lib/stack/changes';
import { toPublicChange } from '@server/lib/stack/changes';
import {
  prowlarrImplementation,
  savedArrConnections,
} from '@server/lib/stack/checks';
import type { StackConnectChoices } from '@server/lib/stack/connect';
import {
  bookServiceChange,
  saveServer,
  serverFor,
  serverValues,
  serviceOf,
  setBookService,
} from '@server/lib/stack/connect';
import type { DiscoveredEntry } from '@server/lib/stack/discovery';
import { getDiscovery } from '@server/lib/stack/discovery';
import { turnOnDownloadHandling } from '@server/lib/stack/downloadHandling';
import { inspectArr } from '@server/lib/stack/inspect';
import type { NzbgetExtensionRelease } from '@server/lib/stack/nzbgetExtensions';
import { officialExtensions } from '@server/lib/stack/nzbgetExtensions';
import type { NzbgetExtra, NzbgetTiming } from '@server/lib/stack/nzbgetSetup';
import { setUpNzbget } from '@server/lib/stack/nzbgetSetup';
import type { StackFailure } from '@server/lib/stack/outcome';
import { StackStepError, failureOf } from '@server/lib/stack/outcome';
import type { NamedConnection } from '@server/lib/stack/prowlarr';
import { keepProwlarrInSync, linkToProwlarr } from '@server/lib/stack/prowlarr';
import type { StackNote, StepOutcome } from '@server/lib/stack/steps';
import {
  NotMadeError,
  PartlyMadeError,
  makeChange,
} from '@server/lib/stack/steps';
import logger from '@server/logger';
import { runInBackground } from '@server/utils/backgroundTasks';

/**
 * The one button of the stack flow: takes the list of what the admin ticked
 * and does it, one after the other, saying of each how it went. Nothing that
 * is not in the list is changed, and one that fails does not stop the rest.
 *
 * It runs in the background. NZBGet restarts and Prowlarr tries every link,
 * which together can take longer than a proxy waits for an answer.
 */

/** What the button can do. Installing is started from a page of its own. */
export type StackApplyKind = Exclude<StackChangeKind, 'install'>;

export interface StackApplyItem {
  kind: StackApplyKind;
  /** The app to change, by its id in the discovery. None for the directory. */
  appId?: string;
  /** Prowlarr: the arr the link is about */
  targetId?: string;
  /** Connect: what was picked instead of the suggestion */
  choices?: StackConnectChoices;
  /** Link: the addresses to use, when the ones Allseerr has do not work */
  appUrl?: string;
  prowlarrUrl?: string;
}

export interface StackApplyStep {
  kind: StackApplyKind;
  appId?: string;
  targetId?: string;
  app?: StackChangeApp;
  target?: StackChangeApp;
  state: 'waiting' | 'running' | StepOutcome['state'];
  reason?: StackFailure;
  detail?: string;
  notes?: StackNote[];
  change?: PublicStackChange;
}

export interface StackApplyRun {
  id: string;
  running: boolean;
  startedAt: string;
  finishedAt?: string;
  steps: StackApplyStep[];
}

export interface StackApplyOptions {
  extensionList?: () => Promise<NzbgetExtensionRelease[] | undefined>;
  nzbgetTiming?: NzbgetTiming;
}

/** The list cannot be worked on as it is. Nothing has been changed. */
export class StackRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'StackRequestError';
  }
}

// The order things are done in, whatever order they were sent in
const ORDER: StackApplyKind[] = [
  'connect',
  'prowlarrLink',
  'prowlarrFullSync',
  'failedDownloadHandling',
  'nzbgetFakeDetector',
  'nzbgetFileNames',
  'nobookendsDirectory',
];
const MOST_ITEMS = 100;

interface Job {
  item: StackApplyItem;
  app?: DiscoveredEntry;
  target?: DiscoveredEntry;
  step: StackApplyStep;
}

let current: StackApplyRun | undefined;
// Apply and undo change the same apps, so only one of them runs at a time
let busy = false;

export const takeTurn = (): (() => void) => {
  if (busy) {
    throw new StackRequestError(
      409,
      'Allseerr is still working on the last one. Try again in a moment.'
    );
  }
  busy = true;
  return () => {
    busy = false;
  };
};

/** The run that is going on, or the last one there was */
export const getStackApplyRun = (): StackApplyRun | undefined => current;

export const clearStackApplyRun = (): void => {
  current = undefined;
};

const toChangeApp = (entry: DiscoveredEntry): StackChangeApp => ({
  kind: entry.app.kind,
  name: entry.name,
  url: entry.app.url,
});

export const connectionOf = (entry: DiscoveredEntry): NamedConnection => ({
  kind: entry.app.kind,
  name: entry.name,
  ownName: entry.ownName,
  url: entry.app.url,
  apiKey: entry.app.apiKey ?? '',
  apiVersion:
    entry.app.apiVersion ?? stackApp(entry.app.kind)?.apiVersion ?? 'v3',
  addresses: entry.app.addresses,
});

/** Reads the list as a whole, so that a wrong one is refused as a whole */
const planJobs = (
  apps: Map<string, DiscoveredEntry>,
  items: StackApplyItem[]
): Job[] => {
  const invalid = (message: string) => new StackRequestError(400, message);
  if (items.length === 0 || items.length > MOST_ITEMS) {
    throw invalid('Pick something to do first.');
  }

  const find = (id: string | undefined): DiscoveredEntry => {
    const entry = id ? apps.get(id) : undefined;
    if (!entry) {
      throw invalid('That app is not in the last search. Look again.');
    }
    return entry;
  };
  const withKey = (entry: DiscoveredEntry): DiscoveredEntry => {
    if (!entry.app.apiKey) {
      throw invalid(`${entry.name} needs its API key.`);
    }
    return entry;
  };

  const jobs = items.map((item): Job => {
    let app: DiscoveredEntry | undefined;
    let target: DiscoveredEntry | undefined;

    switch (item.kind) {
      case 'connect':
      case 'failedDownloadHandling':
        app = withKey(find(item.appId));
        if (!serviceOf(app.app.kind)) {
          throw invalid(`${app.name} is not an app requests go to.`);
        }
        break;
      case 'prowlarrLink':
      case 'prowlarrFullSync':
        app = withKey(find(item.appId));
        target = find(item.targetId);
        if (
          app.app.kind !== 'prowlarr' ||
          !prowlarrImplementation(target.app.kind)
        ) {
          throw invalid('Only Prowlarr hands indexers to other apps.');
        }
        if (item.kind === 'prowlarrLink') {
          withKey(target);
        }
        break;
      case 'nzbgetFakeDetector':
      case 'nzbgetFileNames':
        app = find(item.appId);
        if (app.app.kind !== 'nzbget') {
          throw invalid('That extra is for NZBGet.');
        }
        if (!app.app.login) {
          throw invalid(`${app.name} needs its password.`);
        }
        break;
      case 'nobookendsDirectory':
        break;
      default:
        throw invalid('That is not something Allseerr can turn on.');
    }

    return {
      item,
      app,
      target,
      step: {
        kind: item.kind,
        appId: app?.id,
        targetId: target?.id,
        app: app && toChangeApp(app),
        target: target && toChangeApp(target),
        state: 'waiting',
      },
    };
  });

  // Twice the same thing is done once
  const key = ({ step }: Job) =>
    [step.kind, step.appId, step.targetId].join(' ');
  return jobs
    .filter(
      (job, index) =>
        jobs.findIndex((other) => key(other) === key(job)) === index
    )
    .sort((a, b) => ORDER.indexOf(a.item.kind) - ORDER.indexOf(b.item.kind));
};

const connectApp = async (
  entry: DiscoveredEntry,
  choices: StackConnectChoices | undefined,
  by: StackChange['by']
): Promise<StepOutcome> => {
  const arr = connectionOf(entry);
  if (
    savedArrConnections().some(
      (saved) =>
        saved.apiKey === arr.apiKey || sameServiceUrl(saved.url, arr.url)
    )
  ) {
    return { state: 'already' };
  }

  // Reading the app is the connection test
  const inspection = await inspectArr(arr);
  const added = await serverFor(arr, inspection, choices);
  const bookService = bookServiceChange(arr.kind, added);
  const { hostname, port, baseUrl } = added.server;
  const undo: StackUndo = {
    type: 'removeServer',
    service: added.service,
    hostname,
    port,
    baseUrl,
    bookService,
  };

  const outcome = await makeChange(
    {
      kind: 'connect',
      app: toChangeApp(entry),
      values: serverValues(added),
      by,
      undo,
    },
    {},
    async () => {
      const made = { undo: { ...undo, id: await saveServer(added) } };
      if (bookService) {
        try {
          await setBookService(bookService.after);
        } catch (e) {
          throw new PartlyMadeError(e, made);
        }
      }
      return made;
    }
  );

  if (outcome.state === 'done') {
    entry.saved = { service: added.service, name: added.server.name };
    outcome.notes = [
      ...(added.server.isDefault ? [] : ['not_default' as const]),
      ...(added.service === 'chaptarr' &&
      getSettings().bookService === 'lazylibrarian'
        ? ['book_service_unchanged' as const]
        : []),
    ];
  }
  return outcome;
};

const listInDirectory = async (by: StackChange['by']): Promise<StepOutcome> => {
  const status = await getDirectoryStatus();
  if (status.enabled) {
    return { state: 'already' };
  }
  // Said before anything is written down, the way the switch does
  if (status.applicationUrlMissing) {
    throw new StackStepError('application_url_missing');
  }
  if (status.plexMissing) {
    throw new StackStepError('plex_missing');
  }

  return makeChange(
    {
      kind: 'nobookendsDirectory',
      values: [{ key: 'listed', before: false, after: true }],
      by,
      undo: { type: 'directory' },
    },
    {},
    async () => {
      const result = await setDirectoryListing(true);
      if (result.refused) {
        throw new NotMadeError(new StackStepError(result.refused));
      }
      const error = result.status.lastResult?.error;
      if (error) {
        // It is on, and the daily job tries again
        throw new PartlyMadeError(
          new StackStepError('directory_failed', error)
        );
      }
    }
  );
};

const nzbgetExtras = (jobs: Job[]): NzbgetExtra[] =>
  jobs.map((job) => job.item.kind as NzbgetExtra);

/** Does one job, or all of one NZBGet together, since they share a restart */
const work = async (
  jobs: Job[],
  known: DiscoveredEntry[],
  by: StackChange['by'],
  options: StackApplyOptions
): Promise<StepOutcome[]> => {
  const [{ item, app, target }] = jobs;
  const arrs = known.map((entry) => ({ kind: entry.app.kind }));

  if (item.kind === 'nobookendsDirectory') {
    return [await listInDirectory(by)];
  }
  if (!app) {
    throw new StackStepError('unexpected');
  }

  switch (item.kind) {
    case 'connect':
      return [await connectApp(app, item.choices, by)];
    case 'failedDownloadHandling':
      return [await turnOnDownloadHandling(connectionOf(app), by)];
    case 'prowlarrLink':
    case 'prowlarrFullSync': {
      if (!target) {
        throw new StackStepError('unexpected');
      }
      return [
        item.kind === 'prowlarrLink'
          ? await linkToProwlarr(connectionOf(app), connectionOf(target), {
              known: arrs,
              by,
              appUrl: item.appUrl,
              prowlarrUrl: item.prowlarrUrl,
            })
          : await keepProwlarrInSync(connectionOf(app), toChangeApp(target), {
              known: arrs,
              by,
            }),
      ];
    }
    case 'nzbgetFakeDetector':
    case 'nzbgetFileNames': {
      const outcomes = await setUpNzbget(
        {
          name: app.name,
          url: app.app.url,
          addresses: app.app.addresses,
          username: app.app.login?.username ?? '',
          password: app.app.login?.password ?? '',
        },
        nzbgetExtras(jobs),
        {
          by,
          extensionList: options.extensionList ?? officialExtensions,
          timing: options.nzbgetTiming,
        }
      );
      return nzbgetExtras(jobs).map(
        (extra) => outcomes[extra] ?? { state: 'failed', reason: 'unexpected' }
      );
    }
  }
};

const isNzbget = (job: Job): boolean =>
  job.item.kind === 'nzbgetFakeDetector' || job.item.kind === 'nzbgetFileNames';

const report = (step: StackApplyStep, outcome: StepOutcome): void => {
  step.state = outcome.state;
  step.reason = outcome.reason;
  step.detail = outcome.detail;
  step.notes = outcome.notes?.length ? outcome.notes : undefined;
  step.change = outcome.change && toPublicChange(outcome.change);

  logger.log(outcome.state === 'failed' ? 'warn' : 'info', 'Stack step', {
    label: 'Stack',
    step: step.kind,
    app: step.target?.name ?? step.app?.name,
    result: outcome.state,
    reason: outcome.reason,
    detail: outcome.detail,
  });
};

/**
 * Starts working on the list and answers with the run right away. Throws,
 * without having changed anything, when the list cannot be worked on.
 */
export const startStackApply = (
  discoveryId: string,
  items: StackApplyItem[],
  by?: StackChange['by'],
  options: StackApplyOptions = {}
): StackApplyRun => {
  const apps = getDiscovery(discoveryId);
  if (!apps) {
    throw new StackRequestError(
      404,
      'That search has expired. Look for your apps again.'
    );
  }
  const jobs = planJobs(apps, items);
  const done = takeTurn();

  const known = [...apps.values()].filter(
    (entry) => !!prowlarrImplementation(entry.app.kind)
  );
  const run: StackApplyRun = {
    id: randomUUID(),
    running: true,
    startedAt: new Date().toISOString(),
    steps: jobs.map((job) => job.step),
  };
  current = run;

  const workThrough = async () => {
    const waiting = [...jobs];
    while (waiting.length > 0) {
      const [first] = waiting;
      const together = isNzbget(first)
        ? waiting.filter((job) => isNzbget(job) && job.app === first.app)
        : [first];
      together.forEach((job) => {
        waiting.splice(waiting.indexOf(job), 1);
        job.step.state = 'running';
      });

      let outcomes: StepOutcome[];
      try {
        outcomes = await work(together, known, by, options);
      } catch (e) {
        const failed: StepOutcome = { state: 'failed', ...failureOf(e) };
        outcomes = together.map(() => failed);
      }
      together.forEach((job, index) => report(job.step, outcomes[index]));
    }
  };

  runInBackground(
    workThrough().finally(() => {
      run.running = false;
      run.finishedAt = new Date().toISOString();
      done();
    })
  );
  return run;
};
