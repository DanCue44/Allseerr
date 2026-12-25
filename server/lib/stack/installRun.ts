import type { StackApplyItem } from '@server/lib/stack/apply';
import { StackRequestError } from '@server/lib/stack/apply';
import type { InstallKind, InstallPlatform } from '@server/lib/stack/catalog';
import { installableApp } from '@server/lib/stack/catalog';
import type { DiscoveredEntry } from '@server/lib/stack/discovery';
import type {
  InstallAppChoice,
  InstallChoices,
  InstallPlan,
} from '@server/lib/stack/installPlan';
import { planInstall, shellSafePath } from '@server/lib/stack/installPlan';
import type {
  InstallFailure,
  InstallReport,
  InstallStop,
  TakenThing,
} from '@server/lib/stack/installReport';
import { parseInstallReport } from '@server/lib/stack/installReport';
import {
  installScript,
  shellQuote,
  withoutKeys,
} from '@server/lib/stack/installScript';
import type { InstallTarget } from '@server/lib/stack/installTarget';
import logger from '@server/logger';
import { runInBackground } from '@server/utils/backgroundTasks';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * One install at a time, from the line to paste to the finished stack.
 *
 * The script and what a restart of Allseerr needs to know are in files that
 * only Allseerr can read, next to its settings file. They hold the new apps'
 * API keys, so they are deleted when the run is over, and after an hour in
 * any case. The login for the new apps is only ever in memory.
 */

export type InstallRunState =
  /** The line has not been started yet */
  | 'waiting'
  /** The installer looks around; nothing has been changed */
  | 'looking'
  | 'installing'
  /** The installer is done, Allseerr sets the apps up */
  | 'setting_up'
  /** The same, but Allseerr was restarted and has lost the login */
  | 'needs_login'
  | 'done'
  /** The installer stopped before it had made one app */
  | 'stopped'
  | 'expired';

export interface InstallLogin {
  username: string;
  password: string;
}

export type InstallAppState =
  | 'waiting'
  | 'downloading'
  | 'installing'
  | 'started'
  | 'setting_up'
  | 'ready'
  | 'failed';

export interface InstallNote {
  code: /** Nothing was set up in it: it did not answer, or took no login */
    | 'no_answer'
    | 'login'
    | 'connect'
    /** The rest of it works */
    | 'root_folder'
    | 'download_app'
    | 'prowlarr'
    | 'fake_detector'
    | 'file_names'
    /** The new Prowlarr could not be linked to an older app */
    | 'link_app'
    /** For the owner to do: Allseerr cannot know the folders fit */
    | 'no_download_app'
    /** The new download app has to be added to the older apps */
    | 'other_apps';
  /** The app's own words; for `link_app` and `other_apps` their names */
  detail?: string;
}

export interface InstallRunApp {
  kind: InstallKind;
  state: InstallAppState;
  /**
   * Why it was left out. `stopped`: the installer never got to it.
   * `setup`: it runs, but Allseerr could not set it up.
   */
  reason?: InstallFailure | 'stopped' | 'setup';
  /** What did not work, or is left to do in the app */
  notes?: InstallNote[];
}

/** The apps that were there already, and what to do with them afterwards */
export interface ExistingStack {
  entries: DiscoveredEntry[];
  items: StackApplyItem[];
}

interface StoredRun {
  id: string;
  by?: { id: number; name: string };
  createdAt: number;
  expiresAt: number;
  target: InstallTarget;
  choices: InstallChoices;
  plan: InstallPlan;
  /** Gone after an hour, or when the run is over */
  keys?: Partial<Record<InstallKind, string>>;
}

export interface InstallRun extends StoredRun {
  state: InstallRunState;
  report: InstallReport;
  apps: InstallRunApp[];
  /** When the installer was last heard */
  heardAt?: number;
  /** Never written to disk */
  login?: InstallLogin;
  /** Never written to disk either: it has the keys of the apps in it */
  existing?: ExistingStack;
}

/** What comes after the apps have started: `firstStart.ts` */
export type InstallFinisher = (run: InstallRun) => Promise<void>;

export interface InstallProposal {
  choices: InstallChoices;
  /** What is different from what was in the way */
  changes: {
    app?: InstallKind;
    field: 'name' | 'port' | 'folder' | 'stackFolder' | 'platform';
    from: string;
    to: string;
  }[];
  /** A folder nothing can be proposed for: the owner has to pick another */
  unusable: string[];
}

const HOUR = 60 * 60 * 1000;
const POLL_INTERVAL = 2000;
/** Longer than any download should take: the installer is not coming back */
const SILENCE = HOUR;
const MAX_REPORT_BYTES = 256 * 1024;

const RUN_FILE = 'install.json';
const SCRIPT_FILE = 'install.sh';

export const installFolder = (): string =>
  path.resolve(
    process.env.CONFIG_DIRECTORY ?? path.join(__dirname, '../../../config'),
    'stack'
  );
const scriptPath = (): string => path.join(installFolder(), SCRIPT_FILE);
const reportPath = (id: string): string =>
  path.join(installFolder(), `report-${id}`);

let current: InstallRun | undefined;
let finisher: InstallFinisher | undefined;
let timer: NodeJS.Timeout | undefined;
/** The files are written, read and deleted one after the other */
let queue: Promise<unknown> = Promise.resolve();

const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const result = queue.then(work, work);
  queue = result.catch(() => undefined);
  return result;
};

/** What runs once the apps have started */
export const setInstallFinisher = (finish: InstallFinisher | undefined) => {
  finisher = finish;
};

/** Private to Allseerr, and always a new file: never written through a link */
const writePrivate = async (file: string, content: string): Promise<void> => {
  await fs.rm(file, { force: true });
  await fs.writeFile(file, content, { mode: 0o600, flag: 'wx' });
};

/** What a line that was pasted again, or too late, runs. It holds nothing. */
const USED_SCRIPT = `#!/bin/bash
echo
echo 'This line was used already, or it is too old. Nothing was changed.'
echo 'Allseerr shows how it went, and gives you a new line when you need one.'
echo
`;

/** Takes the script with the keys away, and leaves that one in its place */
const retireScript = (): Promise<void> =>
  writePrivate(scriptPath(), USED_SCRIPT);

const removeFiles = async (id: string): Promise<void> => {
  await Promise.all([
    retireScript(),
    ...[reportPath(id), path.join(installFolder(), RUN_FILE)].map((file) =>
      fs.rm(file, { force: true })
    ),
  ]);
};

/** Anything an earlier run left in the folder, whatever happened to it */
const emptyFolder = async (): Promise<void> => {
  await fs.mkdir(installFolder(), { recursive: true, mode: 0o700 });
  await fs.chmod(installFolder(), 0o700);
  const names = await fs.readdir(installFolder());
  await Promise.all(
    names
      .filter(
        (name) =>
          name === SCRIPT_FILE || name === RUN_FILE || /^report-/.test(name)
      )
      .map((name) => fs.rm(path.join(installFolder(), name), { force: true }))
  );
};

const store = (run: InstallRun): Promise<void> => {
  const { id, by, createdAt, expiresAt, target, choices, plan, keys } = run;
  const stored: StoredRun = {
    id,
    by,
    createdAt,
    expiresAt,
    target,
    choices,
    plan,
    keys,
  };
  return writePrivate(
    path.join(installFolder(), RUN_FILE),
    JSON.stringify(stored)
  );
};

const isOver = (run: InstallRun): boolean =>
  ['done', 'stopped', 'expired'].includes(run.state);

/** Neither the files nor the login are needed any more */
const cleanUp = async (run: InstallRun): Promise<void> => {
  run.keys = undefined;
  if (run.state === 'stopped') {
    // Kept for a while, so that a new line needs no typing
    setTimeout(() => {
      run.login = undefined;
    }, HOUR).unref();
  } else {
    run.login = undefined;
    run.existing = undefined;
  }
  await removeFiles(run.id);
};

const finish = async (run: InstallRun): Promise<void> => {
  run.state = 'setting_up';
  try {
    await finisher?.(run);
  } catch (e) {
    logger.error('Something went wrong while setting up the new apps', {
      label: 'Stack',
      errorMessage: e instanceof Error ? e.message : String(e),
    });
    run.apps
      .filter(({ state }) => state === 'started' || state === 'setting_up')
      .forEach((app) => {
        app.state = 'failed';
        app.reason = 'setup';
      });
  }
  run.state = 'done';
  await inTurn(() => cleanUp(run));
};

/** The installer has ended, or is not coming back */
const installerEnded = (run: InstallRun): void => {
  run.apps
    .filter(({ state }) => state !== 'started' && state !== 'failed')
    .forEach((app) => {
      app.state = 'failed';
      app.reason = 'stopped';
    });
  if (!run.apps.some(({ state }) => state === 'started')) {
    run.state = 'done';
  } else if (!run.login && finisher) {
    run.state = 'needs_login';
  } else {
    // Said here already, so that the next look does not start it again
    run.state = 'setting_up';
    runInBackground(finish(run));
  }
};

const readReport = async (
  run: InstallRun
): Promise<{ text: string; changedAt: number }> => {
  const file = await fs.open(reportPath(run.id), 'r');
  try {
    const { size, mtimeMs } = await file.stat();
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(Math.min(size, MAX_REPORT_BYTES)),
      0
    );
    return {
      text: buffer.subarray(0, bytesRead).toString('utf8'),
      changedAt: mtimeMs,
    };
  } finally {
    await file.close();
  }
};

/** Reads what the installer has said since, and moves the run along */
const look = async (run: InstallRun, now = Date.now()): Promise<void> => {
  if (!['waiting', 'looking', 'installing'].includes(run.state)) {
    return;
  }

  let changedAt: number;
  try {
    const { text, changedAt: at } = await readReport(run);
    changedAt = at;
    run.report = parseInstallReport(text);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw e;
    }
    // Somebody emptied the folder. The installer stops by itself.
    run.report.done = true;
    changedAt = now;
  }

  const { report } = run;
  if (report.heard) {
    run.heardAt = changedAt;
  }
  run.apps.forEach((app) => {
    const said = report.apps[app.kind];
    if (said) {
      app.state = said.state;
      app.reason = said.state === 'failed' ? said.reason : undefined;
    }
  });

  const anyStarted = run.apps.some(({ state }) => state === 'started');
  if (report.done || (report.stopped && anyStarted)) {
    installerEnded(run);
  } else if (report.stopped) {
    run.state = report.stopped === 'old' ? 'expired' : 'stopped';
  } else if (report.creating) {
    run.state = 'installing';
    if (now - changedAt > SILENCE) {
      installerEnded(run);
    }
  } else if (now > run.expiresAt) {
    run.state = 'expired';
  } else if (report.heard) {
    run.state = 'looking';
  }

  if (isOver(run)) {
    await cleanUp(run);
  } else if (now > run.expiresAt && run.keys) {
    // The keys stay in memory for as long as this run needs them
    await retireScript();
    await fs.rm(path.join(installFolder(), RUN_FILE), { force: true });
  }
};

const stopTimer = (): void => {
  clearInterval(timer);
  timer = undefined;
};

const startTimer = (): void => {
  stopTimer();
  timer = setInterval(() => {
    const run = current;
    if (!run || isOver(run)) {
      stopTimer();
      return;
    }
    if (
      run.state === 'needs_login' &&
      Date.now() > Math.max(run.expiresAt, (run.heardAt ?? 0) + HOUR)
    ) {
      forgetLogin(run);
      return;
    }
    inTurn(() => look(run)).catch((e) => {
      logger.error("The installer's report could not be read", {
        label: 'Stack',
        errorMessage: e instanceof Error ? e.message : String(e),
      });
    });
  }, POLL_INTERVAL);
  timer.unref();
};

/** Nobody came back to type the login again: the apps stay as they are */
const forgetLogin = (run: InstallRun): void => {
  run.apps
    .filter(({ state }) => state === 'started')
    .forEach((app) => {
      app.state = 'failed';
      app.reason = 'setup';
    });
  run.state = 'done';
  inTurn(() => cleanUp(run)).catch(() => undefined);
};

const newRun = (stored: StoredRun): InstallRun => ({
  ...stored,
  state: 'waiting',
  report: parseInstallReport(''),
  apps: stored.plan.apps.map(({ kind }) => ({ kind, state: 'waiting' })),
});

let restored = false;

/** Picks up a run that was going on when Allseerr was restarted */
const restore = async (): Promise<void> => {
  if (restored) {
    return;
  }
  restored = true;
  let stored: StoredRun | undefined;
  try {
    stored = JSON.parse(
      await fs.readFile(path.join(installFolder(), RUN_FILE), 'utf8')
    );
  } catch {
    // None, or it cannot be read
  }
  if (!stored?.id || !stored.plan?.apps || !stored.keys) {
    // Nothing to carry on with, so no key may stay behind either
    if (existsSync(installFolder())) {
      await emptyFolder();
    }
    return;
  }
  current = newRun(stored);
  await look(current);
  startTimer();
};

/** The run that is going on, or how the last one ended */
export const getInstallRun = (): Promise<InstallRun | undefined> =>
  inTurn(async () => {
    await restore();
    if (current) {
      await look(current);
    }
    return current;
  });

/**
 * Writes the script for a plan and waits for it to be started. It takes the
 * place of a line that nobody has started yet.
 */
export const startInstallRun = (
  target: InstallTarget,
  choices: InstallChoices,
  options: {
    by: StoredRun['by'];
    /** Left out after a stop: the one that was typed then is still known */
    login?: InstallLogin;
    timezone?: string;
    takenPorts?: ReadonlySet<number>;
    existing?: ExistingStack;
  }
): Promise<InstallRun> =>
  inTurn(async () => {
    await restore();
    if (current) {
      await look(current);
      if (!isOver(current) && current.state !== 'waiting') {
        throw new StackRequestError(409, 'Something is being installed now.');
      }
    }

    const { plan, problems } = planInstall(choices, options);
    if (problems.length > 0) {
      throw new StackRequestError(400, 'That cannot be installed like this.');
    }
    const login = options.login ?? current?.login;
    if (!login) {
      throw new StackRequestError(400, 'The new apps need a login.');
    }

    const id = randomUUID();
    const createdAt = Date.now();
    const run = newRun({
      id,
      by: options.by,
      createdAt,
      expiresAt: createdAt + HOUR,
      target: { ...target, platform: choices.platform },
      choices,
      plan,
      keys: Object.fromEntries(
        plan.apps
          .filter(({ kind }) => installableApp(kind)?.hasFirstSettings)
          .map(({ kind }) => [kind, randomBytes(16).toString('hex')])
      ),
    });
    run.login = login;
    run.existing = options.existing ?? current?.existing;

    const script = scriptOf(run);
    await emptyFolder();
    await writePrivate(reportPath(id), '');
    await writePrivate(scriptPath(), script);
    await store(run);
    current = run;
    startTimer();
    logger.info('Wrote an installer, waiting for it to be started', {
      label: 'Stack',
      apps: plan.apps.map(({ kind }) => kind),
    });
    return run;
  });

const scriptOf = (run: InstallRun): string =>
  installScript({
    plan: run.plan,
    keys: run.keys ?? {},
    container: run.target.container,
    scriptPath: scriptPath(),
    reportPath: reportPath(run.id),
    expiresAt: Math.floor(run.expiresAt / 1000),
  });

/** What to paste. It holds no secret. */
export const installLine = (run: InstallRun): string => {
  const file = scriptPath();
  return `docker exec ${run.target.container} cat ${
    shellSafePath(file) ? file : shellQuote(file)
  } | bash`;
};

/** The script for reading: as it is started, with dots for the keys */
export const readableScript = async (): Promise<string | undefined> => {
  const run = await getInstallRun();
  return run?.keys && !isOver(run)
    ? withoutKeys(scriptOf(run), run.keys)
    : undefined;
};

/** The login, typed again after a restart of Allseerr */
export const giveInstallLogin = async (
  login: InstallLogin
): Promise<InstallRun> => {
  const run = await getInstallRun();
  if (run?.state !== 'needs_login') {
    throw new StackRequestError(409, 'Nothing is waiting for a login.');
  }
  run.login = login;
  installerEnded(run);
  return run;
};

/** Takes back a line that was not started, or puts away how a run ended */
export const dropInstallRun = async (): Promise<void> => {
  const run = await getInstallRun();
  if (!run) {
    return;
  }
  if (!isOver(run) && run.state !== 'waiting') {
    throw new StackRequestError(409, 'Something is being installed now.');
  }
  await inTurn(async () => {
    await removeFiles(run.id);
    if (current === run) {
      current = undefined;
    }
  });
};

/** `name-2`, `name-3`: the next one of a name that is taken */
const nextName = (name: string): string => {
  const [, base, number] = /^(.*?)(?:-(\d{1,3}))?$/.exec(name) ?? ['', name];
  return `${base}-${number ? Number(number) + 1 : 2}`;
};

/** After a stop: the same install, with something else for what was taken */
export const proposeInstall = (run: InstallRun): InstallProposal => {
  const { plan, report } = run;
  const choices: InstallChoices = {
    ...run.choices,
    changes: { ...run.choices.changes },
  };
  const proposal: InstallProposal = { choices, changes: [], unusable: [] };

  if (report.stopped === 'unraid') {
    const platform: InstallPlatform = 'unraid';
    return {
      choices: { platform, apps: choices.apps },
      changes: [{ field: 'platform', from: run.target.platform, to: platform }],
      unusable: [],
    };
  }

  const change = (app: InstallKind, changed: InstallAppChoice): void => {
    choices.changes = {
      ...choices.changes,
      [app]: { ...choices.changes?.[app], ...changed },
    };
  };
  const usedPorts = new Set([
    ...report.usedPorts,
    ...plan.apps.map(({ port }) => port),
  ]);
  const has = (app: InstallKind, ...what: TakenThing['what'][]): boolean =>
    report.taken.some(
      (taken) => taken.app === app && what.includes(taken.what)
    );

  for (const app of plan.apps) {
    if (has(app.kind, 'port')) {
      let port = app.port + 1;
      while (usedPorts.has(port) && port < 65535) {
        port++;
      }
      usedPorts.add(port);
      change(app.kind, { port });
      proposal.changes.push({
        app: app.kind,
        field: 'port',
        from: String(app.port),
        to: String(port),
      });
    }
    if (has(app.kind, 'name', 'template')) {
      const name = nextName(app.name);
      change(app.kind, { name });
      proposal.changes.push({
        app: app.kind,
        field: 'name',
        from: app.name,
        to: name,
      });
    }
    if (plan.platform === 'unraid' && has(app.kind, 'folder')) {
      const folder = nextName(app.folder);
      change(app.kind, { folder });
      proposal.changes.push({
        app: app.kind,
        field: 'folder',
        from: app.folder,
        to: folder,
      });
    }
  }

  if (
    plan.stackFolder &&
    report.taken.some(({ what }) => what === 'stack' || what === 'folder')
  ) {
    choices.stackFolder = nextName(plan.stackFolder);
    // The media stays where it was going to be
    choices.mediaFolder = plan.mediaFolder;
    proposal.changes.push({
      field: 'stackFolder',
      from: plan.stackFolder,
      to: choices.stackFolder,
    });
  }

  proposal.unusable = report.taken
    .filter(({ what }) => what === 'place')
    .map(({ value }) => value);
  return proposal;
};

export interface PublicInstallRun {
  id?: string;
  state: InstallRunState | 'none';
  platform?: InstallPlatform;
  /** Only while it can be started */
  line?: string;
  expiresAt?: string;
  heardAt?: string;
  mediaFolder?: string;
  stackFolder?: string;
  apps: (InstallRunApp & {
    label: string;
    name: string;
    image: string;
    port: number;
    folder: string;
    url?: string;
  })[];
  stopped?: InstallStop;
  taken?: TakenThing[];
  room?: { free: number; needed: number };
  proposal?: InstallProposal;
}

/** What the page may know. No key and no login. */
export const toPublicInstallRun = (
  run: InstallRun | undefined
): PublicInstallRun => {
  if (!run) {
    return { state: 'none', apps: [] };
  }
  const { report, plan } = run;
  const stopped = run.state === 'stopped';
  return {
    id: run.id,
    state: run.state,
    platform: run.target.platform,
    ...(isOver(run) || !run.keys ? {} : { line: installLine(run) }),
    expiresAt: new Date(run.expiresAt).toISOString(),
    ...(run.heardAt ? { heardAt: new Date(run.heardAt).toISOString() } : {}),
    mediaFolder: plan.mediaFolder,
    ...(plan.stackFolder ? { stackFolder: plan.stackFolder } : {}),
    apps: plan.apps.map((app) => ({
      ...app,
      ...(run.apps.find(({ kind }) => kind === app.kind) ?? {
        kind: app.kind,
        state: 'waiting',
      }),
      ...(report.address
        ? { url: `http://${report.address}:${app.port}` }
        : {}),
    })),
    ...(stopped
      ? {
          stopped: report.stopped,
          taken: report.taken,
          room: report.room,
          proposal: proposeInstall(run),
        }
      : {}),
  };
};

/** Tests only: as if Allseerr had been restarted. The files stay. */
export const forgetInstallRun = async (): Promise<void> => {
  await queue;
  stopTimer();
  current = undefined;
  restored = false;
};
