import NzbgetAPI, { NzbgetError, optionValue } from '@server/api/nzbget';
import type {
  StackApplyItem,
  StackApplyOptions,
  StackApplyRun,
} from '@server/lib/stack/apply';
import {
  StackRequestError,
  getStackApplyRun,
  startStackApply,
} from '@server/lib/stack/apply';
import type { InstallKind } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS, installableApp } from '@server/lib/stack/catalog';
import type { StackChangeValue } from '@server/lib/stack/changes';
import {
  listStackChanges,
  recordStackChange,
  updateStackChange,
} from '@server/lib/stack/changes';
import { prowlarrImplementation } from '@server/lib/stack/checks';
import { freeName, serviceOf } from '@server/lib/stack/connect';
import type { DiscoveredEntry } from '@server/lib/stack/discovery';
import {
  keepDiscovery,
  rememberInstalledKey,
} from '@server/lib/stack/discovery';
import type { ArrReader, StackProfile } from '@server/lib/stack/inspect';
import { ArrWriter, jsonList } from '@server/lib/stack/inspect';
import type { PlannedApp } from '@server/lib/stack/installPlan';
import type {
  InstallFinisher,
  InstallLogin,
  InstallNote,
  InstallRun,
  InstallRunApp,
} from '@server/lib/stack/installRun';
import type { HostLookup } from '@server/lib/stack/network';
import {
  getDefaultGateway,
  isInContainer,
  lookupHost,
  resolveLocalHost,
} from '@server/lib/stack/network';
import type { NzbgetTiming } from '@server/lib/stack/nzbgetSetup';
import {
  readSettings,
  restartWith,
  saveSettings,
} from '@server/lib/stack/nzbgetSetup';
import { StackStepError, failureOf } from '@server/lib/stack/outcome';
import type { ProbedApp } from '@server/lib/stack/probe';
import { probeOrigin, probeServarrWithKey } from '@server/lib/stack/probe';
import { forBookFormat, suggestDefaults } from '@server/lib/stack/suggest';
import logger from '@server/logger';

/**
 * What comes after the installer: gives the new apps the owner's login, their
 * folders and their download app, and then does what the button of the one
 * screen does, so that they end up connected to Allseerr and to each other.
 *
 * Only apps this very run has installed are set up here. Every step can be
 * done twice, because a restart of Allseerr starts it again. An app that was
 * there before is only touched by the ticked items that came with the run and
 * by the links to the new ones.
 */

export interface FirstStartOptions {
  /** How long an app may take until it answers, in ms */
  answer?: number;
  /** Between two looks at it */
  pause?: number;
  lookup?: HostLookup;
  nzbgetTiming?: NzbgetTiming;
  extensionList?: StackApplyOptions['extensionList'];
}

/** A new app that answers, and how the others reach it */
interface NewApp {
  plan: PlannedApp;
  state: InstallRunApp;
  app: ProbedApp;
  /** Allseerr may have to use another address than the other apps do */
  linkUrl: string;
}

type Json = Record<string, unknown>;

/**
 * The login NZBGet starts with, as its makers publish it. It is only ever
 * tried on an NZBGet this run has just installed, to replace it.
 */
const NZBGET_FIRST_LOGIN = { username: 'nzbget', password: 'tegbzn6789' };

/** Everything that is in the media folder is below this in every new app */
const DATA = '/data';
const COMPLETE = `${DATA}/usenet/complete`;
const NZBGET_NAME = 'NZBGet';

const APP_TIMEOUT = 15000;
// The app tries the download app before it saves it
const CLIENT_TIMEOUT = 60000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const trimmed = (folder: string): string => folder.replace(/\/+$/, '');

/** What did not work, with the app's own words but never the password */
const noteOf = (
  code: InstallNote['code'],
  error: unknown,
  login: InstallLogin | undefined
): InstallNote => {
  const { detail } = failureOf(error);
  return detail
    ? {
        code,
        detail: login?.password
          ? detail.replaceAll(login.password, '[password]')
          : detail,
      }
    : { code };
};

const addNote = (state: InstallRunApp, note: InstallNote): void => {
  if (!state.notes?.some(({ code }) => code === note.code)) {
    state.notes = [...(state.notes ?? []), note];
  }
};

const fail = (state: InstallRunApp, note: InstallNote): void => {
  state.state = 'failed';
  state.reason = 'setup';
  addNote(state, note);
};

/** Where a new app may answer, the address that lasts longest first */
const addressesOf = async (
  run: InstallRun,
  plan: PlannedApp
): Promise<string[]> => {
  const { network, address } = run.report;
  const gateway = (await isInContainer())
    ? await getDefaultGateway()
    : undefined;
  return [
    // By name, on the network they share with Allseerr
    ...(network ? [`http://${plan.name}:${plan.appPort}`] : []),
    ...[address, gateway, 'host.docker.internal', '127.0.0.1'].flatMap(
      (host) => (host ? [`http://${host}:${plan.port}`] : [])
    ),
  ];
};

/** How the other new apps reach it */
const linkUrlOf = (run: InstallRun, plan: PlannedApp, url: string): string => {
  // One compose file is one network, whatever Allseerr itself is on
  if (run.plan.platform === 'docker') {
    return `http://${plan.name}:${plan.appPort}`;
  }
  return run.report.address ? `http://${run.report.address}:${plan.port}` : url;
};

/**
 * Looks for a new app at one address. The name is looked up once and has to
 * be a local one; its key then goes to that address and nowhere else.
 */
const lookAt = async (
  url: string,
  kind: InstallKind,
  apiKey: string | undefined,
  lookup: HostLookup
): Promise<ProbedApp | undefined> => {
  const addresses = await resolveLocalHost(new URL(url).hostname, lookup);
  if (addresses.length === 0) {
    return undefined;
  }
  const options = { addresses, timeout: 5000, readKeys: false };

  if (kind === 'nzbget') {
    const app = await probeOrigin(url, options);
    return app?.kind === 'nzbget' ? app : undefined;
  }
  const app = apiKey
    ? await probeServarrWithKey(url, apiKey, options)
    : undefined;
  return app?.kind === kind
    ? {
        ...app,
        family: 'servarr',
        url,
        urlBase: '',
        access: 'key_found',
        apiKey,
        addresses,
      }
    : undefined;
};

const waitForApp = async (
  run: InstallRun,
  plan: PlannedApp,
  options: FirstStartOptions
): Promise<ProbedApp> => {
  const until = Date.now() + (options.answer ?? 5 * 60 * 1000);
  const urls = await addressesOf(run, plan);
  do {
    for (const url of urls) {
      const app = await lookAt(
        url,
        plan.kind,
        run.keys?.[plan.kind],
        options.lookup ?? lookupHost
      );
      if (app) {
        return app;
      }
    }
    await wait(options.pause ?? 2000);
  } while (Date.now() < until);
  throw new StackStepError('unreachable');
};

const arrOf = (app: ProbedApp, timeout = APP_TIMEOUT): ArrWriter =>
  new ArrWriter(
    {
      kind: app.kind,
      url: app.url,
      apiKey: app.apiKey ?? '',
      apiVersion: app.apiVersion ?? 'v3',
      addresses: app.addresses,
    },
    timeout
  );

/** The owner's login, in place of the "ask for one" it was started with */
const setArrLogin = async (
  app: ProbedApp,
  login: InstallLogin
): Promise<void> => {
  const api = arrOf(app);
  const host = await api.get<Json>('config/host');
  await api.put(`config/host/${host.id ?? 1}`, {
    ...host,
    authenticationMethod: 'forms',
    authenticationRequired: 'enabled',
    username: login.username,
    password: login.password,
    passwordConfirmation: login.password,
  });
  const now = await api.get<Json>('config/host');
  if (
    now.username !== login.username ||
    String(now.authenticationMethod).toLowerCase() !== 'forms'
  ) {
    throw new StackStepError('not_confirmed');
  }
};

const categories = INSTALLABLE_APPS.flatMap(({ category }) => category ?? []);

/** The categories the apps file under. They have to match to the letter. */
const categoryChanges = (
  settings: { Name: string; Value: string }[]
): { name: string; value: string }[] => {
  const slots = settings.flatMap(({ Name, Value }) => {
    const number = /^category(\d+)\.name$/i.exec(Name)?.[1];
    return number ? [{ number: Number(number), name: Value }] : [];
  });
  let next = Math.max(0, ...slots.map(({ number }) => number)) + 1;
  return categories.flatMap((category) => {
    if (slots.some(({ name }) => name === category)) {
      return [];
    }
    // "Movies" is there from the start, and is used as "movies"
    const slot = slots.find(({ name }) => name.toLowerCase() === category);
    return [
      { name: `Category${slot?.number ?? next++}.Name`, value: category },
    ];
  });
};

/**
 * NZBGet's folders, categories and login, all in one save and one restart, so
 * that the login its makers publish is good for as short as can be.
 */
const setUpNewNzbget = async (
  app: ProbedApp,
  login: InstallLogin,
  options: FirstStartOptions
): Promise<void> => {
  const apiWith = ({ username, password }: InstallLogin) =>
    new NzbgetAPI({
      url: app.url,
      username,
      password,
      timeout: APP_TIMEOUT,
      addresses: app.addresses,
    });
  const mine = apiWith(login);
  let api = apiWith(NZBGET_FIRST_LOGIN);
  try {
    await api.getVersion();
  } catch (e) {
    if (!(e instanceof NzbgetError) || e.reason !== 'unauthorized') {
      throw e;
    }
    // Replaced already, before Allseerr was restarted
    await mine.getVersion();
    api = mine;
  }

  const settings = await readSettings(api);
  const wanted: { name: string; value: string }[] = [
    { name: 'ControlUsername', value: login.username },
    { name: 'ControlPassword', value: login.password },
    // Its own files stay with its settings, the downloads with the media
    { name: 'MainDir', value: '/config' },
    { name: 'NzbDir', value: '/config/nzb' },
    { name: 'QueueDir', value: '/config/queue' },
    { name: 'TempDir', value: '/config/tmp' },
    { name: 'InterDir', value: `${DATA}/usenet/incomplete` },
    { name: 'DestDir', value: COMPLETE },
  ];
  const changes = [
    ...wanted.filter(
      ({ name, value }) => optionValue(settings, name) !== value
    ),
    ...categoryChanges(settings),
  ];
  if (changes.length > 0) {
    await saveSettings(api, changes);
    await restartWith(
      api,
      (live) =>
        [...wanted.slice(2), ...categoryChanges(settings)].every(
          ({ name, value }) => optionValue(live, name) === value
        ),
      options.nzbgetTiming,
      mine
    );
  }
  app.login = login;
  app.access = 'open';
};

interface RootFolder {
  path: string;
  body: Json;
}

const idOf = (profile: StackProfile | undefined): number => {
  if (!profile) {
    throw new StackStepError('no_profile');
  }
  return profile.id;
};

const profilesOf = async (
  api: ArrReader,
  resource: 'qualityprofile' | 'metadataprofile'
): Promise<StackProfile[]> =>
  jsonList(await api.get<unknown>(resource)).flatMap(
    ({ id, name, profileType }) =>
      typeof id === 'number' && typeof name === 'string'
        ? [
            {
              id,
              name,
              ...(typeof profileType === 'string' ||
              typeof profileType === 'number'
                ? { profileType }
                : {}),
            },
          ]
        : []
  );

/** What each app wants to know about a folder before it takes it */
const rootFoldersOf = async (
  api: ArrReader,
  kind: InstallKind
): Promise<RootFolder[]> => {
  const paths = (installableApp(kind)?.mediaFolders ?? []).map(
    (folder) => `${DATA}/${folder}`
  );
  if (kind === 'radarr' || kind === 'sonarr') {
    return paths.map((path) => ({ path, body: { path } }));
  }

  const quality = await profilesOf(api, 'qualityprofile');
  const metadata = await profilesOf(api, 'metadataprofile');
  if (kind === 'lidarr') {
    // The same profiles the connection will suggest
    const { profileId, metadataProfileId } = suggestDefaults(
      kind,
      undefined,
      [],
      quality,
      metadata
    );
    return paths.map((path) => ({
      path,
      body: {
        path,
        name: 'Music',
        defaultQualityProfileId: idOf(
          quality.find(({ id }) => id === profileId)
        ),
        defaultMetadataProfileId: idOf(
          metadata.find(({ id }) => id === metadataProfileId)
        ),
        defaultMonitorOption: 'all',
        defaultNewItemMonitorOption: 'all',
        defaultTags: [],
      },
    }));
  }

  return paths.map((path) => {
    const format = path.endsWith('/audiobooks') ? 'audiobook' : 'ebook';
    const mine = forBookFormat(format, [], quality, metadata);
    const words = format === 'ebook' ? /e-?book/i : /spoken|audio/i;
    return {
      path,
      body: {
        path,
        name: format === 'ebook' ? 'Ebooks' : 'Audiobooks',
        folderType: format === 'ebook' ? 2 : 1,
        [format]: {
          qualityProfileId: idOf(
            mine.qualityProfiles.find(({ name }) => words.test(name)) ??
              mine.qualityProfiles[0]
          ),
          metadataProfileId: idOf(
            mine.metadataProfiles.find(({ name }) =>
              /^standard$/i.test(name)
            ) ?? mine.metadataProfiles[0]
          ),
        },
      },
    };
  });
};

/** Adds the folders the app does not have yet; answers with all of them */
const addRootFolders = async (
  app: ProbedApp,
  kind: InstallKind
): Promise<string[]> => {
  const api = arrOf(app);
  const read = async () =>
    jsonList(await api.get<unknown>('rootfolder')).map(({ path }) =>
      trimmed(String(path))
    );
  const before = await read();
  const folders = await rootFoldersOf(api, kind);
  for (const { path, body } of folders) {
    if (!before.includes(path)) {
      await api.post('rootfolder', body);
    }
  }
  const after = await read();
  if (!folders.every(({ path }) => after.includes(path))) {
    throw new StackStepError('not_confirmed');
  }
  return folders.map(({ path }) => path);
};

/** The fields that say what an app's downloads are filed under */
const CATEGORY_FIELDS: Partial<Record<InstallKind, string[]>> = {
  radarr: ['movieCategory'],
  sonarr: ['tvCategory'],
  lidarr: ['musicCategory'],
  talearr: ['ebookCategory', 'audiobookCategory', 'musicCategory'],
};

interface DownloadApp {
  /** As the other apps reach it */
  url: string;
  login: InstallLogin;
  category: string;
}

const addDownloadApp = async (
  app: ProbedApp,
  kind: InstallKind,
  { url, login, category }: DownloadApp
): Promise<void> => {
  const api = arrOf(app, CLIENT_TIMEOUT);
  const read = async () => jsonList(await api.get<unknown>('downloadclient'));
  const isNzbget = ({ implementation }: Json) => implementation === 'Nzbget';
  if ((await read()).some(isNzbget)) {
    return;
  }
  const schema = jsonList(await api.get<unknown>('downloadclient/schema')).find(
    isNzbget
  );
  if (!schema) {
    throw new StackStepError('not_supported');
  }

  const { hostname, port } = new URL(url);
  const values: Json = {
    host: hostname,
    port: Number(port),
    useSsl: false,
    username: login.username,
    password: login.password,
    // Comics come from the same place as the other books
    comicsCategory: '',
    ...Object.fromEntries(
      (CATEGORY_FIELDS[kind] ?? []).map((name) => [name, category])
    ),
  };
  const field = (name: unknown) =>
    Object.keys(values).find(
      (key) => key.toLowerCase() === String(name).toLowerCase()
    );
  await api.post('downloadclient', {
    ...schema,
    name: NZBGET_NAME,
    enable: true,
    fields: jsonList(schema.fields).map((entry) => {
      const name = field(entry.name);
      return name ? { ...entry, value: values[name] } : entry;
    }),
  });
  if (!(await read()).some(isNzbget)) {
    throw new StackStepError('not_confirmed');
  }
};

// What people call these categories when they set NZBGet up themselves
const CATEGORY_NAMES: Partial<Record<InstallKind, RegExp>> = {
  radarr: /^(movies?|radarr)$/i,
  sonarr: /^(tv|series|sonarr)$/i,
  lidarr: /^(music|lidarr)$/i,
  talearr: /^(e?books?|talearr|chaptarr|readarr)$/i,
};

/**
 * The NZBGet that was there before, for a new app. Only when both are sure to
 * mean the same folder: the one NZBGet downloads to has to be there, at the
 * same place, in the new app. NZBGet itself is not changed.
 */
const usableNzbget = async (
  nzbget: ProbedApp | undefined,
  app: ProbedApp,
  kind: InstallKind
): Promise<DownloadApp | undefined> => {
  if (nzbget?.kind !== 'nzbget' || !nzbget.login) {
    return undefined;
  }
  const live = await new NzbgetAPI({
    url: nzbget.url,
    ...nzbget.login,
    timeout: APP_TIMEOUT,
    addresses: nzbget.addresses,
  }).getConfig();
  const category = live.find(
    ({ Name, Value }) =>
      /^category\d+\.name$/i.test(Name) && CATEGORY_NAMES[kind]?.test(Value)
  )?.Value;
  const main = trimmed(optionValue(live, 'MainDir') ?? '');
  const folder = trimmed(
    (optionValue(live, 'DestDir') ?? '').replace('${MainDir}', main)
  );
  if (!category || !folder.startsWith(`${DATA}/`)) {
    return undefined;
  }
  const parent = folder.slice(0, folder.lastIndexOf('/') + 1);
  const { directories } = await arrOf(app).get<Json>(
    `filesystem?includeFiles=false&path=${encodeURIComponent(parent)}`
  );
  return jsonList(directories).some(
    ({ path }) => trimmed(String(path)) === folder
  )
    ? { url: nzbget.url, login: nzbget.login, category }
    : undefined;
};

/** The line about an installed app in the list of what was changed */
const recordInstall = async (
  run: InstallRun,
  plan: PlannedApp
): Promise<(more: StackChangeValue[]) => Promise<void>> => {
  const url = `http://${run.report.address ?? '127.0.0.1'}:${plan.port}`;
  const values: StackChangeValue[] = [
    { key: 'platform', after: run.plan.platform },
    { key: 'name', after: plan.name },
    { key: 'image', after: plan.image },
    { key: 'port', after: plan.port },
    { key: 'folder', after: plan.folder },
  ];
  const known = (await listStackChanges()).find(
    (change) =>
      change.kind === 'install' &&
      change.app?.kind === plan.kind &&
      change.values.some(({ key, after }) => key === 'run' && after === run.id)
  );
  const { id } =
    known ??
    (await recordStackChange({
      kind: 'install',
      app: { kind: plan.kind, name: plan.label, url },
      values: [{ key: 'run', after: run.id }, ...values],
      by: run.by,
      undo: { type: 'none' },
    }));
  return async (more) => {
    await updateStackChange(id, {
      state: 'applied',
      values: [{ key: 'run', after: run.id }, ...values, ...more],
    });
  };
};

/** Does the list the one button does, and waits until it is done */
const applyAll = async (
  entries: DiscoveredEntry[],
  items: StackApplyItem[],
  run: InstallRun,
  options: FirstStartOptions
): Promise<StackApplyRun> => {
  const started = async (): Promise<StackApplyRun> => {
    const until = Date.now() + 10 * 60 * 1000;
    for (;;) {
      try {
        return startStackApply(keepDiscovery(entries), items, run.by, {
          extensionList: options.extensionList,
          nzbgetTiming: options.nzbgetTiming,
        });
      } catch (e) {
        // Somebody pressed a button on the page in the meantime
        if (
          !(e instanceof StackRequestError && e.status === 409) ||
          Date.now() > until
        ) {
          throw e;
        }
        await wait(options.pause ?? 2000);
      }
    }
  };
  const apply = await started();
  while (apply.running && getStackApplyRun() === apply) {
    await wait(Math.min(options.pause ?? 500, 500));
  }
  return apply;
};

const APPLY_NOTES: Partial<
  Record<StackApplyItem['kind'], InstallNote['code']>
> = {
  connect: 'connect',
  prowlarrLink: 'prowlarr',
  nzbgetFakeDetector: 'fake_detector',
  nzbgetFileNames: 'file_names',
};

/** The names of the entries stay apart, also when there are two of a kind */
const toEntry = ({ app, plan }: NewApp, taken: string[]): DiscoveredEntry => ({
  id: `installed-${plan.kind}`,
  name: freeName(app.label, taken),
  ownName: app.label,
  app,
});

export const setUpNewApps = async (
  run: InstallRun,
  options: FirstStartOptions = {}
): Promise<void> => {
  const { login } = run;
  if (!login) {
    throw new StackStepError('login_needed');
  }
  const started = run.plan.apps.flatMap((plan) => {
    const state = run.apps.find(({ kind }) => kind === plan.kind);
    // Never one the installer did not make itself in this run
    return state?.state === 'started' ? [{ plan, state }] : [];
  });
  started.forEach(({ state }) => {
    state.state = 'setting_up';
  });

  // 1. Each app answers, and gets its login before anything else is done
  const prepared = await Promise.all(
    started.map(async ({ plan, state }): Promise<NewApp | undefined> => {
      try {
        const noted = await recordInstall(run, plan);
        await noted([]);
      } catch (e) {
        logger.warn('An install could not be written down', {
          label: 'Stack',
          app: plan.label,
          errorMessage: e instanceof Error ? e.message : String(e),
        });
      }
      let app: ProbedApp;
      try {
        app = await waitForApp(run, plan, options);
      } catch (e) {
        fail(state, noteOf('no_answer', e, login));
        return undefined;
      }
      try {
        await (plan.kind === 'nzbget'
          ? setUpNewNzbget(app, login, options)
          : setArrLogin(app, login));
      } catch (e) {
        fail(state, noteOf('login', e, login));
        return undefined;
      }
      return { plan, state, app, linkUrl: linkUrlOf(run, plan, app.url) };
    })
  );
  const apps = prepared.filter((app): app is NewApp => !!app);
  const newNzbget = apps.find(({ plan }) => plan.kind === 'nzbget');
  const existing = run.existing?.entries ?? [];
  const oldNzbget = existing.find(({ app }) => app.kind === 'nzbget')?.app;

  apps.forEach(({ app }) => rememberInstalledKey(app));

  // 2. The folders, and the app that downloads into them
  await Promise.all(
    apps.map(async ({ plan, state, app }) => {
      const { kind } = plan;
      const category = installableApp(kind)?.category;
      if (!category) {
        return;
      }
      const values: StackChangeValue[] = [];
      try {
        const folders = await addRootFolders(app, kind);
        values.push(
          ...folders.map((path) => ({ key: 'rootFolder', after: path }))
        );
      } catch (e) {
        addNote(state, noteOf('root_folder', e, login));
      }
      try {
        const download = newNzbget
          ? { url: newNzbget.linkUrl, login, category }
          : await usableNzbget(oldNzbget, app, kind);
        if (download) {
          await addDownloadApp(app, kind, download);
          values.push({ key: 'downloadClient', after: NZBGET_NAME });
        } else {
          addNote(state, { code: 'no_download_app' });
        }
      } catch (e) {
        addNote(state, noteOf('download_app', e, login));
      }
      if (values.length > 0) {
        await recordInstall(run, plan)
          .then((noted) => noted(values))
          .catch(() => undefined);
      }
    })
  );

  apps.forEach(({ state }) => {
    state.state = 'ready';
  });

  // 3. What the one button does, for the new apps and what was ticked
  const entries = [...existing];
  const added = apps.map((app) => {
    const entry = toEntry(
      app,
      entries.map(({ name }) => name)
    );
    entries.push(entry);
    return { ...app, entry };
  });
  const isNew = (entry: DiscoveredEntry) =>
    added.some((app) => app.entry === entry);
  const linkUrl = (entry: DiscoveredEntry) =>
    added.find((app) => app.entry === entry)?.linkUrl;

  const prowlarr =
    added.find(({ plan }) => plan.kind === 'prowlarr')?.entry ??
    existing.find(({ app }) => app.kind === 'prowlarr' && !!app.apiKey);
  // Two new apps can use a name only they know; an old one needs an address
  const linkUrls = (target: DiscoveredEntry) => {
    const bothNew = !!prowlarr && isNew(prowlarr) && isNew(target);
    const address = (entry: DiscoveredEntry | undefined) => {
      const app = added.find((candidate) => candidate.entry === entry);
      if (!app) {
        return undefined;
      }
      return bothNew || !run.report.address
        ? linkUrl(app.entry)
        : `http://${run.report.address}:${app.plan.port}`;
    };
    return { appUrl: address(target), prowlarrUrl: address(prowlarr) };
  };

  const items: StackApplyItem[] = [
    ...added
      .filter(({ plan }) => serviceOf(plan.kind))
      .map(({ entry }) => ({ kind: 'connect' as const, appId: entry.id })),
    ...(prowlarr
      ? entries
          .filter(
            (entry) =>
              !!prowlarrImplementation(entry.app.kind) &&
              !!entry.app.apiKey &&
              (isNew(prowlarr) || isNew(entry))
          )
          .map((entry) => ({
            kind: 'prowlarrLink' as const,
            appId: prowlarr.id,
            targetId: entry.id,
            ...linkUrls(entry),
          }))
      : []),
    ...added
      .filter(({ plan }) => plan.kind === 'nzbget')
      .flatMap(({ entry }) =>
        (['nzbgetFakeDetector', 'nzbgetFileNames'] as const).map((kind) => ({
          kind,
          appId: entry.id,
        }))
      ),
  ];
  const ticked = run.existing?.items ?? [];
  if (items.length + ticked.length > 0) {
    let apply: StackApplyRun;
    try {
      apply = await applyAll(entries, [...items, ...ticked], run, options);
    } catch (e) {
      if (!(e instanceof StackRequestError) || ticked.length === 0) {
        throw e;
      }
      // What was ticked no longer fits what is there: the new apps go on
      apply = await applyAll(entries, items, run, options);
    }
    const byId = (id: string | undefined) =>
      added.find(({ entry }) => entry.id === id);
    for (const step of apply.steps) {
      const code = APPLY_NOTES[step.kind];
      if (step.state !== 'failed' || !code) {
        continue;
      }
      const about = byId(step.targetId ?? step.appId);
      if (!about) {
        // An older app that the new Prowlarr could not be linked to
        const name = step.target?.name;
        const link = name ? byId(step.appId) : undefined;
        if (link) {
          addNote(link.state, { code: 'link_app', detail: name });
        }
        continue;
      }
      const note: InstallNote = {
        code,
        ...(step.detail ? { detail: step.detail } : {}),
      };
      if (step.kind === 'connect') {
        fail(about.state, note);
      } else {
        addNote(about.state, note);
      }
    }
  }

  // The apps that were there use folders of their own, which Allseerr cannot
  // match with the ones of the new NZBGet
  const others = existing.filter(({ app }) => !!serviceOf(app.kind));
  if (newNzbget && others.length > 0) {
    addNote(newNzbget.state, {
      code: 'other_apps',
      detail: others.map(({ name }) => name).join(', '),
    });
  }
};

export const finishInstall: InstallFinisher = (run) => setUpNewApps(run);
