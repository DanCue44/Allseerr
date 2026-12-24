import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { BookService } from '@server/constants/bookService';
import type { ServiceListKey } from '@server/lib/serviceSettings';
import type { StackAppKind } from '@server/lib/stack/apps';
import logger from '@server/logger';

/**
 * The record of what the "Connect your stack" flow changed. A change is
 * written down before it is made, with the values it found and how to put
 * them back, so every change can be undone later, also after a restart.
 *
 * No key or password is ever written here. Undoing a change in an app that
 * is not saved in Allseerr needs that app's login again: it is kept in
 * memory for an hour after the change, and asked for after that.
 */

export type StackChangeKind =
  | 'connect'
  | 'prowlarrLink'
  | 'prowlarrFullSync'
  | 'failedDownloadHandling'
  | 'nzbgetFakeDetector'
  | 'nzbgetFileNames'
  | 'nobookendsDirectory'
  /** An app Allseerr installed */
  | 'install';

export interface StackChangeApp {
  kind: StackAppKind;
  name: string;
  url: string;
}

/** One setting: what it was and what it was set to. Never a secret. */
export interface StackChangeValue {
  key: string;
  /** A name from the app itself, such as a download client's */
  label?: string;
  before?: string | number | boolean | null;
  after?: string | number | boolean | null;
}

export interface NzbgetOptionChange {
  name: string;
  /** Null for an option that was not in the config file */
  before: string | null;
  after: string;
}

/**
 * How a change is put back. Kept on the server. The app it is about is the
 * change's own `app`.
 */
export type StackUndo =
  | {
      type: 'removeServer';
      service: ServiceListKey;
      /** Missing until the server is saved */
      id?: number;
      hostname: string;
      port: number;
      baseUrl?: string;
      /** The book service before and after, when connecting changed it */
      bookService?: {
        before: BookService | null;
        after: BookService;
      };
    }
  | {
      type: 'deleteProwlarrApplication';
      /** Missing until Prowlarr has added it */
      applicationId?: number;
      name: string;
      implementation: string;
      /** The arr that was linked */
      arr: { url: string; apiVersion: 'v1' | 'v3' };
      /**
       * Prowlarr's address as the arr knows it. The indexers Prowlarr adds
       * to the arr start with it, which is how Undo finds them.
       */
      prowlarrUrl: string;
      /** The indexers the arr had before the link, which Undo leaves alone */
      indexersBefore: number[];
    }
  | {
      type: 'setProwlarrSyncLevel';
      applicationId: number;
      name: string;
      implementation: string;
      before: string;
      after: string;
    }
  | {
      type: 'arrDownloadHandling';
      apiVersion: 'v1' | 'v3';
      /** The switches that were off and were turned on */
      config: string[];
      /** The download clients that were turned on */
      clients: number[];
    }
  | {
      type: 'nzbgetOptions';
      username: string;
      options: NzbgetOptionChange[];
    }
  | {
      type: 'nzbgetFakeDetector';
      username: string;
      /** The lists it was added to: Extensions, Category1.Extensions */
      lists: NzbgetOptionChange[];
      /** Whether Allseerr installed the extension, so Undo may delete it */
      installed: boolean;
      /** The folder for extensions, when it was moved for the install */
      folder?: NzbgetOptionChange;
    }
  | { type: 'directory' }
  /** An installed app is removed where the other apps are, not from here */
  | { type: 'none' };

export interface StackChange {
  id: string;
  kind: StackChangeKind;
  /** The app the change was made in */
  app?: StackChangeApp;
  /** The app the change is about, when that is another one (a linked arr) */
  target?: StackChangeApp;
  values: StackChangeValue[];
  /**
   * `pending` from the moment it is written down until the app confirmed
   * it. A change that stays pending was interrupted and may be half made.
   */
  state: 'pending' | 'applied' | 'undone';
  createdAt: string;
  undoneAt?: string;
  by?: { id: number; name: string };
  undo: StackUndo;
}

/** A change as the browser sees it */
export type PublicStackChange = Omit<StackChange, 'undo'>;

export const toPublicChange = (change: StackChange): PublicStackChange => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { undo, ...rest } = change;
  return rest;
};

export const STACK_CHANGES_PATH = process.env.CONFIG_DIRECTORY
  ? `${process.env.CONFIG_DIRECTORY}/stack-changes.json`
  : path.join(__dirname, '../../../config/stack-changes.json');

const CHANGES_KEPT = 200;

let loaded: StackChange[] | undefined;
let loading: Promise<StackChange[]> | undefined;
let writing: Promise<void> = Promise.resolve();

const readChanges = async (): Promise<StackChange[]> => {
  let text: string;
  try {
    text = await fs.readFile(STACK_CHANGES_PATH, 'utf-8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    // Without the record nothing may be changed, so this has to be heard
    throw e;
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed as StackChange[];
    }
  } catch {
    // Damaged: set aside below
  }

  // Kept next to the new one: it may hold how to undo something
  const aside = `${STACK_CHANGES_PATH}.${Date.now()}.damaged`;
  await fs.rename(STACK_CHANGES_PATH, aside);
  logger.warn('The record of stack changes was damaged and was set aside', {
    label: 'Stack',
    file: aside,
  });
  return [];
};

const load = async (): Promise<StackChange[]> => {
  if (loaded) {
    return loaded;
  }
  loading ??= readChanges().finally(() => {
    loading = undefined;
  });
  const changes = await loading;
  loaded ??= changes;
  return loaded;
};

const save = (): Promise<void> => {
  const next = writing.then(async () => {
    const tmp = `${STACK_CHANGES_PATH}.tmp`;
    await fs.mkdir(path.dirname(STACK_CHANGES_PATH), { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(loaded ?? [], null, 1));
    await fs.rename(tmp, STACK_CHANGES_PATH);
  });
  // A failed write must not block the ones after it
  writing = next.catch(() => undefined);
  return next;
};

/** Every change, newest first */
export const listStackChanges = async (): Promise<StackChange[]> =>
  [...(await load())].reverse();

export const getStackChange = async (
  id: string
): Promise<StackChange | undefined> =>
  (await load()).find((change) => change.id === id);

/**
 * Writes a change down before it is made. It is on disk when this returns;
 * when it cannot be written this throws, and the change must not be made.
 */
export const recordStackChange = async (
  change: Omit<StackChange, 'id' | 'state' | 'createdAt'>
): Promise<StackChange> => {
  const changes = await load();
  const recorded: StackChange = {
    ...change,
    id: randomUUID(),
    state: 'pending',
    createdAt: new Date().toISOString(),
  };
  changes.push(recorded);
  // The oldest go first, but never one that can still be undone
  while (changes.length > CHANGES_KEPT) {
    const oldest = changes.findIndex((entry) => entry.state === 'undone');
    if (oldest === -1) {
      break;
    }
    changes.splice(oldest, 1);
  }
  try {
    await save();
  } catch (e) {
    changes.splice(changes.indexOf(recorded), 1);
    throw e;
  }
  return recorded;
};

/** Saves what was changed in a record this module handed out */
export const updateStackChange = async (
  id: string,
  update: Partial<Pick<StackChange, 'state' | 'values' | 'undo' | 'undoneAt'>>
): Promise<StackChange | undefined> => {
  const change = (await load()).find((entry) => entry.id === id);
  if (!change) {
    return undefined;
  }
  Object.assign(change, update);
  await save();
  return change;
};

/** Takes back a record of a change that was never made */
export const dropStackChange = async (id: string): Promise<void> => {
  const changes = await load();
  const index = changes.findIndex((entry) => entry.id === id);
  if (index !== -1) {
    changes.splice(index, 1);
    await save();
  }
};

/** Forgets everything, on disk too (tests) */
export const clearStackChanges = async (): Promise<void> => {
  loaded = [];
  [...logins.keys()].forEach(forgetLogins);
  await save();
};

/** Reads the file again on the next call (tests) */
export const reloadStackChanges = (): void => {
  loaded = undefined;
};

/**
 * The logins needed to undo a change in an app that is not saved in
 * Allseerr. In memory only, and gone an hour after the change.
 */
export interface StackLogin {
  apiKey?: string;
  password?: string;
  /** The addresses the app was checked at, when Allseerr found it itself */
  addresses?: string[];
}
export interface StackLogins {
  /** The app the change was made in */
  app?: StackLogin;
  /** The arr a Prowlarr link is about */
  target?: StackLogin;
}

const LOGIN_LIFETIME = 60 * 60 * 1000;
const logins = new Map<
  string,
  { logins: StackLogins; timer: NodeJS.Timeout }
>();

export const forgetLogins = (changeId: string): void => {
  const entry = logins.get(changeId);
  if (entry) {
    clearTimeout(entry.timer);
    logins.delete(changeId);
  }
};

export const rememberLogins = (changeId: string, kept: StackLogins): void => {
  forgetLogins(changeId);
  const timer = setTimeout(() => logins.delete(changeId), LOGIN_LIFETIME);
  // Not worth keeping the process alive for
  timer.unref();
  logins.set(changeId, { logins: kept, timer });
};

export const recallLogins = (changeId: string): StackLogins =>
  logins.get(changeId)?.logins ?? {};
