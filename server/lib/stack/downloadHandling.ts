import type { StackChange, StackUndo } from '@server/lib/stack/changes';
import type { ArrConnection } from '@server/lib/stack/inspect';
import { ArrReadError, ArrWriter, jsonList } from '@server/lib/stack/inspect';
import { StackStepError, wasRefused } from '@server/lib/stack/outcome';
import type { NamedConnection } from '@server/lib/stack/prowlarr';
import type { StackNote, StepOutcome } from '@server/lib/stack/steps';
import {
  PartlyMadeError,
  confirmChange,
  makeChange,
} from '@server/lib/stack/steps';

/**
 * Failed Download Handling: an arr drops a download that failed and looks
 * for another one. That is one or two switches of the arr itself, and one in
 * each of its download clients.
 */

type Json = Record<string, unknown>;

const SWITCHES = [
  'autoRedownloadFailed',
  'autoRedownloadFailedFromInteractiveSearch',
];
const CLIENT_SWITCH = 'removeFailedDownloads';
const CONFIG = 'config/downloadclient';
const CLIENTS = 'downloadclient';

const WRITE_TIMEOUT = 20000;

const idOf = (item: Json): number | undefined =>
  typeof item.id === 'number' ? item.id : undefined;

/**
 * Sets switches of the arr. It saves every property it is sent, so it gets
 * back what it has now with only these changed.
 */
const setSwitches = async (
  api: ArrWriter,
  switches: string[],
  value: boolean
): Promise<void> => {
  const config = await api.get<Json>(CONFIG);
  await api.put(`${CONFIG}/${idOf(config) ?? 1}`, {
    ...config,
    ...Object.fromEntries(switches.map((name) => [name, value])),
  });
};

/** Thrown when some download clients were changed and the next was not */
class ClientsError extends Error {
  constructor(
    public readonly reason: unknown,
    public readonly changed: number[]
  ) {
    super('Not every download client was changed');
  }
}

/** Sets the switch of some download clients, and nothing else in them */
const setClients = async (
  api: ArrWriter,
  ids: number[],
  value: boolean
): Promise<void> => {
  try {
    await api.put(`${CLIENTS}/bulk`, { ids, [CLIENT_SWITCH]: value });
    return;
  } catch (e) {
    // Older apps have no bulk edit
    if (
      !(e instanceof ArrReadError) ||
      (e.status !== 404 && e.status !== 405)
    ) {
      throw new ClientsError(e, []);
    }
  }

  const changed: number[] = [];
  try {
    for (const client of jsonList(await api.get<unknown>(CLIENTS))) {
      const id = idOf(client);
      if (id !== undefined && ids.includes(id)) {
        // A masked password that is sent back is kept as it is. No
        // connection test: the client is not what is being changed.
        await api.put(`${CLIENTS}/${id}?forceSave=true`, {
          ...client,
          [CLIENT_SWITCH]: value,
        });
        changed.push(id);
      }
    }
  } catch (e) {
    throw new ClientsError(e, changed);
  }
};

const switchesThatAre = (
  config: Json | undefined,
  value: boolean,
  among = SWITCHES
): string[] => among.filter((name) => config?.[name] === value);

export const turnOnDownloadHandling = async (
  arr: NamedConnection,
  by?: StackChange['by']
): Promise<StepOutcome> => {
  const api = new ArrWriter(arr, WRITE_TIMEOUT);
  const [config, clientList] = await Promise.all([
    api.getOptional<Json>(CONFIG),
    api.getOptional<unknown>(CLIENTS),
  ]);
  if (!config || typeof config.autoRedownloadFailed !== 'boolean') {
    throw new StackStepError('not_supported');
  }

  const switches = switchesThatAre(config, false);
  const clients = jsonList(clientList).flatMap((client) => {
    const id = idOf(client);
    return id !== undefined &&
      client.enable === true &&
      client[CLIENT_SWITCH] === false
      ? [{ id, name: String(client.name ?? '') }]
      : [];
  });
  if (switches.length === 0 && clients.length === 0) {
    return { state: 'already' };
  }

  const switchValues = switches.map((key) => ({
    key,
    before: false,
    after: true,
  }));
  const clientValues = clients.map((client) => ({
    key: CLIENT_SWITCH,
    label: client.name,
    before: false,
    after: true,
  }));
  const ids = clients.map((client) => client.id);
  const undo = {
    type: 'arrDownloadHandling' as const,
    apiVersion: arr.apiVersion,
    config: switches,
    clients: ids,
  };

  return makeChange(
    {
      kind: 'failedDownloadHandling',
      app: { kind: arr.kind, name: arr.name, url: arr.url },
      values: [...switchValues, ...clientValues],
      by,
      undo,
    },
    { app: { apiKey: arr.apiKey, addresses: arr.addresses } },
    async () => {
      if (switches.length > 0) {
        await setSwitches(api, switches, true);
      }
      if (ids.length > 0) {
        try {
          await setClients(api, ids, true);
        } catch (e) {
          const { reason, changed } = e as ClientsError;
          if (switches.length === 0 && changed.length === 0) {
            throw reason;
          }
          throw new PartlyMadeError(
            reason,
            // Without an answer the next one may have been changed as well
            wasRefused(reason)
              ? {
                  values: [
                    ...switchValues,
                    ...clientValues.filter((_, index) =>
                      changed.includes(ids[index])
                    ),
                  ],
                  undo: { ...undo, clients: changed },
                }
              : {}
          );
        }
      }

      await confirmChange(async () => {
        const after = await api.get<Json>(CONFIG);
        return (
          switchesThatAre(after, true, switches).length === switches.length &&
          jsonList(await api.get<unknown>(CLIENTS)).every(
            (client) =>
              !ids.includes(idOf(client) ?? -1) ||
              client[CLIENT_SWITCH] === true
          )
        );
      });
    }
  );
};

/** Turns off again what was turned on, unless somebody did so already */
export const restoreDownloadHandling = async (
  undo: Extract<StackUndo, { type: 'arrDownloadHandling' }>,
  arr: ArrConnection
): Promise<StackNote[]> => {
  const api = new ArrWriter(arr, WRITE_TIMEOUT);
  const switches = switchesThatAre(
    await api.get<Json>(CONFIG),
    true,
    undo.config
  );
  const clients = jsonList(await api.get<unknown>(CLIENTS)).flatMap(
    (client) => {
      const id = idOf(client);
      return id !== undefined &&
        undo.clients.includes(id) &&
        client[CLIENT_SWITCH] === true
        ? [id]
        : [];
    }
  );

  if (switches.length > 0) {
    await setSwitches(api, switches, false);
  }
  if (clients.length > 0) {
    await setClients(api, clients, false).catch((e: ClientsError) => {
      throw e.reason;
    });
  }

  return switches.length < undo.config.length ||
    clients.length < undo.clients.length
    ? ['changed_since']
    : [];
};
