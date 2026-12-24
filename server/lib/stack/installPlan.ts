import type { InstallKind, InstallPlatform } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';

/**
 * What an install will create, worked out from what the admin picked, and the
 * rules for everything that can be typed. All of it ends up in a script that
 * runs as root on somebody's server, so only plain values get through. The
 * script writer checks the same rules again and quotes every value on top.
 *
 * Nothing here has side effects.
 */

export interface InstallAppChoice {
  /** The container's name */
  name?: string;
  /** The port on the server */
  port?: number;
  /** Unraid: the settings folder */
  folder?: string;
}

export interface InstallChoices {
  platform: InstallPlatform;
  apps: InstallKind[];
  /** The folder on the server that every app sees as /data */
  mediaFolder?: string;
  /** Other than Unraid: where the compose file and the settings go */
  stackFolder?: string;
  changes?: Partial<Record<InstallKind, InstallAppChoice>>;
}

export interface PlannedApp {
  kind: InstallKind;
  label: string;
  name: string;
  image: string;
  /** The port on the server, and the one inside the container */
  port: number;
  appPort: number;
  /** Its settings folder on the server */
  folder: string;
  /** Its usual port was taken, so it got the next free one */
  portMoved?: boolean;
}

export interface InstallPlan {
  platform: InstallPlatform;
  apps: PlannedApp[];
  mediaFolder: string;
  /** What is created below the media folder, where it is missing */
  folders: string[];
  stackFolder?: string;
  timezone: string;
}

export type InstallProblemCode =
  | 'no_apps'
  /** Something other than letters, digits, spaces, dots, dashes and _ */
  | 'folder_invalid'
  /** Unraid: not below /mnt/<disk or pool or user>/ */
  | 'folder_outside'
  /** A folder that belongs to the system */
  | 'folder_system'
  /** Inside another folder of the plan, or around it */
  | 'folder_shared'
  | 'port_invalid'
  | 'port_taken'
  | 'port_twice'
  | 'name_invalid'
  | 'name_twice';

export interface InstallProblem {
  code: InstallProblemCode;
  field: 'apps' | 'mediaFolder' | 'stackFolder' | 'name' | 'port' | 'folder';
  app?: InstallKind;
}

export const DEFAULT_MEDIA_FOLDER: Record<InstallPlatform, string> = {
  unraid: '/mnt/user/data',
  docker: '~/allseerr-stack/data',
};
export const DEFAULT_STACK_FOLDER = '~/allseerr-stack';
const UNRAID_APPDATA = '/mnt/user/appdata';

const LOWEST_PORT = 1024;
const HIGHEST_PORT = 65535;
/** How far to look for a free port */
const PORTS_TO_TRY = 20;

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
// Starts with a letter or digit, so ".." and "-rf" are no folder names
const FOLDER_PART = /^[A-Za-z0-9_](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9_-])?$/;
const TIMEZONE =
  /^[A-Za-z][A-Za-z0-9_+-]{0,31}(?:\/[A-Za-z0-9_+-]{1,32}){0,2}$/;

const UNRAID_SYSTEM_SHARES = ['appdata', 'system', 'domains'];
const SYSTEM_FOLDERS = [
  'bin',
  'boot',
  'dev',
  'etc',
  'lib',
  'lib32',
  'lib64',
  'proc',
  'root',
  'run',
  'sbin',
  'sys',
  'tmp',
  'usr',
  'var',
];

export const isContainerName = (name: unknown): name is string =>
  typeof name === 'string' && NAME.test(name);

/** Whether a path can stand in a line of shell without quotes */
export const shellSafePath = (file: string): boolean =>
  /^[A-Za-z0-9/._-]+$/.test(file);

export const isServerPort = (port: unknown): port is number =>
  typeof port === 'number' &&
  Number.isInteger(port) &&
  port >= LOWEST_PORT &&
  port <= HIGHEST_PORT;

export const isTimezone = (zone: unknown): zone is string =>
  typeof zone === 'string' && TIMEZONE.test(zone);

/** What is wrong with a folder on the server, or undefined when it is fine */
export const folderProblem = (
  folder: unknown,
  platform: InstallPlatform
): 'folder_invalid' | 'folder_outside' | 'folder_system' | undefined => {
  if (typeof folder !== 'string' || folder.length > 200) {
    return 'folder_invalid';
  }
  const inHome = platform === 'docker' && folder.startsWith('~/');
  if (!inHome && !folder.startsWith('/')) {
    return 'folder_invalid';
  }
  const parts = folder.slice(inHome ? 2 : 1).split('/');
  if (parts.length > 10 || !parts.every((part) => FOLDER_PART.test(part))) {
    return 'folder_invalid';
  }
  if (inHome) {
    return undefined;
  }
  if (platform === 'unraid') {
    // Anywhere else on Unraid is memory, and gone after a restart
    return parts[0] === 'mnt' && parts.length >= 3
      ? undefined
      : 'folder_outside';
  }
  return SYSTEM_FOLDERS.includes(parts[0].toLowerCase())
    ? 'folder_system'
    : undefined;
};

/** The same folder, or one inside the other. Case is not told apart. */
const overlap = (a: string, b: string): boolean => {
  const [one, other] = [`${a}/`.toLowerCase(), `${b}/`.toLowerCase()];
  return one.startsWith(other) || other.startsWith(one);
};

/** Everything that is wrong with a finished plan; empty when it can be used */
export const planProblems = (plan: InstallPlan): InstallProblem[] => {
  const problems: InstallProblem[] = [];
  const { platform, apps, mediaFolder, stackFolder } = plan;

  if (apps.length === 0) {
    problems.push({ code: 'no_apps', field: 'apps' });
  }

  const media = folderProblem(mediaFolder, platform);
  if (media) {
    problems.push({ code: media, field: 'mediaFolder' });
  } else if (
    platform === 'unraid' &&
    UNRAID_SYSTEM_SHARES.includes(mediaFolder.split('/')[3].toLowerCase())
  ) {
    problems.push({ code: 'folder_system', field: 'mediaFolder' });
  }

  if (platform === 'docker') {
    const stack = folderProblem(stackFolder, platform);
    if (stack) {
      problems.push({ code: stack, field: 'stackFolder' });
    } else if (
      !media &&
      // The usual place of the media folder is beside the settings
      (overlap(mediaFolder, `${stackFolder}/settings`) ||
        `${stackFolder}/`
          .toLowerCase()
          .startsWith(`${mediaFolder}/`.toLowerCase()))
    ) {
      problems.push({ code: 'folder_shared', field: 'mediaFolder' });
    }
  }

  apps.forEach((app, index) => {
    const before = apps.slice(0, index);
    const add = (
      code: InstallProblemCode,
      field: InstallProblem['field']
    ): void => {
      problems.push({ code, field, app: app.kind });
    };

    if (!isContainerName(app.name)) {
      add('name_invalid', 'name');
    } else if (
      before.some(({ name }) => name.toLowerCase() === app.name.toLowerCase())
    ) {
      add('name_twice', 'name');
    }

    if (!isServerPort(app.port)) {
      add('port_invalid', 'port');
    } else if (before.some(({ port }) => port === app.port)) {
      add('port_twice', 'port');
    }

    if (platform === 'unraid') {
      const folder = folderProblem(app.folder, platform);
      if (folder) {
        add(folder, 'folder');
      } else if (
        // A whole share is never the settings folder of one app
        app.folder.split('/').length < 5
      ) {
        add('folder_system', 'folder');
      } else if (
        (!media && overlap(app.folder, mediaFolder)) ||
        before.some((other) => overlap(app.folder, other.folder))
      ) {
        add('folder_shared', 'folder');
      }
    }
  });

  return problems;
};

/** Without spaces around it and slashes behind it; "/" alone stays */
const tidyFolder = (folder: string | undefined): string | undefined => {
  let tidy = folder?.trim() ?? '';
  while (tidy.length > 1 && tidy.endsWith('/')) {
    tidy = tidy.slice(0, -1);
  }
  return tidy || undefined;
};

/** The ports an install may end up with, to be tried from the inside */
export const portsToTry = (apps: InstallKind[]): number[] =>
  INSTALLABLE_APPS.filter(({ kind }) => apps.includes(kind)).flatMap(
    ({ port }) => [port, port + 1, port + 2]
  );

/**
 * The complete list of what would be created. A usual port that is known to
 * be taken becomes the next free one; one that was typed stays as it is and
 * is reported.
 */
export const planInstall = (
  choices: InstallChoices,
  options: { takenPorts?: ReadonlySet<number>; timezone?: string } = {}
): { plan: InstallPlan; problems: InstallProblem[] } => {
  const { platform, changes = {} } = choices;
  const taken = options.takenPorts ?? new Set<number>();
  const chosen = INSTALLABLE_APPS.filter(({ kind }) =>
    choices.apps.includes(kind)
  );
  const mediaFolder =
    tidyFolder(choices.mediaFolder) ?? DEFAULT_MEDIA_FOLDER[platform];
  const stackFolder =
    platform === 'docker'
      ? (tidyFolder(choices.stackFolder) ?? DEFAULT_STACK_FOLDER)
      : undefined;

  // Ports that were typed, and the usual ones of the other apps, are spoken for
  const typed = chosen.flatMap(({ kind }) => changes[kind]?.port ?? []);
  const given = new Set<number>(typed);
  const portFor = (kind: InstallKind, usual: number): number => {
    const picked = changes[kind]?.port;
    if (picked !== undefined) {
      return picked;
    }
    const isFree = (port: number) =>
      !taken.has(port) &&
      !given.has(port) &&
      (port === usual || !chosen.some((other) => other.port === port));
    let port = usual;
    while (!isFree(port) && port < usual + PORTS_TO_TRY) {
      port++;
    }
    given.add(port);
    return port;
  };

  const apps = chosen.map((app): PlannedApp => {
    const change = changes[app.kind] ?? {};
    const port = portFor(app.kind, app.port);
    return {
      kind: app.kind,
      label: app.label,
      name: change.name?.trim() || app[platform].name,
      image: app[platform].image,
      port,
      appPort: app.port,
      folder: stackFolder
        ? `${stackFolder}/settings/${app.kind}`
        : (tidyFolder(change.folder) ??
          `${UNRAID_APPDATA}/${app.unraid.folder}`),
      ...(port !== app.port && change.port === undefined
        ? { portMoved: true }
        : {}),
    };
  });

  const plan: InstallPlan = {
    platform,
    apps,
    mediaFolder,
    folders: [
      ...new Set(
        // The folders of every app, the media ones first
        [...chosen]
          .sort((a, b) => Number(!a.requests) - Number(!b.requests))
          .flatMap((app) => app.mediaFolders)
      ),
    ],
    ...(stackFolder ? { stackFolder } : {}),
    timezone: isTimezone(options.timezone) ? options.timezone : 'Etc/UTC',
  };

  return {
    plan,
    problems: [
      ...planProblems(plan),
      ...apps
        .filter(
          ({ kind, port }) =>
            changes[kind]?.port !== undefined && taken.has(port)
        )
        .map(
          ({ kind }): InstallProblem => ({
            code: 'port_taken',
            field: 'port',
            app: kind,
          })
        ),
    ],
  };
};

export type LoginProblem =
  | 'username_invalid'
  | 'password_short'
  | 'password_invalid';

/**
 * What is wrong with the login for the new apps. It never goes into the
 * script; the rules are what all of the apps can store and take back:
 * NZBGet's user name cannot hold a colon, and its settings read `${...}` as
 * the name of another option.
 */
export const loginProblem = (login: {
  username?: unknown;
  password?: unknown;
}): LoginProblem | undefined => {
  const { username, password } = login;
  if (
    typeof username !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/.test(username)
  ) {
    return 'username_invalid';
  }
  if (typeof password !== 'string' || password.length < 8) {
    return 'password_short';
  }
  return !/^[\x20-\x7e]{8,128}$/.test(password) ||
    password.trim() !== password ||
    password.includes('${') ||
    /^\*+$/.test(password)
    ? 'password_invalid'
    : undefined;
};
