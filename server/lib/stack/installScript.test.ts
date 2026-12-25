import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import type { InstallKind, InstallPlatform } from '@server/lib/stack/catalog';
import { INSTALLABLE_APPS } from '@server/lib/stack/catalog';
import type {
  InstallChoices,
  InstallPlan,
} from '@server/lib/stack/installPlan';
import { planInstall } from '@server/lib/stack/installPlan';
import { parseInstallReport } from '@server/lib/stack/installReport';
import {
  composeFile,
  installScript,
  shellQuote,
  unraidTemplate,
  withoutKeys,
} from '@server/lib/stack/installScript';
import type { FakeServer } from '@server/test/fakeServer';
import { createFakeServer } from '@server/test/fakeServer';

const FIXTURES = path.join(__dirname, 'fixtures');
const ALL = INSTALLABLE_APPS.map(({ kind }) => kind);
const HOUR = 60 * 60;

const keys: Partial<Record<InstallKind, string>> = Object.fromEntries(
  INSTALLABLE_APPS.filter((app) => app.hasFirstSettings).map(
    ({ kind }, index) => [kind, String(index + 1).repeat(32)]
  )
);

const planFor = (choices: InstallChoices): InstallPlan => {
  const { plan, problems } = planInstall(choices, {
    timezone: 'America/New_York',
  });
  assert.deepEqual(problems, []);
  return plan;
};

const servers: FakeServer[] = [];

/** A stand-in server, and the installer for it */
const prepare = (
  platform: InstallPlatform,
  apps: InstallKind[],
  changes: Partial<InstallChoices> = {},
  expiresIn = HOUR
) => {
  const server = createFakeServer(platform);
  servers.push(server);
  const plan = planFor({ platform, apps, ...changes });
  const scriptPath = path.join(server.config, 'install.sh');
  const reportPath = path.join(server.config, 'report');
  const script = installScript({
    plan,
    keys,
    container: 'Allseerr',
    scriptPath,
    reportPath,
    expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
    root: server.root,
  });
  writeFileSync(scriptPath, script);
  writeFileSync(reportPath, '');

  /** The way the pasted line does it: into bash, from the command before it */
  const run = (text = script) => {
    const { status, stdout, stderr } = spawnSync(
      path.join(server.bin, 'bash'),
      [],
      { input: text, env: server.environment as NodeJS.ProcessEnv }
    );
    return {
      status,
      said: stdout.toString(),
      errors: stderr.toString(),
      report: parseInstallReport(readFileSync(reportPath, 'utf8')),
    };
  };
  return { server, plan, script, scriptPath, reportPath, run };
};

afterEach(() => {
  servers.splice(0).forEach((server) => server.remove());
});

/** Nothing the installer did, and nothing but questions to Docker */
const assertUntouched = (
  server: FakeServer,
  before: Record<string, string>
): void => {
  assert.deepEqual(server.snapshot(), before);
  assert.deepEqual(
    server
      .log()
      .filter((line) =>
        /^(docker (pull|compose -f|add)|update_container|chown)|UNEXPECTED/.test(
          line
        )
      ),
    []
  );
};

/** A saved copy, line by line. UPDATE_SAVED_COPIES=1 writes it anew. */
const assertSaved = (name: string, text: string): void => {
  const file = path.join(FIXTURES, name);
  if (process.env.UPDATE_SAVED_COPIES === '1') {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(file, text);
  }
  assert.deepEqual(text.split('\n'), readFileSync(file, 'utf8').split('\n'));
};

describe('what the installer writes', () => {
  it('matches the saved copies line by line', () => {
    const unraid = planFor({ platform: 'unraid', apps: ALL });
    const docker = planFor({ platform: 'docker', apps: ALL });
    const input = {
      keys,
      container: 'Allseerr',
      scriptPath: '/app/config/stack/install.sh',
      reportPath: '/app/config/stack/report-1',
      expiresAt: 1800000000,
    };
    assertSaved('install-unraid.sh', installScript({ ...input, plan: unraid }));
    assertSaved('install-docker.sh', installScript({ ...input, plan: docker }));
    assertSaved('install-compose.txt', composeFile(docker, true));
    for (const app of unraid.apps) {
      assertSaved(
        `install-template-${app.kind}.xml`,
        unraidTemplate(unraid, app)
      );
    }
  });

  it('refuses a plan the page would not have let through', () => {
    const plan = planFor({ platform: 'unraid', apps: ['radarr'] });
    const [app] = plan.apps;
    const write = (
      changed: Partial<InstallPlan>,
      input: Partial<Parameters<typeof installScript>[0]> = {}
    ) =>
      installScript({
        plan: { ...plan, ...changed },
        keys,
        container: 'Allseerr',
        scriptPath: '/app/config/stack/install.sh',
        reportPath: '/app/config/stack/report-1',
        expiresAt: 1800000000,
        ...input,
      });

    assert.ok(write({}));
    for (const value of [`x'$(id)'`, 'a\nid', '`id`', '../x', '-x', 'a"b']) {
      assert.throws(() => write({ apps: [{ ...app, name: value }] }));
      assert.throws(() =>
        write({ apps: [{ ...app, folder: `/mnt/user/appdata/${value}` }] })
      );
      assert.throws(() => write({ mediaFolder: `/mnt/user/${value}` }));
      assert.throws(() => write({ timezone: value }));
      assert.throws(() => write({ folders: [value] }));
      assert.throws(() => write({ apps: [{ ...app, label: value }] }));
      assert.throws(() => write({}, { container: value }));
      assert.throws(() => write({}, { keys: { radarr: value } }));
    }
    assert.throws(() => write({ apps: [{ ...app, image: 'evil/radarr' }] }));
    assert.throws(() => write({ apps: [{ ...app, appPort: 22 }] }));
    assert.throws(() => write({}, { keys: {} }));
    assert.throws(() => write({}, { expiresAt: NaN }));
  });

  it('gives the shell every value as one plain word', () => {
    for (const value of [
      `it's`,
      '$(echo no)',
      '`echo no`',
      '"; echo no; "',
      '$HOME',
      'a\\',
      '*',
      `'\\''`,
    ]) {
      const { stdout } = spawnSync('/bin/bash', [
        '-c',
        `printf %s ${shellQuote(value)}`,
      ]);
      assert.equal(stdout.toString(), value);
    }
    assert.throws(() => shellQuote('a\nb'));
    assert.throws(() => shellQuote('a\0b'));
  });

  it('shows the script without its keys', () => {
    const { script } = prepare('unraid', ALL);
    const shown = withoutKeys(script, keys);
    for (const key of Object.values(keys)) {
      assert.ok(script.includes(key));
      assert.ok(!shown.includes(key));
    }
  });
});

describe('the installer on an Unraid server', () => {
  it('installs everything on an empty one', () => {
    const { server, run, scriptPath } = prepare('unraid', ALL);
    const { status, errors, said, report } = run();

    assert.equal(status, 0, said);
    assert.equal(errors, '');
    assert.equal(report.done, true);
    assert.equal(report.address, '10.20.0.5');
    assert.deepEqual(
      report.apps,
      Object.fromEntries(ALL.map((kind) => [kind, { state: 'started' }]))
    );
    assert.deepEqual(server.containers(), [
      'Talearr',
      'binhex-lidarr',
      'binhex-nzbget',
      'binhex-prowlarr',
      'binhex-radarr',
      'binhex-sonarr',
    ]);
    assert.equal(
      server.read('mnt/user/appdata/binhex-radarr/config.xml'),
      `<Config>\n  <ApiKey>${keys.radarr}</ApiKey>\n  <AuthenticationMethod>Forms</AuthenticationMethod>\n  <AuthenticationRequired>Enabled</AuthenticationRequired>\n</Config>\n`
    );
    assert.equal(
      statSync(
        path.join(server.root, 'mnt/user/appdata/binhex-radarr/config.xml')
      ).mode & 0o777,
      0o600
    );
    assert.equal(
      server.exists('mnt/user/appdata/binhex-nzbget/config.xml'),
      false
    );
    assert.ok(server.exists('mnt/user/data/media/audiobooks'));
    assert.ok(server.exists('mnt/user/data/usenet/complete'));
    // Added to the list Unraid starts its apps from, which had no line end
    assert.equal(
      server.read('var/lib/docker/unraid-autostart'),
      'plex 5\nbinhex-prowlarr\nbinhex-nzbget\nbinhex-radarr\nbinhex-sonarr\nbinhex-lidarr\nTalearr\n'
    );
    // Only what is new got an owner
    const owned = server.log().filter((line) => line.startsWith('chown'));
    assert.ok(owned.every((line) => line.startsWith('chown -h 99:100 ')));
    assert.ok(!owned.some((line) => line.endsWith('/mnt/user/appdata')));
    assert.ok(!server.log().some((line) => line.includes('UNEXPECTED')));
    assert.ok(!existsSync(scriptPath));
  });

  it('does nothing when it was cut off on the way', () => {
    const { server, script, run } = prepare('unraid', ['radarr', 'nzbget']);
    const before = server.snapshot();
    const lines = script.split('\n');
    // After every fourth line, and in the middle of the next one
    for (let count = 1; count < lines.length - 1; count += 4) {
      const cut = lines.slice(0, count).join('\n');
      run(`${cut}\n`);
      run(`${cut}\n${lines[count].slice(0, lines[count].length / 2)}`);
    }
    run(script.slice(0, script.lastIndexOf('main')));
    assert.deepEqual(server.log(), []);
    assert.deepEqual(server.snapshot(), before);
  });

  const inTheWay: [
    string,
    (server: FakeServer) => void,
    ReturnType<typeof parseInstallReport>['taken'],
  ][] = [
    [
      'a name',
      (server) => server.addContainer('binhex-radarr', '7999:7878'),
      [{ app: 'radarr', what: 'name', value: 'binhex-radarr' }],
    ],
    [
      'a port of a running app',
      (server) => server.addContainer('other', '7878:80'),
      [{ app: 'radarr', what: 'port', value: '7878', owner: 'other' }],
    ],
    [
      'a port of an app that is stopped',
      (server) => server.addContainer('sleeping', '6789:80', false),
      [{ app: 'nzbget', what: 'port', value: '6789', owner: 'sleeping' }],
    ],
    [
      'a port of something else',
      (server) => server.set('listening', '22 7878'),
      [{ app: 'radarr', what: 'port', value: '7878' }],
    ],
  ];
  for (const [what, setUp, taken] of inTheWay) {
    it(`stops with nothing changed for ${what}`, () => {
      const { server, run } = prepare('unraid', ['radarr', 'nzbget']);
      setUp(server);
      const before = server.snapshot();
      const { status, said, report } = run();

      assert.equal(status, 1);
      assert.match(said, /Nothing was changed/);
      assert.equal(report.stopped, 'taken');
      assert.deepEqual(report.taken, taken);
      assertUntouched(server, before);
    });
  }

  it('stops for a template and for a settings folder with files', () => {
    const { server, run } = prepare('unraid', ['radarr', 'nzbget']);
    const template =
      'boot/config/plugins/dockerMan/templates-user/my-binhex-nzbget.xml';
    writeFileSync(path.join(server.root, template), 'mine');
    const folder = path.join(server.root, 'mnt/user/appdata/binhex-radarr');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'radarr.db'), 'years of work');
    const before = server.snapshot();

    assert.deepEqual(run().report.taken, [
      { app: 'nzbget', what: 'template', value: 'binhex-nzbget' },
      { app: 'radarr', what: 'folder', value: folder },
    ]);
    assertUntouched(server, before);
  });

  it('follows no link, wherever it is', () => {
    for (const link of [
      'mnt/user/data',
      'mnt/user/data/media',
      'mnt/user/data/usenet/complete',
      'mnt/user/appdata/binhex-radarr',
    ]) {
      for (const target of ['etc', 'gone']) {
        const { server, run } = prepare('unraid', ['radarr', 'nzbget']);
        mkdirSync(path.join(server.root, 'etc'));
        mkdirSync(path.dirname(path.join(server.root, link)), {
          recursive: true,
        });
        symlinkSync(
          path.join(server.root, target),
          path.join(server.root, link)
        );
        const before = server.snapshot();
        const { report } = run();

        assert.equal(report.stopped, 'taken', `${link} to ${target}`);
        assert.deepEqual(
          report.taken.map(({ what }) => what),
          ['place'],
          link
        );
        assertUntouched(server, before);
      }
    }
  });

  it('stops where it cannot work', () => {
    const cases: [string, (server: FakeServer) => void][] = [
      ['root', (server) => server.set('uid', '1000')],
      [
        'server',
        (server) =>
          writeFileSync(
            path.join(server.root, 'var/local/emhttp/var.ini'),
            'fsState="Stopped"\n'
          ),
      ],
      ['room', (server) => server.set('free', '1048576')],
    ];
    for (const [reason, setUp] of cases) {
      const { server, run } = prepare('unraid', ['radarr']);
      setUp(server);
      const before = server.snapshot();
      const { status, report } = run();
      assert.equal(status, 1);
      assert.equal(report.stopped, reason);
      assertUntouched(server, before);
    }
  });

  it('stops for a disk or pool that is not there', () => {
    const { server, run } = prepare('unraid', ['radarr'], {
      mediaFolder: '/mnt/tank/data',
    });
    const before = server.snapshot();
    assert.deepEqual(run().report.taken[0], {
      what: 'place',
      value: `${server.root}/mnt/tank`,
    });
    assertUntouched(server, before);
  });

  it('does nothing with a line that is too old or not known any more', () => {
    const old = prepare('unraid', ['radarr'], {}, -1);
    const before = old.server.snapshot();
    assert.equal(old.run().report.stopped, 'old');
    assertUntouched(old.server, before);

    const down = prepare('unraid', ['radarr']);
    const beforeDown = down.server.snapshot();
    down.server.set('allseerr-down');
    assert.match(down.run().said, /does not know this line/);
    assertUntouched(down.server, beforeDown);

    const refused = prepare('unraid', ['radarr']);
    const beforeRefused = refused.server.snapshot();
    refused.server.set('refuses');
    assert.match(refused.run().said, /Docker does not answer/);
    assertUntouched(refused.server, beforeRefused);
  });

  it('does not start twice at the same time', () => {
    const { server, run, reportPath } = prepare('unraid', ['radarr']);
    writeFileSync(reportPath, `running ${process.pid}\n`);
    const before = server.snapshot();
    assert.match(run().said, /running already, in another terminal/);
    assertUntouched(server, before);
  });

  it('leaves out an app that does not download and goes on', () => {
    const { server, run } = prepare('unraid', ['prowlarr', 'radarr']);
    server.set('no-pull', 'ghcr.io/binhex/arch-prowlarr\n');
    const { status, report } = run();

    assert.equal(status, 0);
    assert.deepEqual(report.apps, {
      prowlarr: { state: 'failed', reason: 'download' },
      radarr: { state: 'started' },
    });
    assert.deepEqual(server.containers(), ['binhex-radarr']);
    assert.ok(!server.exists('mnt/user/appdata/binhex-prowlarr'));
  });

  it('leaves nothing behind of an app that could not be made', () => {
    const { server, run } = prepare('unraid', ['prowlarr', 'radarr']);
    server.set('no-create', 'binhex-prowlarr\n');
    const { report } = run();

    assert.deepEqual(report.apps.prowlarr, {
      state: 'failed',
      reason: 'create',
    });
    assert.ok(!server.exists('mnt/user/appdata/binhex-prowlarr'));
    assert.ok(
      !server.exists(
        'boot/config/plugins/dockerMan/templates-user/my-binhex-prowlarr.xml'
      )
    );
    assert.deepEqual(server.containers(), ['binhex-radarr']);
  });

  it('gives Prowlarr its key where it looks for it on Unraid', () => {
    const { server, run } = prepare('unraid', ['prowlarr']);
    run();
    assert.ok(
      server
        .read('mnt/user/appdata/binhex-prowlarr/prowlarr/config.xml')
        .includes(`<ApiKey>${keys.prowlarr}</ApiKey>`)
    );
    assert.ok(!server.exists('mnt/user/appdata/binhex-prowlarr/config.xml'));

    const elsewhere = prepare('docker', ['prowlarr']);
    elsewhere.run();
    assert.ok(
      elsewhere.server.exists(
        'home/owner/allseerr-stack/settings/prowlarr/config.xml'
      )
    );
  });

  it('starts NZBGet with its own settings, but with our folders', () => {
    const { server, run } = prepare('unraid', ['nzbget']);
    server.set(
      'image-file',
      '# MainDir=<a folder>\nMainDir=/data\nDestDir=${MainDir}/completed\nInterDir=${MainDir}/intermediate\nNzbDir=${MainDir}/nzb\nControlIP=0.0.0.0\n'
    );
    const { report } = run();
    assert.deepEqual(report.apps.nzbget, { state: 'started' });
    assert.equal(
      server.read('mnt/user/appdata/binhex-nzbget/nzbget.conf'),
      '# MainDir=<a folder>\nMainDir=/config\nDestDir=/data/usenet/complete\nInterDir=/data/usenet/incomplete\nNzbDir=${MainDir}/nzb\nControlIP=0.0.0.0\n'
    );
    assert.ok(!server.exists('mnt/user/appdata/binhex-nzbget/nzbget.conf.new'));
  });

  it('starts NZBGet as it is when its settings cannot be read', () => {
    const { server, run } = prepare('unraid', ['nzbget']);
    const { report } = run();
    assert.deepEqual(report.apps.nzbget, { state: 'started' });
    assert.ok(!server.exists('mnt/user/appdata/binhex-nzbget/nzbget.conf'));
  });

  it('writes a settings file again that was cut off halfway', () => {
    const { server, run, reportPath } = prepare('unraid', ['prowlarr']);
    const folder = path.join(
      server.root,
      'mnt/user/appdata/binhex-prowlarr/prowlarr'
    );
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'config.xml.new'), '<Config>\n  <Api');
    writeFileSync(
      reportPath,
      'running 0\nfolders\ndownloading prowlarr\ninstalling prowlarr\n'
    );
    assert.deepEqual(run().report.apps.prowlarr, { state: 'started' });
    assert.ok(
      readFileSync(path.join(folder, 'config.xml'), 'utf8').endsWith(
        '</Config>\n'
      )
    );
    assert.ok(!existsSync(path.join(folder, 'config.xml.new')));
  });

  it('says so when an app was made and does not run', () => {
    const { server, run } = prepare('unraid', ['radarr']);
    server.set('broken', 'binhex-radarr\n');
    assert.deepEqual(run().report.apps.radarr, {
      state: 'failed',
      reason: 'start',
    });
    assert.ok(
      !server.read('var/lib/docker/unraid-autostart').includes('binhex-radarr')
    );
  });

  it('carries on when the line is pasted a second time', () => {
    const { server, run, script, scriptPath } = prepare('unraid', [
      'prowlarr',
      'nzbget',
      'radarr',
    ]);
    // Allseerr goes away while the second app is being made
    server.set(
      'on-start',
      '#!/bin/bash\n[ "$1" != binhex-nzbget ] || : > "$state/allseerr-down"\n'.replace(
        '$state',
        path.join(server.config, '../state')
      )
    );
    const first = run();
    assert.equal(first.status, 1);
    assert.match(first.said, /paste the line again/);
    assert.deepEqual(server.containers(), ['binhex-nzbget', 'binhex-prowlarr']);

    spawnSync('/bin/rm', [
      path.join(server.config, '../state/allseerr-down'),
      path.join(server.config, '../state/on-start'),
    ]);
    const second = run();
    assert.equal(second.status, 0, second.said);
    assert.deepEqual(second.report.apps, {
      prowlarr: { state: 'started' },
      nzbget: { state: 'started' },
      radarr: { state: 'started' },
    });
    // Nothing was made twice
    assert.equal(
      server.log().filter((line) => line.startsWith('update_container')).length,
      3
    );
    assert.equal(
      server.read('var/lib/docker/unraid-autostart'),
      'plex 5\nbinhex-prowlarr\nbinhex-nzbget\nbinhex-radarr\n'
    );

    const third = run(script);
    assert.equal(third.status, 0);
    assert.match(third.said, /done already/);
    assert.ok(!existsSync(scriptPath));
  });

  it('still finds what others have put in the way on a second try', () => {
    const { server, run, reportPath } = prepare('unraid', ['radarr', 'sonarr']);
    writeFileSync(
      reportPath,
      'running 0\nfolders\ndownloading radarr\ninstalling radarr\nstarted radarr\n'
    );
    server.addContainer('binhex-radarr', '7878:7878');
    server.addContainer('other', '8989:80');
    const { said, report } = run();
    assert.match(said, /Nothing more was changed/);
    assert.deepEqual(report.taken, [
      { app: 'sonarr', what: 'port', value: '8989', owner: 'other' },
    ]);
  });

  it('takes folders with spaces for what they are', () => {
    const { server, run } = prepare('unraid', ['radarr'], {
      mediaFolder: '/mnt/user/My Media/all of it',
      changes: { radarr: { folder: '/mnt/user/appdata/my radarr' } },
    });
    const { status, errors } = run();
    assert.equal(status, 0);
    assert.equal(errors, '');
    assert.ok(server.exists('mnt/user/My Media/all of it/media/movies'));
    assert.ok(server.exists('mnt/user/appdata/my radarr/config.xml'));
    assert.ok(!server.exists('mnt/user/My'));
  });
});

describe('the installer on another Docker server', () => {
  it('installs everything from a compose file', () => {
    const { server, run, plan } = prepare('docker', ALL);
    const { status, errors, said, report } = run();

    assert.equal(status, 0, said);
    assert.equal(errors, '');
    assert.equal(report.done, true);
    assert.equal(report.network, undefined);
    assert.deepEqual(
      report.apps,
      Object.fromEntries(ALL.map((kind) => [kind, { state: 'started' }]))
    );
    assert.deepEqual(server.containers(), [...ALL].sort());
    assert.equal(
      server.read('home/owner/allseerr-stack/compose.yaml'),
      composeFile(plan)
    );
    assert.equal(
      server.read('home/owner/allseerr-stack/.env'),
      `STACK_UID=1000\nSTACK_GID=1000\nSTACK_DATA='${server.home}/allseerr-stack/data'\nSTACK_NETWORK=\n`
    );
    assert.ok(
      server
        .read('home/owner/allseerr-stack/settings/sonarr/config.xml')
        .includes(keys.sonarr ?? '-')
    );
    assert.ok(server.exists('home/owner/allseerr-stack/data/media/tv'));
    assert.ok(!server.exists('home/owner/allseerr-stack/compose.yaml.new'));
  });

  it('puts the apps on the network Allseerr is on', () => {
    const { server, run, plan } = prepare('docker', ['radarr']);
    server.set('networks', 'bridge media_default ');
    assert.equal(run().report.network, 'media_default');
    assert.match(
      server.read('home/owner/allseerr-stack/.env'),
      /^STACK_NETWORK=media_default$/m
    );
    assert.equal(
      server.read('home/owner/allseerr-stack/compose.yaml'),
      composeFile(plan, true)
    );
  });

  it('gives the files to the owner when it was started with sudo', () => {
    const { server, run } = prepare('docker', ['radarr']);
    server.set('uid', '0');
    server.environment.HOME = '/root';
    server.environment.SUDO_UID = '1001';
    server.environment.SUDO_GID = '1001';
    assert.equal(run().status, 0);
    assert.match(
      server.read('home/owner/allseerr-stack/.env'),
      /^STACK_UID=1001\nSTACK_GID=1001$/m
    );
    const owned = server.log().filter((line) => line.startsWith('chown'));
    assert.ok(owned.length > 0);
    assert.ok(owned.every((line) => line.startsWith('chown -h 1001:1001 ')));
  });

  it('stops with nothing changed for each thing in the way', () => {
    const cases: [string, string | undefined, (server: FakeServer) => void][] =
      [
        ['taken', 'name', (server) => server.addContainer('radarr')],
        ['taken', 'port', (server) => server.set('listening', '7878')],
        [
          'taken',
          'stack',
          (server) => {
            mkdirSync(path.join(server.home, 'allseerr-stack'));
            writeFileSync(
              path.join(server.home, 'allseerr-stack/compose.yaml'),
              'mine'
            );
          },
        ],
        [
          'taken',
          'place',
          (server) =>
            symlinkSync(server.root, path.join(server.home, 'allseerr-stack')),
        ],
        [
          'unraid',
          undefined,
          (server) => {
            mkdirSync(path.join(server.root, 'etc'));
            writeFileSync(path.join(server.root, 'etc/unraid-version'), '7');
          },
        ],
        ['compose', undefined, (server) => server.set('no-compose')],
        ['server', undefined, (server) => server.set('uname', 'Darwin')],
        ['room', undefined, (server) => server.set('free', '1024')],
      ];
    for (const [reason, what, setUp] of cases) {
      const { server, run } = prepare('docker', ['radarr']);
      setUp(server);
      const before = server.snapshot();
      const { status, report } = run();
      assert.equal(status, 1);
      assert.equal(report.stopped, reason);
      if (what) {
        assert.ok(
          report.taken.some((taken) => taken.what === what),
          what
        );
      }
      assertUntouched(server, before);
    }
  });

  it('keeps an app that could not be made out of the compose file', () => {
    const { server, run } = prepare('docker', ['prowlarr', 'radarr']);
    server.set('no-create', 'prowlarr\n');
    const { report } = run();
    assert.deepEqual(report.apps, {
      prowlarr: { state: 'failed', reason: 'create' },
      radarr: { state: 'started' },
    });
    const compose = server.read('home/owner/allseerr-stack/compose.yaml');
    assert.ok(!compose.includes('prowlarr'));
    assert.ok(compose.includes('  radarr:\n'));
  });

  it('takes its own files back when not one app downloads', () => {
    const { server, run } = prepare('docker', ['radarr']);
    server.set('no-pull', 'lscr.io/linuxserver/radarr:latest\n');
    const { report } = run();
    assert.equal(report.done, true);
    assert.deepEqual(report.apps.radarr, {
      state: 'failed',
      reason: 'download',
    });
    assert.ok(!server.exists('home/owner/allseerr-stack/compose.yaml'));
    assert.ok(!server.exists('home/owner/allseerr-stack/settings'));
  });
});

describe('the report', () => {
  it('skips what the installer does not write', () => {
    const report = parseInstallReport(
      [
        'running 12',
        'looking 8.8.8.8',
        'network $(id)',
        'taken radarr name',
        'taken evil port 80 x',
        'taken radarr port 7878 $(id)',
        'used 1 99999 x 8080',
        'started <script>',
        'failed radarr because',
        'room lots little',
        'hello',
      ].join('\n')
    );
    assert.deepEqual(report, {
      heard: true,
      creating: false,
      network: undefined,
      stopped: undefined,
      room: undefined,
      taken: [{ app: 'radarr', what: 'port', value: '7878' }],
      usedPorts: [1, 8080],
      apps: { radarr: { state: 'failed', reason: 'create' } },
      done: false,
    });
  });
});
