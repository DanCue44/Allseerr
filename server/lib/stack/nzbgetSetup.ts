import type { NzbgetExtension, NzbgetOption } from '@server/api/nzbget';
import NzbgetAPI, {
  NzbgetError,
  categoryExtensionLists,
  compareVersions,
  optionValue,
  splitExtensionList,
  withOption,
} from '@server/api/nzbget';
import type {
  NzbgetOptionChange,
  StackChange,
  StackUndo,
} from '@server/lib/stack/changes';
import {
  FAKE_DETECTOR,
  NZBGET_WITH_EXTENSIONS,
  RENAME_OPTIONS,
  hasName,
} from '@server/lib/stack/checks';
import type { NzbgetExtensionRelease } from '@server/lib/stack/nzbgetExtensions';
import {
  StackStepError,
  failureOf,
  wasRefused,
} from '@server/lib/stack/outcome';
import type { StackNote, StepOutcome } from '@server/lib/stack/steps';
import {
  NotMadeError,
  PartlyMadeError,
  makeChange,
} from '@server/lib/stack/steps';
import logger from '@server/logger';

/**
 * The two NZBGet extras: installing and turning on FakeDetector, and turning
 * on NZBGet's own ways of giving scrambled files their names back.
 *
 * NZBGet keeps its settings in one file. It is read, changed and written
 * whole, right after each other, and NZBGet then restarts itself to use it,
 * which keeps its queue. Both extras share one restart; moving the folder for
 * extensions takes one more, because it has to be in use before the install.
 */

export interface NzbgetConnection {
  name: string;
  url: string;
  username: string;
  password: string;
  addresses?: string[];
}

export type NzbgetExtra = 'nzbgetFakeDetector' | 'nzbgetFileNames';

export interface NzbgetTiming {
  /** How long a restart may take, in ms */
  restart?: number;
  /** Between two looks at whether it is back */
  pause?: number;
}

export interface NzbgetSetupOptions {
  by?: StackChange['by'];
  extensionList: () => Promise<NzbgetExtensionRelease[] | undefined>;
  timing?: NzbgetTiming;
}

/** The folder NZBGet keeps extensions in */
const SCRIPT_DIR = 'ScriptDir';

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** NZBGet's settings as they are in its file, or nothing is done at all */
export const readSettings = async (api: NzbgetAPI): Promise<NzbgetOption[]> => {
  const options = await api.loadConfig();
  // What is not sent back is gone from the file, so a list that is not
  // plainly the whole file must never be the start of a change
  if (
    !Array.isArray(options) ||
    !options.every(
      (option) =>
        typeof option?.Name === 'string' &&
        typeof option.Value === 'string' &&
        // How NZBGet shows a password to a login that may not see it
        option.Value !== '***'
    ) ||
    optionValue(options, 'MainDir') === undefined
  ) {
    throw new StackStepError('unexpected');
  }
  return options;
};

export const saveSettings = async (
  api: NzbgetAPI,
  changes: { name: string; value: string | null }[]
): Promise<void> => {
  if (changes.length === 0) {
    return;
  }
  // Read again: somebody may have saved a setting in the meantime
  const now = await readSettings(api).catch((e) => {
    throw new NotMadeError(e);
  });
  const options = changes.reduce(
    (list, { name, value }) => withOption(list, name, value),
    now
  );
  if (!(await api.saveConfig(options))) {
    throw new NotMadeError(new StackStepError('save_failed'));
  }
};

/**
 * Restarts NZBGet and waits until it runs with the new values. `after` is
 * for when its login is one of them.
 */
export const restartWith = async (
  api: NzbgetAPI,
  isLive: (live: NzbgetOption[]) => boolean,
  timing: NzbgetTiming = {},
  after: NzbgetAPI = api
): Promise<void> => {
  await api.reload().catch((e) => {
    // It may be gone before its answer is
    if (!(e instanceof NzbgetError) || e.reason !== 'unreachable') {
      throw e;
    }
  });
  const until = Date.now() + (timing.restart ?? 45000);
  let answered = false;

  do {
    await wait(timing.pause ?? 1000);
    try {
      // What it runs with, which only changes once it has restarted
      if (isLive(await after.getConfig())) {
        return;
      }
      answered = true;
    } catch (e) {
      if (!(e instanceof NzbgetError)) {
        throw e;
      }
      answered = false;
    }
  } while (Date.now() < until);

  throw new StackStepError(
    answered ? 'not_confirmed' : 'no_answer_after_restart'
  );
};

const findExtension = (
  extensions: NzbgetExtension[]
): NzbgetExtension | undefined =>
  extensions.find((extension) => same(extension.Name, FAKE_DETECTOR));

/** The extension lists that are in use and do not have FakeDetector yet */
const listsWithout = (
  options: NzbgetOption[]
): (NzbgetOptionChange & { label?: string })[] => {
  const added = (name: string, label?: string) => {
    const before = optionValue(options, name) ?? null;
    const separator = /[,;]\s*$/.test(before ?? '') ? ' ' : ', ';
    return {
      name,
      label,
      before,
      after: before?.trim()
        ? `${before}${separator}${FAKE_DETECTOR}`
        : FAKE_DETECTOR,
    };
  };

  return [
    ...(hasName(
      splitExtensionList(optionValue(options, 'Extensions')),
      FAKE_DETECTOR
    )
      ? []
      : [added('Extensions')]),
    // A category with a list of its own does not use the general one
    ...categoryExtensionLists(options)
      .filter(
        ({ extensions }) =>
          extensions.length > 0 && !hasName(extensions, FAKE_DETECTOR)
      )
      .map(({ category, name }) => added(`${category}.Extensions`, name)),
  ];
};

/**
 * The containers of NZBGet keep extensions inside the program's own folder,
 * which is new and empty after every update. The extension would be gone
 * then, and still be on. There, extensions go beside the settings file, the
 * folder that stays. Nothing moves when others are installed already, and
 * outside a container the program's folder stays as well.
 */
const lastingFolder = (
  settings: NzbgetOption[],
  live: NzbgetOption[],
  installed: NzbgetExtension[]
): NzbgetOptionChange | undefined => {
  const programFolder = optionValue(live, 'AppDir')?.replace(/\/+$/, '');
  if (
    installed.length > 0 ||
    !programFolder ||
    !optionValue(live, SCRIPT_DIR)?.startsWith(`${programFolder}/`) ||
    !/^\/config\/[^/]+$/.test(optionValue(live, 'ConfigFile') ?? '')
  ) {
    return undefined;
  }
  return {
    name: SCRIPT_DIR,
    before: optionValue(settings, SCRIPT_DIR) ?? null,
    after: '/config/scripts',
  };
};

/** Moves the folder for extensions; NZBGet uses it after a restart */
const moveFolder = async (
  api: NzbgetAPI,
  folder: NzbgetOptionChange,
  timing?: NzbgetTiming
): Promise<void> => {
  await saveSettings(api, [{ name: folder.name, value: folder.after }]);
  await restartWith(
    api,
    (live) => same(optionValue(live, folder.name), folder.after),
    timing
  );
};

const moveFolderBack = async (
  api: NzbgetAPI,
  folder: NzbgetOptionChange,
  timing?: NzbgetTiming
): Promise<void> => {
  await saveSettings(api, [{ name: folder.name, value: folder.before }]);
  await restartWith(
    api,
    (live) => !same(optionValue(live, folder.name), folder.after),
    timing
  );
};

const turnOnFakeDetector = async (
  api: NzbgetAPI,
  nzbget: NzbgetConnection,
  options: NzbgetSetupOptions
): Promise<StepOutcome> => {
  const version = await api.getVersion();
  if (compareVersions(version, NZBGET_WITH_EXTENSIONS) < 0) {
    throw new StackStepError('nzbget_too_old');
  }

  const settings = await readSettings(api);
  const extensions = await api.loadExtensions();
  const installed = findExtension(extensions);
  const lists = listsWithout(settings);
  if (installed && lists.length === 0) {
    return { state: 'already' };
  }

  let release: NzbgetExtensionRelease | undefined;
  if (!installed) {
    release = (await options.extensionList())?.find(
      (extension) => extension.name === FAKE_DETECTOR
    );
    if (!release) {
      throw new StackStepError('list_unreachable');
    }
    if (
      release.minVersion &&
      compareVersions(version, release.minVersion) < 0
    ) {
      throw new StackStepError('nzbget_too_old');
    }
  }

  const folder = release
    ? lastingFolder(settings, await api.getConfig(), extensions)
    : undefined;
  const folderValue = folder
    ? [{ key: folder.name, before: folder.before, after: folder.after }]
    : [];
  const installValue = release
    ? [
        { key: 'installed', before: null, after: release.version },
        ...folderValue,
      ]
    : [];
  const undo = {
    type: 'nzbgetFakeDetector' as const,
    username: nzbget.username,
    lists: lists.map(({ name, before, after }) => ({ name, before, after })),
    installed: !!release,
    folder,
  };

  return makeChange(
    {
      kind: 'nzbgetFakeDetector',
      app: { kind: 'nzbget', name: nzbget.name, url: nzbget.url },
      values: [
        ...installValue,
        ...lists.map(({ name, label, before, after }) => ({
          key: name,
          label,
          before,
          after,
        })),
      ],
      by: options.by,
      undo,
    },
    { app: { password: nzbget.password, addresses: nzbget.addresses } },
    async () => {
      const onlyInstalled = {
        values: installValue,
        undo: { ...undo, lists: [] },
      };
      // Nothing was installed, so the folder goes back to where it was
      const withoutInstall = async (reason: unknown): Promise<Error> => {
        try {
          if (folder) {
            await moveFolderBack(api, folder, options.timing);
          }
          return new NotMadeError(reason);
        } catch {
          return new PartlyMadeError(reason, {
            values: folderValue,
            undo: { ...undo, lists: [], installed: false },
          });
        }
      };

      if (folder) {
        await moveFolder(api, folder, options.timing);
      }
      if (release) {
        try {
          await install(api, release, onlyInstalled);
        } catch (e) {
          throw e instanceof NotMadeError || wasRefused(e)
            ? await withoutInstall(e instanceof NotMadeError ? e.reason : e)
            : e;
        }
      }
      try {
        await saveSettings(
          api,
          lists.map(({ name, after }) => ({ name, value: after }))
        );
      } catch (e) {
        if (!release || !(e instanceof NotMadeError || wasRefused(e))) {
          // Without an answer both may have been done
          throw e;
        }
        // Installed but not on is no use to anybody: taken out again
        const reason = e instanceof NotMadeError ? e.reason : e;
        const removed = await api
          .deleteExtension(FAKE_DETECTOR)
          .catch(() => false);
        throw removed
          ? await withoutInstall(reason)
          : new PartlyMadeError(reason, onlyInstalled);
      }
    }
  );
};

/** Has NZBGet install an extension, and makes sure that it sees it */
const install = async (
  api: NzbgetAPI,
  release: NzbgetExtensionRelease,
  onlyInstalled: Pick<StackChange, 'values' | 'undo'>
): Promise<void> => {
  try {
    await api.downloadExtension(release.url, release.name);
  } catch (e) {
    throw e instanceof NzbgetError && e.reason === 'rpc'
      ? new NotMadeError(new StackStepError('install_failed', e.message))
      : e;
  }
  const extensions = await api.loadExtensions(true).catch(() => []);
  if (!findExtension(extensions)) {
    // Downloaded, as far as NZBGet says, so Undo looks for it
    throw new PartlyMadeError(
      new StackStepError('install_failed'),
      onlyInstalled
    );
  }
};

const turnOnFileNames = async (
  api: NzbgetAPI,
  nzbget: NzbgetConnection,
  options: NzbgetSetupOptions
): Promise<StepOutcome> => {
  const settings = await readSettings(api);
  // An option that is not in the file still has a value: NZBGet's default
  const live = await api.getConfig();
  const changes: NzbgetOptionChange[] = RENAME_OPTIONS.filter(
    (name) => !same(optionValue(live, name), 'yes')
  ).map((name) => ({
    name,
    before: optionValue(settings, name) ?? null,
    after: 'yes',
  }));
  if (changes.length === 0) {
    return { state: 'already' };
  }

  return makeChange(
    {
      kind: 'nzbgetFileNames',
      app: { kind: 'nzbget', name: nzbget.name, url: nzbget.url },
      values: changes.map(({ name, before, after }) => ({
        key: name,
        before,
        after,
      })),
      by: options.by,
      undo: {
        type: 'nzbgetOptions',
        username: nzbget.username,
        options: changes,
      },
    },
    { app: { password: nzbget.password, addresses: nzbget.addresses } },
    () =>
      saveSettings(
        api,
        changes.map(({ name, after }) => ({ name, value: after }))
      )
  );
};

/** The values NZBGet was changed to, by a change that was made */
const madeOptions = (outcome: StepOutcome): NzbgetOptionChange[] => {
  const undo = outcome.state === 'done' ? outcome.change?.undo : undefined;
  return undo?.type === 'nzbgetFakeDetector'
    ? undo.lists
    : undo?.type === 'nzbgetOptions'
      ? undo.options
      : [];
};

/**
 * Turns on the extras that are asked for, one after the other, and restarts
 * NZBGet once. One that fails does not keep the other from being done.
 */
export const setUpNzbget = async (
  nzbget: NzbgetConnection,
  extras: NzbgetExtra[],
  options: NzbgetSetupOptions
): Promise<Partial<Record<NzbgetExtra, StepOutcome>>> => {
  const api = new NzbgetAPI(nzbget);
  const outcomes: Partial<Record<NzbgetExtra, StepOutcome>> = {};

  for (const extra of extras) {
    try {
      outcomes[extra] =
        extra === 'nzbgetFakeDetector'
          ? await turnOnFakeDetector(api, nzbget, options)
          : await turnOnFileNames(api, nzbget, options);
    } catch (e) {
      outcomes[extra] = { state: 'failed', ...failureOf(e) };
    }
  }

  const made = Object.values(outcomes).filter(
    (outcome) => outcome.state === 'done'
  );
  if (made.length > 0) {
    const expected = made.flatMap(madeOptions);
    try {
      await restartWith(
        api,
        (live) =>
          expected.every(({ name, after }) =>
            same(optionValue(live, name), after)
          ),
        options.timing
      );
      // Good to know, but no reason to call the change a failure
      await noteWhenNotRunnable(api, outcomes.nzbgetFakeDetector).catch(
        () => undefined
      );
    } catch (e) {
      // Saved, but not seen at work: said as it is, and still to be undone
      const failure = failureOf(e);
      made.forEach((outcome) =>
        Object.assign(outcome, { state: 'failed', ...failure })
      );
    }
  }

  return outcomes;
};

/** An extension that NZBGet has no Python for is on and does nothing */
const noteWhenNotRunnable = async (
  api: NzbgetAPI,
  outcome: StepOutcome | undefined
): Promise<void> => {
  if (outcome?.state !== 'done') {
    return;
  }
  const entry = findExtension(await api.loadExtensions())?.Entry;
  if (entry && !(await api.testExtension(entry))) {
    outcome.notes = ['not_runnable'];
  }
};

/** Puts NZBGet's options back, except those somebody changed again since */
export const restoreNzbget = async (
  undo: Extract<
    StackUndo,
    { type: 'nzbgetOptions' } | { type: 'nzbgetFakeDetector' }
  >,
  nzbget: Omit<NzbgetConnection, 'name'>,
  timing?: NzbgetTiming
): Promise<StackNote[]> => {
  const api = new NzbgetAPI(nzbget);
  const notes: StackNote[] = [];
  const settings = await readSettings(api);
  const back: { name: string; value: string | null }[] = [];

  if (undo.type === 'nzbgetOptions') {
    for (const { name, before, after } of undo.options) {
      if (same(optionValue(settings, name), after)) {
        back.push({ name, value: before });
      } else if (!same(optionValue(settings, name), before)) {
        notes.push('changed_since');
      }
    }
  } else {
    for (const { name, before, after } of undo.lists) {
      const now = optionValue(settings, name);
      const names = splitExtensionList(now);
      if (hasName(names, FAKE_DETECTOR)) {
        back.push({
          name,
          // Other extensions that were added since stay in the list
          value:
            now === after
              ? before
              : names.filter((entry) => !same(entry, FAKE_DETECTOR)).join(', '),
        });
      }
    }
  }

  if (back.length > 0) {
    try {
      await saveSettings(api, back);
    } catch (e) {
      throw e instanceof NotMadeError ? e.reason : e;
    }
    await restartWith(
      api,
      (live) =>
        back.every(({ name, value }) => {
          const now = optionValue(live, name);
          // An option that is not in the file has NZBGet's default
          return value === null
            ? !same(now, 'yes') &&
                !hasName(splitExtensionList(now), FAKE_DETECTOR)
            : same(now, value);
        }),
      timing
    );
  }

  if (undo.type === 'nzbgetFakeDetector') {
    if (undo.installed) {
      const inUse = listsUsing(await readSettings(api));
      if (inUse || !(await deleteFakeDetector(api))) {
        notes.push('extension_left');
      }
    }
    const { folder } = undo;
    if (
      folder &&
      same(optionValue(await readSettings(api), folder.name), folder.after)
    ) {
      // Extensions that are in it by now would be lost to NZBGet
      if ((await api.loadExtensions(true)).length === 0) {
        try {
          await moveFolderBack(api, folder, timing);
        } catch (e) {
          throw e instanceof NotMadeError ? e.reason : e;
        }
      } else if (!notes.includes('extension_left')) {
        notes.push('changed_since');
      }
    }
  }
  return [...new Set(notes)];
};

const listsUsing = (options: NzbgetOption[]): boolean =>
  [
    splitExtensionList(optionValue(options, 'Extensions')),
    ...categoryExtensionLists(options).map(({ extensions }) => extensions),
  ].some((names) => hasName(names, FAKE_DETECTOR));

const deleteFakeDetector = async (api: NzbgetAPI): Promise<boolean> => {
  const extension = findExtension(await api.loadExtensions());
  if (!extension) {
    return true;
  }
  try {
    return await api.deleteExtension(extension.Name);
  } catch (e) {
    logger.warn('FakeDetector is off but could not be deleted from NZBGet', {
      label: 'Stack',
      reason: failureOf(e).reason,
    });
    return false;
  }
};
