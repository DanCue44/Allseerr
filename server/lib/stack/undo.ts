import { sameServiceUrl } from '@server/api/cleanuparr';
import { setDirectoryListing } from '@server/lib/nobookendsDirectory';
import { removeServiceServer } from '@server/lib/serviceSettings';
import type { DVRSettings } from '@server/lib/settings';
import { getSettings } from '@server/lib/settings';
import { StackRequestError, takeTurn } from '@server/lib/stack/apply';
import type { StackAppKind } from '@server/lib/stack/apps';
import type {
  PublicStackChange,
  StackChange,
  StackLogin,
  StackUndo,
} from '@server/lib/stack/changes';
import {
  forgetLogins,
  getStackChange,
  recallLogins,
  toPublicChange,
  updateStackChange,
} from '@server/lib/stack/changes';
import { savedArrConnections } from '@server/lib/stack/checks';
import { setBookService } from '@server/lib/stack/connect';
import { restoreDownloadHandling } from '@server/lib/stack/downloadHandling';
import type { ArrConnection } from '@server/lib/stack/inspect';
import type { HostLookup } from '@server/lib/stack/network';
import {
  buildOrigin,
  parseAddress,
  resolveLocalHost,
} from '@server/lib/stack/network';
import type { NzbgetTiming } from '@server/lib/stack/nzbgetSetup';
import { restoreNzbget } from '@server/lib/stack/nzbgetSetup';
import type { StackFailure } from '@server/lib/stack/outcome';
import { StackStepError, failureOf } from '@server/lib/stack/outcome';
import { probeOrigin } from '@server/lib/stack/probe';
import {
  restoreSyncLevel,
  unlinkFromProwlarr,
} from '@server/lib/stack/prowlarr';
import type { StackNote } from '@server/lib/stack/steps';
import logger from '@server/logger';

/**
 * Undoing one change of the stack flow. Only what Allseerr set is put back:
 * a value that somebody changed again since is theirs and is left alone.
 */

export interface UndoOutcome {
  state: 'undone' | 'failed';
  /** `login_needed`: ask for the app's key or password and try again */
  reason?: StackFailure;
  detail?: string;
  notes?: StackNote[];
  change: PublicStackChange;
}

export interface StackUndoOptions {
  nzbgetTiming?: NzbgetTiming;
  /** Between two looks at an arr whose link is taken away */
  pause?: number;
  lookup?: HostLookup;
}

/** The login the admin typed for this undo */
export interface UndoLogin {
  apiKey?: string;
  username?: string;
  password?: string;
}

/**
 * The key of an arr or Prowlarr: the one in memory since the change, the one
 * Allseerr has saved, or the one the app still hands to local addresses.
 */
const keyFor = async (
  url: string,
  remembered: StackLogin | undefined,
  lookup?: HostLookup
): Promise<Pick<ArrConnection, 'apiKey' | 'addresses'> | undefined> => {
  if (remembered?.apiKey) {
    return { apiKey: remembered.apiKey, addresses: remembered.addresses };
  }
  const saved = savedArrConnections().find((connection) =>
    sameServiceUrl(connection.url, url)
  );
  if (saved) {
    return { apiKey: saved.apiKey };
  }

  const address = parseAddress(url);
  if (!address?.port) {
    return undefined;
  }
  const addresses = await resolveLocalHost(address.host, lookup);
  if (addresses.length === 0) {
    return undefined;
  }
  const app = await probeOrigin(
    buildOrigin(address.protocol, address.host, address.port),
    { basePath: address.basePath || undefined, addresses }
  );
  return app?.apiKey ? { apiKey: app.apiKey, addresses } : undefined;
};

const removeServer = async (
  undo: Extract<StackUndo, { type: 'removeServer' }>
): Promise<StackNote[]> => {
  const notes: StackNote[] = [];
  const settings = getSettings();
  const servers = settings[undo.service] as DVRSettings[];
  const isAt = (server: DVRSettings) =>
    server.hostname === undo.hostname &&
    server.port === undo.port &&
    (server.baseUrl ?? '') === (undo.baseUrl ?? '');
  const server = servers.find((entry) =>
    undo.id === undefined ? isAt(entry) : entry.id === undo.id
  );

  if (!server) {
    notes.push('already_gone');
  } else if (!isAt(server)) {
    // It was given another address since, so it is another server by now
    return ['changed_since'];
  } else {
    await removeServiceServer(undo.service, server.id);
  }

  // Another book server may be the Talearr the setting is right for
  if (
    undo.bookService &&
    settings.chaptarr.length === 0 &&
    settings.main.bookService === undo.bookService.after
  ) {
    await setBookService(undo.bookService.before);
  }
  return notes;
};

const putBack = async (
  change: StackChange,
  given: UndoLogin,
  options: StackUndoOptions
): Promise<StackNote[]> => {
  const { undo } = change;
  if (undo.type === 'removeServer') {
    return removeServer(undo);
  }
  if (undo.type === 'directory') {
    await setDirectoryListing(false);
    return [];
  }

  const { app } = change;
  if (!app || undo.type === 'none') {
    throw new StackStepError('unexpected');
  }
  const remembered = recallLogins(change.id);

  if (undo.type === 'nzbgetOptions' || undo.type === 'nzbgetFakeDetector') {
    const password = given.password ?? remembered.app?.password;
    if (password === undefined) {
      throw new StackStepError('login_needed');
    }
    return restoreNzbget(
      undo,
      {
        url: app.url,
        username: given.username ?? undo.username,
        password,
        addresses: remembered.app?.addresses,
      },
      options.nzbgetTiming
    );
  }

  const login = given.apiKey
    ? { apiKey: given.apiKey, addresses: remembered.app?.addresses }
    : await keyFor(app.url, remembered.app, options.lookup);
  if (!login) {
    throw new StackStepError('login_needed');
  }
  const connection = (
    kind: StackAppKind,
    url: string,
    apiVersion: 'v1' | 'v3',
    key: Pick<ArrConnection, 'apiKey' | 'addresses'>
  ): ArrConnection => ({ kind, url, apiVersion, ...key });

  switch (undo.type) {
    case 'arrDownloadHandling':
      return restoreDownloadHandling(
        undo,
        connection(app.kind, app.url, undo.apiVersion, login)
      );
    case 'setProwlarrSyncLevel':
      return restoreSyncLevel(
        undo,
        connection('prowlarr', app.url, 'v1', login)
      );
    case 'deleteProwlarrApplication': {
      const arrKey = await keyFor(
        undo.arr.url,
        remembered.target,
        options.lookup
      );
      return unlinkFromProwlarr(
        undo,
        connection('prowlarr', app.url, 'v1', login),
        {
          arr:
            arrKey &&
            connection(
              change.target?.kind ?? 'sonarr',
              undo.arr.url,
              undo.arr.apiVersion,
              arrKey
            ),
          linkedAt: new Date(change.createdAt),
          pause: options.pause,
        }
      );
    }
  }
};

export const undoStackChange = async (
  id: string,
  login: UndoLogin = {},
  options: StackUndoOptions = {}
): Promise<UndoOutcome> => {
  const change = await getStackChange(id);
  if (!change) {
    throw new StackRequestError(404, 'That change is not on record.');
  }
  if (change.state === 'undone') {
    return { state: 'undone', change: toPublicChange(change) };
  }

  if (change.undo.type === 'none') {
    throw new StackRequestError(
      400,
      'An installed app is removed on the server, not from here.'
    );
  }

  const done = takeTurn();
  try {
    const notes = await putBack(change, login, options);
    const undone = await updateStackChange(id, {
      state: 'undone',
      undoneAt: new Date().toISOString(),
    });
    forgetLogins(id);
    logger.info('A stack change was undone', {
      label: 'Stack',
      change: change.kind,
      app: change.target?.name ?? change.app?.name,
      notes,
    });
    return {
      state: 'undone',
      notes: notes.length > 0 ? notes : undefined,
      change: toPublicChange(undone ?? change),
    };
  } catch (e) {
    const failure = failureOf(e);
    logger.warn('A stack change could not be undone', {
      label: 'Stack',
      change: change.kind,
      app: change.target?.name ?? change.app?.name,
      ...failure,
    });
    return { state: 'failed', ...failure, change: toPublicChange(change) };
  } finally {
    done();
  }
};
