import type { StackChange, StackUndo } from '@server/lib/stack/changes';
import type { ConnectedArr } from '@server/lib/stack/checks';
import {
  findProwlarrLink,
  prowlarrImplementation,
} from '@server/lib/stack/checks';
import { freeName } from '@server/lib/stack/connect';
import type { ArrConnection } from '@server/lib/stack/inspect';
import {
  ArrReader,
  ArrWriter,
  fieldValue,
  jsonList,
  toProwlarrApplication,
} from '@server/lib/stack/inspect';
import { StackStepError, failureOf } from '@server/lib/stack/outcome';
import type { StackNote, StepOutcome } from '@server/lib/stack/steps';
import { confirmChange, makeChange } from '@server/lib/stack/steps';
import logger from '@server/logger';

/**
 * Linking an arr to Prowlarr, keeping a link in sync, and undoing both.
 *
 * Prowlarr tests a link before it saves it: it calls the arr, and has the
 * arr call it back. After that it adds its indexers to the arr by itself.
 */

type Json = Record<string, unknown>;

export interface NamedConnection extends ArrConnection {
  /** What the page calls the app */
  name: string;
  /** What it is saved as in another app, when that is not the same */
  ownName?: string;
}

// Prowlarr only answers after it has tried the link from both sides
const LINK_TIMEOUT = 60000;

const numberId = (item: Json | undefined): number | undefined =>
  typeof item?.id === 'number' ? item.id : undefined;

const indexerIds = async (reader: ArrReader): Promise<number[]> =>
  jsonList(await reader.get<unknown>('indexer')).flatMap(
    (indexer) => numberId(indexer) ?? []
  );

/**
 * The address arrs reach Prowlarr at. The one its links already use is known
 * to work for them; otherwise it is the one Allseerr uses.
 */
const prowlarrAddress = (applications: Json[], fallback: string): string => {
  const inUse = applications.flatMap(
    (application) => toProwlarrApplication(application).prowlarrUrl ?? []
  );
  const times = (address: string) =>
    inUse.filter((other) => other === address).length;
  return [...inUse].sort((a, b) => times(b) - times(a))[0] ?? fallback;
};

const withField = (application: Json, values: Record<string, string>): Json => {
  const fields = jsonList(application.fields).map((field) => {
    const name = Object.keys(values).find(
      (key) => key.toLowerCase() === String(field.name).toLowerCase()
    );
    return name ? { ...field, value: values[name] } : field;
  });
  return { ...application, fields };
};

export const linkToProwlarr = async (
  prowlarr: NamedConnection,
  arr: NamedConnection,
  options: {
    /** Every arr of the stack, to tell whose link a link is */
    known: Pick<ConnectedArr, 'kind'>[];
    by?: StackChange['by'];
    /** The arr as Prowlarr reaches it, when Allseerr's address is no good */
    appUrl?: string;
    /** Prowlarr as the arr reaches it, for the same reason */
    prowlarrUrl?: string;
  }
): Promise<StepOutcome> => {
  const api = new ArrWriter(prowlarr, LINK_TIMEOUT);
  const applications = jsonList(await api.get<unknown>('applications'));
  const existing = findProwlarrLink(
    applications.map(toProwlarrApplication),
    arr,
    options.known
  );
  if (existing) {
    return {
      state: 'already',
      notes: existing.syncLevel === 'fullSync' ? [] : ['not_full_sync'],
    };
  }

  const implementation = prowlarrImplementation(arr.kind);
  const template = jsonList(await api.get<unknown>('applications/schema')).find(
    (entry) => entry.implementation === implementation
  );
  if (!implementation || !template) {
    throw new StackStepError('not_supported');
  }

  const name = freeName(
    arr.ownName ?? arr.name,
    applications.map((application) => String(application.name ?? ''))
  );
  const appUrl = options.appUrl ?? arr.url;
  const prowlarrUrl =
    options.prowlarrUrl ?? prowlarrAddress(applications, prowlarr.url);
  const undo: Extract<StackUndo, { type: 'deleteProwlarrApplication' }> = {
    type: 'deleteProwlarrApplication',
    name,
    implementation,
    arr: { url: arr.url, apiVersion: arr.apiVersion },
    prowlarrUrl,
    indexersBefore: await indexerIds(new ArrReader(arr)),
  };

  return makeChange(
    {
      kind: 'prowlarrLink',
      app: { kind: 'prowlarr', name: prowlarr.name, url: prowlarr.url },
      target: { kind: arr.kind, name: arr.name, url: arr.url },
      values: [
        { key: 'application', after: name },
        { key: 'syncLevel', after: 'fullSync' },
        { key: 'appUrl', after: appUrl },
        { key: 'prowlarrUrl', after: prowlarrUrl },
      ],
      by: options.by,
      undo,
    },
    {
      app: { apiKey: prowlarr.apiKey, addresses: prowlarr.addresses },
      target: { apiKey: arr.apiKey, addresses: arr.addresses },
    },
    async () => {
      const added = await api.post<Json>('applications', {
        ...withField(template, {
          baseUrl: appUrl,
          prowlarrUrl,
          apiKey: arr.apiKey,
        }),
        name,
        syncLevel: 'fullSync',
        tags: [],
      });
      // From here on the link exists, whatever happens to the reading back
      const made = { undo: { ...undo, applicationId: numberId(added) } };
      await confirmChange(
        async () =>
          !!(await api.getOptional(`applications/${made.undo.applicationId}`)),
        made
      );
      return made;
    }
  );
};

/** Sets the sync level of a link, and nothing else in it */
const setSyncLevel = async (
  api: ArrWriter,
  application: Json,
  syncLevel: string
): Promise<void> => {
  await api.put(`applications/${numberId(application)}`, {
    ...application,
    syncLevel,
  });
};

const hasSyncLevel = async (
  api: ArrWriter,
  application: Json,
  syncLevel: string
): Promise<boolean> =>
  (await api.get<Json>(`applications/${numberId(application)}`)).syncLevel ===
  syncLevel;

export const keepProwlarrInSync = async (
  prowlarr: NamedConnection,
  arr: ConnectedArr,
  options: { known: Pick<ConnectedArr, 'kind'>[]; by?: StackChange['by'] }
): Promise<StepOutcome> => {
  const api = new ArrWriter(prowlarr, LINK_TIMEOUT);
  const applications = jsonList(await api.get<unknown>('applications'));
  const link = findProwlarrLink(
    applications.map(toProwlarrApplication),
    arr,
    options.known
  );
  const application = applications.find(
    (entry) => numberId(entry) === link?.id
  );
  if (!link || !application) {
    throw new StackStepError('not_linked');
  }
  if (link.syncLevel === 'fullSync') {
    return { state: 'already' };
  }

  return makeChange(
    {
      kind: 'prowlarrFullSync',
      app: { kind: 'prowlarr', name: prowlarr.name, url: prowlarr.url },
      target: { kind: arr.kind, name: arr.name, url: arr.url },
      values: [{ key: 'syncLevel', before: link.syncLevel, after: 'fullSync' }],
      by: options.by,
      undo: {
        type: 'setProwlarrSyncLevel',
        applicationId: link.id,
        name: link.name,
        implementation: link.implementation,
        before: link.syncLevel,
        after: 'fullSync',
      },
    },
    { app: { apiKey: prowlarr.apiKey, addresses: prowlarr.addresses } },
    async () => {
      await setSyncLevel(api, application, 'fullSync');
      await confirmChange(() => hasSyncLevel(api, application, 'fullSync'));
    }
  );
};

/** The indexers of an arr that Prowlarr put there since the link was made */
const indexersFromLink = async (
  reader: ArrReader,
  undo: Extract<StackUndo, { type: 'deleteProwlarrApplication' }>
): Promise<number[]> => {
  const prefix = `${undo.prowlarrUrl.replace(/\/+$/, '')}/`;
  return jsonList(await reader.get<unknown>('indexer')).flatMap((indexer) => {
    const id = numberId(indexer);
    const address = fieldValue(indexer, 'baseUrl');
    return id !== undefined &&
      !undo.indexersBefore.includes(id) &&
      typeof address === 'string' &&
      address.startsWith(prefix) &&
      /^\d+\/?$/.test(address.slice(prefix.length))
      ? [id]
      : [];
  });
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Prowlarr fills a new link in the background. When it is undone right away
// that is still going on, so the arr is looked at again until it is quiet.
const FRESH_LINK = 2 * 60 * 1000;
const LOOKS_AT_MOST = 6;

export const unlinkFromProwlarr = async (
  undo: Extract<StackUndo, { type: 'deleteProwlarrApplication' }>,
  prowlarr: ArrConnection,
  options: {
    /** The arr that was linked, when its key is at hand */
    arr?: ArrConnection;
    linkedAt: Date;
    /** Between two looks at the arr */
    pause?: number;
  }
): Promise<StackNote[]> => {
  const notes: StackNote[] = [];
  const api = new ArrWriter(prowlarr, LINK_TIMEOUT);
  const links = jsonList(await api.get<unknown>('applications')).filter(
    (application) => application.implementation === undo.implementation
  );
  const link = links.find((application) =>
    undo.applicationId !== undefined
      ? application.id === undo.applicationId
      : application.name === undo.name
  );
  if (link) {
    await api.delete(`applications/${numberId(link)}`);
  } else {
    notes.push('already_gone');
    if (links.length > 0) {
      // Somebody may have linked it again themselves. The indexers are that
      // link's by now, and cannot be told apart from the first one's.
      return [...notes, 'indexers_left'];
    }
  }

  // Prowlarr leaves the indexers it added behind when a link is deleted
  if (!options.arr) {
    return [...notes, 'indexers_left'];
  }
  try {
    const arr = new ArrWriter(options.arr);
    const fresh = Date.now() - options.linkedAt.getTime() < FRESH_LINK;
    for (let look = 1; look <= (fresh ? LOOKS_AT_MOST : 1); look++) {
      const added = await indexersFromLink(arr, undo);
      if (look > 1 && added.length === 0) {
        break;
      }
      for (const id of added) {
        await arr.delete(`indexer/${id}`);
      }
      if (fresh && look < LOOKS_AT_MOST) {
        await wait(options.pause ?? 2000);
      }
    }
  } catch (e) {
    logger.warn('The indexers of a removed Prowlarr link were left behind', {
      label: 'Stack',
      reason: failureOf(e).reason,
    });
    notes.push('indexers_left');
  }
  return notes;
};

export const restoreSyncLevel = async (
  undo: Extract<StackUndo, { type: 'setProwlarrSyncLevel' }>,
  prowlarr: ArrConnection
): Promise<StackNote[]> => {
  const api = new ArrWriter(prowlarr, LINK_TIMEOUT);
  const application = await api.getOptional<Json>(
    `applications/${undo.applicationId}`
  );
  if (!application || application.implementation !== undo.implementation) {
    return ['already_gone'];
  }
  if (application.syncLevel !== undo.after) {
    return ['changed_since'];
  }
  await setSyncLevel(api, application, undo.before);
  if (!(await hasSyncLevel(api, application, undo.before))) {
    throw new StackStepError('not_confirmed');
  }
  return [];
};
