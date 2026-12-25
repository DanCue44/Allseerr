import type { InstallKind, InstallPlatform } from '@server/lib/stack/catalog';
import { portsToTry } from '@server/lib/stack/installPlan';
import {
  getDefaultGateway,
  isInContainer,
  mapLimit,
} from '@server/lib/stack/network';
import { readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { hostname } from 'node:os';

/** The server Allseerr runs on, as far as it can be seen from the inside */
export interface InstallTarget {
  platform: InstallPlatform;
  /** Allseerr's own container, by name or id: the line to paste needs it */
  container: string;
}

const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/**
 * Unraid tells its containers their name. Elsewhere the host name is the
 * container's id, unless somebody changed it; then the files Docker mounts
 * into every container carry the id in their path. Without any of these
 * there is no line to paste, and nothing about installing is shown.
 */
export const getInstallTarget = async (): Promise<
  InstallTarget | undefined
> => {
  const name = process.env.HOST_CONTAINERNAME?.trim();
  if (name && CONTAINER_NAME.test(name)) {
    return {
      platform:
        process.env.HOST_OS?.trim().toLowerCase() === 'unraid'
          ? 'unraid'
          : 'docker',
      container: name,
    };
  }
  if (!(await isInContainer())) {
    return undefined;
  }
  const host = hostname();
  if (/^[0-9a-f]{12}$/.test(host)) {
    return { platform: 'docker', container: host };
  }
  try {
    const mounts = await readFile('/proc/self/mountinfo', 'utf8');
    const id = /\/containers\/([0-9a-f]{64})\/hostname/.exec(mounts)?.[1];
    return id ? { platform: 'docker', container: id.slice(0, 12) } : undefined;
  } catch {
    return undefined;
  }
};

const answers = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 500 });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });

/**
 * Which of the ports these apps would get answer already, seen from the
 * inside. Only a first guess to fill in the list with: the installer looks
 * again on the server before it does anything.
 */
export const findTakenPorts = async (
  apps: InstallKind[],
  typed: number[] = []
): Promise<Set<number>> => {
  const host = (await isInContainer())
    ? await getDefaultGateway()
    : '127.0.0.1';
  if (!host) {
    return new Set();
  }
  const ports = [...new Set([...portsToTry(apps), ...typed])];
  const open = await mapLimit(ports, 16, (port) => answers(host, port));
  return new Set(ports.filter((_, index) => open[index]));
};
