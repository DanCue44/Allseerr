import type { InstallKind } from '@server/lib/stack/catalog';
import { isInstallKind } from '@server/lib/stack/catalog';
import { isLocalAddress } from '@server/lib/stack/network';
import { isIP } from 'node:net';

/**
 * Reads what the installer says about itself. It writes one line per step
 * into a file in Allseerr's config folder. Anything that is not a line the
 * installer writes is skipped, and nothing in it is trusted beyond that: an
 * address has to be a local one, a name has to look like one.
 */

/** Why the installer stopped before it had done everything */
export type InstallStop =
  | 'old'
  | 'root'
  | 'server'
  | 'unraid'
  | 'compose'
  | 'home'
  | 'docker'
  | 'ports'
  | 'taken'
  | 'room'
  | 'folder';

/** Why one app was left out while the others went on */
export type InstallFailure = 'download' | 'start' | 'create';

/** Something the installer found in its way. Without an app: a folder. */
export interface TakenThing {
  app?: InstallKind;
  what: 'name' | 'template' | 'folder' | 'place' | 'port' | 'stack';
  value: string;
  /** A port: the container that has it, when it is one */
  owner?: string;
}

export interface InstallReport {
  /** The installer has been heard */
  heard: boolean;
  /** The server's own address in its network */
  address?: string;
  /** The Docker network the apps share with Allseerr, when there is one */
  network?: string;
  /** Creating things has begun */
  creating: boolean;
  stopped?: InstallStop;
  taken: TakenThing[];
  /** Every port the server has in use, when something was taken */
  usedPorts: number[];
  /** MB: what Docker has left, and what is needed */
  room?: { free: number; needed: number };
  apps: Partial<
    Record<
      InstallKind,
      | { state: 'downloading' | 'installing' | 'started' }
      | { state: 'failed'; reason: InstallFailure }
    >
  >;
  done: boolean;
}

const STOPS: InstallStop[] = [
  'old',
  'root',
  'server',
  'unraid',
  'compose',
  'home',
  'docker',
  'ports',
  'taken',
  'room',
  'folder',
];
const TAKEN: TakenThing['what'][] = [
  'name',
  'template',
  'folder',
  'place',
  'port',
  'stack',
];
const CONTAINER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MOST_LINES = 2000;

const oneOf = <T extends string>(list: T[], value: string): T | undefined =>
  list.find((entry) => entry === value);

const toPort = (value: string): number | undefined => {
  const port = /^\d{1,5}$/.test(value) ? Number(value) : 0;
  return port > 0 && port < 65536 ? port : undefined;
};

export const parseInstallReport = (text: string): InstallReport => {
  const report: InstallReport = {
    heard: false,
    creating: false,
    taken: [],
    usedPorts: [],
    apps: {},
    done: false,
  };

  for (const line of text.split('\n').slice(0, MOST_LINES)) {
    const [word, first = '', ...rest] = line.trim().split(' ');
    switch (word) {
      case 'running':
        // A new start: what the one before ran into is settled or said again
        report.heard = true;
        report.stopped = undefined;
        report.taken = [];
        report.usedPorts = [];
        report.room = undefined;
        break;
      case 'looking':
        if (isIP(first) === 4 && isLocalAddress(first)) {
          report.address = first;
        }
        break;
      case 'network':
        report.network =
          first !== '-' && CONTAINER.test(first) ? first : undefined;
        break;
      case 'folders':
        report.creating = true;
        break;
      case 'taken': {
        const what = oneOf(TAKEN, rest[0] ?? '');
        const value = rest.slice(1).join(' ');
        if (!what || !value || (first !== '-' && !isInstallKind(first))) {
          break;
        }
        const [port, owner = ''] = value.split(' ');
        report.taken.push({
          ...(isInstallKind(first) ? { app: first } : {}),
          what,
          value: (what === 'port' ? port : value).slice(0, 300),
          ...(what === 'port' && CONTAINER.test(owner) ? { owner } : {}),
        });
        break;
      }
      case 'used':
        report.usedPorts = [first, ...rest].flatMap(
          (value) => toPort(value) ?? []
        );
        break;
      case 'room':
        if (/^\d+$/.test(first) && /^\d+$/.test(rest[0] ?? '')) {
          report.room = { free: Number(first), needed: Number(rest[0]) };
        }
        break;
      case 'stopped':
        report.heard = true;
        report.stopped = oneOf(STOPS, first) ?? 'server';
        break;
      case 'downloading':
      case 'installing':
      case 'started':
        if (isInstallKind(first)) {
          report.apps[first] = { state: word };
        }
        break;
      case 'failed':
        if (isInstallKind(first)) {
          report.apps[first] = {
            state: 'failed',
            reason:
              oneOf<InstallFailure>(
                ['download', 'start', 'create'],
                rest[0] ?? ''
              ) ?? 'create',
          };
        }
        break;
      case 'done':
        report.done = true;
        break;
    }
  }
  return report;
};
