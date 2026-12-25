import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import type { InstallChoices } from '@server/lib/stack/installPlan';
import type { InstallRun } from '@server/lib/stack/installRun';
import {
  dropInstallRun,
  forgetInstallRun,
  getInstallRun,
  giveInstallLogin,
  installFolder,
  installLine,
  proposeInstall,
  readableScript,
  setInstallFinisher,
  startInstallRun,
  toPublicInstallRun,
} from '@server/lib/stack/installRun';
import type { InstallTarget } from '@server/lib/stack/installTarget';
import { getInstallTarget } from '@server/lib/stack/installTarget';
import { settleBackgroundTasks } from '@server/utils/backgroundTasks';

const target: InstallTarget = { platform: 'unraid', container: 'Allseerr' };
const login = { username: 'owner', password: 'correct horse' };
const choices: InstallChoices = {
  platform: 'unraid',
  apps: ['radarr', 'nzbget'],
};

const start = (changed: Partial<InstallChoices> = {}) =>
  startInstallRun(
    target,
    { ...choices, ...changed },
    { by: { id: 1, name: 'Admin' }, login }
  );

const file = (name: string) => path.join(installFolder(), name);
const says = (run: InstallRun, ...lines: string[]) =>
  appendFileSync(file(`report-${run.id}`), `${lines.join('\n')}\n`);
const mode = (name: string) => statSync(name).mode & 0o777;

const stateOf = async () => (await getInstallRun())?.state;

afterEach(async () => {
  setInstallFinisher(undefined);
  await settleBackgroundTasks();
  await forgetInstallRun();
  if (existsSync(installFolder())) {
    readdirSync(installFolder()).forEach((name) =>
      spawnSync('/bin/rm', [file(name)])
    );
  }
});

/** Pasted again, the line says so and does nothing. No key is left. */
const onlyTheUsedLineIsLeft = () => {
  assert.deepEqual(readdirSync(installFolder()), ['install.sh']);
  assert.equal(mode(file('install.sh')), 0o600);
  const left = readFileSync(file('install.sh'), 'utf8');
  assert.doesNotMatch(left, /[0-9a-f]{32}/);
  // Without a path there is nothing it could run
  const { status, stdout, stderr } = spawnSync('/bin/bash', [], {
    input: left,
    env: { ...process.env, PATH: '' },
    encoding: 'utf8',
  });
  assert.equal(status, 0);
  assert.match(stdout, /used already[^]*Nothing was changed/);
  assert.equal(stderr, '');
};

describe('one install', () => {
  it('writes files only Allseerr can read, and deletes them at the end', async () => {
    const run = await start();
    assert.equal(run.state, 'waiting');
    assert.equal(mode(installFolder()), 0o700);
    const names = readdirSync(installFolder()).sort();
    assert.deepEqual(names, ['install.json', 'install.sh', `report-${run.id}`]);
    names.forEach((name) => assert.equal(mode(file(name)), 0o600, name));

    const script = readFileSync(file('install.sh'), 'utf8');
    assert.match(run.keys?.radarr ?? '', /^[0-9a-f]{32}$/);
    assert.ok(script.includes(run.keys?.radarr ?? '-'));
    for (const name of names) {
      assert.ok(!readFileSync(file(name), 'utf8').includes(login.password));
    }

    says(run, 'running 1', 'looking 10.20.0.5');
    assert.equal(await stateOf(), 'looking');
    says(run, 'folders', 'downloading nzbget');
    assert.equal(await stateOf(), 'installing');
    says(run, 'installing nzbget', 'started nzbget', 'failed radarr download');
    says(run, 'done');
    await getInstallRun();
    await settleBackgroundTasks();

    const done = toPublicInstallRun(await getInstallRun());
    assert.equal(done.state, 'done');
    assert.deepEqual(
      done.apps.map(({ kind, state, reason, url }) => [
        kind,
        state,
        reason,
        url,
      ]),
      [
        ['nzbget', 'started', undefined, 'http://10.20.0.5:6789'],
        ['radarr', 'failed', 'download', 'http://10.20.0.5:7878'],
      ]
    );
    onlyTheUsedLineIsLeft();
    assert.equal(run.keys, undefined);
    assert.equal(run.login, undefined);
  });

  it('tells the page no key and no login', async () => {
    const run = await start();
    const key = run.keys?.radarr ?? '-';
    const page = JSON.stringify(toPublicInstallRun(run));
    assert.ok(!page.includes(key));
    assert.ok(!page.includes(login.password));
    assert.equal(
      toPublicInstallRun(run).line,
      `docker exec Allseerr cat ${file('install.sh')} | bash`
    );
    const script = await readableScript();
    assert.ok(script?.startsWith('#!/bin/bash'));
    assert.ok(!script?.includes(key));
  });

  it('writes a new file where a link was laid', async () => {
    await start();
    const other = path.join(installFolder(), '..', 'other.txt');
    writeFileSync(other, 'mine');
    spawnSync('/bin/rm', [file('install.sh')]);
    symlinkSync(other, file('install.sh'));
    await start();
    assert.equal(readFileSync(other, 'utf8'), 'mine');
    assert.ok(readFileSync(file('install.sh'), 'utf8').startsWith('#!'));
  });

  it('sets the apps up with the login once they have started', async () => {
    let seen: unknown;
    setInstallFinisher(async (run) => {
      seen = [run.login, Object.keys(run.keys ?? {}), run.state];
      run.apps.forEach((app) => (app.state = 'ready'));
    });
    const run = await start({ apps: ['radarr'] });
    says(run, 'running 1', 'folders', 'started radarr', 'done');
    await getInstallRun();
    await settleBackgroundTasks();
    assert.deepEqual(seen, [login, ['radarr'], 'setting_up']);
    assert.equal((await getInstallRun())?.state, 'done');
    assert.equal((await getInstallRun())?.apps[0].state, 'ready');
  });

  it('is one at a time, and a new line takes the place of an unused one', async () => {
    const first = await start();
    const second = await start({ apps: ['sonarr'] });
    assert.ok(!existsSync(file(`report-${first.id}`)));
    says(second, 'running 1');
    await assert.rejects(start(), { status: 409 });
    await assert.rejects(dropInstallRun(), { status: 409 });
  });

  it('can be taken back before it was started', async () => {
    await start();
    await dropInstallRun();
    assert.equal(await getInstallRun(), undefined);
    onlyTheUsedLineIsLeft();
  });

  it('refuses a plan with a problem, and one without a login', async () => {
    await assert.rejects(start({ mediaFolder: '/mnt/user/$(id)' }), {
      status: 400,
    });
    await assert.rejects(startInstallRun(target, choices, { by: undefined }), {
      status: 400,
    });
    assert.equal(await getInstallRun(), undefined);
  });

  it('deletes everything after an hour without a start', async () => {
    const run = await start();
    run.expiresAt = Date.now() - 1;
    assert.equal(await stateOf(), 'expired');
    onlyTheUsedLineIsLeft();
    assert.equal(run.login, undefined);
  });

  it('deletes the keys after an hour, also while it goes on', async () => {
    const run = await start();
    says(run, 'running 1', 'folders', 'started nzbget', 'downloading radarr');
    run.expiresAt = Date.now() - 1;
    assert.equal(await stateOf(), 'installing');
    assert.deepEqual(readdirSync(installFolder()).sort(), [
      'install.sh',
      `report-${run.id}`,
    ]);
    assert.ok(run.keys);
    const left = readFileSync(file('install.sh'), 'utf8');
    Object.values(run.keys).forEach((key) => assert.ok(!left.includes(key)));
  });

  it('goes on with what has started when the installer is gone', async () => {
    const run = await start();
    says(run, 'running 1', 'folders', 'started nzbget', 'downloading radarr');
    const longAgo = new Date(Date.now() - 61 * 60 * 1000);
    utimesSync(file(`report-${run.id}`), longAgo, longAgo);
    await getInstallRun();
    await settleBackgroundTasks();
    assert.equal(await stateOf(), 'done');
    assert.deepEqual(run.apps, [
      { kind: 'nzbget', state: 'started', reason: undefined },
      { kind: 'radarr', state: 'failed', reason: 'stopped' },
    ]);
  });
});

describe('an install after a restart of Allseerr', () => {
  it('carries on, and asks for the login again', async () => {
    let password: string | undefined;
    setInstallFinisher(async (run) => {
      password = run.login?.password;
    });
    const { id, keys } = await start();
    await forgetInstallRun();

    const run = await getInstallRun();
    assert.equal(run?.id, id);
    assert.deepEqual(run?.keys, keys);
    assert.equal(run?.login, undefined);
    assert.ok(run);
    await assert.rejects(giveInstallLogin(login), { status: 409 });
    says(run, 'running 1', 'folders', 'started radarr', 'done');
    assert.equal(await stateOf(), 'needs_login');
    await giveInstallLogin(login);
    await settleBackgroundTasks();
    assert.equal(await stateOf(), 'done');
    assert.equal(password, login.password);
  });

  it('leaves no key behind when there is nothing to carry on', async () => {
    await start();
    await forgetInstallRun();
    writeFileSync(file('install.json'), '{"id":');
    assert.equal(await getInstallRun(), undefined);
    assert.deepEqual(readdirSync(installFolder()), []);
  });
});

describe('a stopped install', () => {
  it('proposes something else for what was in the way', async () => {
    const run = await start();
    says(
      run,
      'running 1',
      'taken radarr name binhex-radarr',
      'taken radarr folder /mnt/user/appdata/binhex-radarr',
      'taken radarr port 7878 binhex-radarr',
      'used 22 7878 7879',
      'stopped taken'
    );
    assert.equal(await stateOf(), 'stopped');
    onlyTheUsedLineIsLeft();

    const proposal = proposeInstall(run);
    assert.deepEqual(
      proposal.changes.map(({ field, from, to }) => [field, from, to]),
      [
        ['port', '7878', '7880'],
        ['name', 'binhex-radarr', 'binhex-radarr-2'],
        [
          'folder',
          '/mnt/user/appdata/binhex-radarr',
          '/mnt/user/appdata/binhex-radarr-2',
        ],
      ]
    );

    // The new line needs no login: it is still known
    const next = await startInstallRun(target, proposal.choices, {
      by: undefined,
    });
    assert.deepEqual(next.login, login);
    assert.equal(
      next.plan.apps.find(({ kind }) => kind === 'radarr')?.port,
      7880
    );
  });

  it('proposes another stack folder and leaves the media where it was', async () => {
    const run = await start({ platform: 'docker' });
    says(
      run,
      'running 1',
      'taken - stack /home/owner/allseerr-stack',
      'stopped taken'
    );
    await getInstallRun();
    const { choices: proposed } = proposeInstall(run);
    assert.equal(proposed.stackFolder, '~/allseerr-stack-2');
    assert.equal(proposed.mediaFolder, '~/allseerr-stack/data');
  });

  it('has nothing to propose for a folder that is a link', async () => {
    const run = await start();
    says(run, 'running 1', 'taken - place /mnt/user/data', 'stopped taken');
    await getInstallRun();
    const proposal = proposeInstall(run);
    assert.deepEqual(proposal.changes, []);
    assert.deepEqual(proposal.unusable, ['/mnt/user/data']);
  });

  it('switches to Unraid when the server turns out to be one', async () => {
    const run = await start({ platform: 'docker' });
    says(run, 'running 1', 'stopped unraid');
    await getInstallRun();
    assert.deepEqual(proposeInstall(run).choices, {
      platform: 'unraid',
      apps: choices.apps,
    });
  });
});

describe('the server Allseerr runs on', () => {
  const { HOST_CONTAINERNAME, HOST_OS } = process.env;
  afterEach(() => {
    for (const [name, value] of Object.entries({
      HOST_CONTAINERNAME,
      HOST_OS,
    })) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('is known by the name Unraid gives the container', async () => {
    process.env.HOST_CONTAINERNAME = 'Allseerr';
    process.env.HOST_OS = 'Unraid';
    assert.deepEqual(await getInstallTarget(), target);
    const run = await start();
    assert.match(installLine(run), /^docker exec Allseerr cat \//);
  });

  it('takes no name that would do something in a shell', async () => {
    process.env.HOST_CONTAINERNAME = 'x; reboot';
    process.env.HOST_OS = 'Unraid';
    assert.notEqual((await getInstallTarget())?.container, 'x; reboot');
  });
});
