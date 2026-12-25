import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { InstallKind } from '@server/lib/stack/catalog';
import {
  folderProblem,
  isContainerName,
  isServerPort,
  isTimezone,
  loginProblem,
  planInstall,
} from '@server/lib/stack/installPlan';

const ALL: InstallKind[] = [
  'radarr',
  'sonarr',
  'lidarr',
  'talearr',
  'prowlarr',
  'nzbget',
];

/** What somebody could try to get into a script that runs as root */
const HOSTILE = [
  `it's`,
  `"quoted"`,
  '$(touch /tmp/x)',
  '`touch /tmp/x`',
  '${HOME}',
  'a;reboot',
  'a&&reboot',
  'a|sh',
  'a\nreboot',
  'a\rreboot',
  'a\0b',
  'a\\b',
  '<Config>',
  'a>b',
  'a*b',
  'a?b',
  '!x',
  '#x',
  'a:b',
  'a,b',
  '\u202eevil',
  'caf\u00e9',
  '',
  ' ',
];

describe('the rules for what can be typed', () => {
  it('takes nothing hostile as a name, folder or time zone', () => {
    for (const value of HOSTILE) {
      assert.equal(isContainerName(value), false, JSON.stringify(value));
      assert.equal(isTimezone(value), false, JSON.stringify(value));
      for (const folder of [
        value,
        `/mnt/user/${value}`,
        `/mnt/user/${value}/data`,
        `/mnt/user/data/${value}`,
      ]) {
        assert.ok(folderProblem(folder, 'unraid'), JSON.stringify(folder));
      }
      assert.ok(folderProblem(`~/${value}`, 'docker'), JSON.stringify(value));
    }
    for (const name of [
      '-rf',
      '--help',
      '.hidden',
      'a.b',
      'a/b',
      'a'.repeat(49),
    ]) {
      assert.equal(isContainerName(name), false, name);
    }
  });

  it('takes no folder that leads somewhere else', () => {
    for (const folder of [
      '/mnt/user/../../etc',
      '/mnt/user/data/..',
      '/mnt/user/./data',
      '/mnt/user//data',
      '/mnt/user/data/',
      '/mnt/user/-rf',
      '/mnt/user/.hidden',
      '/mnt/user/data ',
      'mnt/user/data',
      '~',
      '~root/data',
      '/',
    ]) {
      assert.equal(folderProblem(folder, 'unraid'), 'folder_invalid', folder);
    }
    for (const folder of [
      '/etc/data',
      '/boot/config',
      '/mnt/data',
      '/data/x',
    ]) {
      assert.equal(folderProblem(folder, 'unraid'), 'folder_outside', folder);
    }
    for (const folder of ['/etc/x', '/usr/data', '/VAR/lib', '/root/data']) {
      assert.equal(folderProblem(folder, 'docker'), 'folder_system', folder);
    }
    for (const [folder, platform] of [
      ['/mnt/user/data', 'unraid'],
      ['/mnt/cache/My Media/new data', 'unraid'],
      ['/srv/media', 'docker'],
      ['~/allseerr-stack/data', 'docker'],
    ] as const) {
      assert.equal(folderProblem(folder, platform), undefined, folder);
    }
  });

  it('takes only ports the apps can have', () => {
    for (const port of [0, 80, 1023, 65536, 78.5, NaN, '7878', undefined]) {
      assert.equal(isServerPort(port), false, String(port));
    }
    assert.ok(isServerPort(1024) && isServerPort(65535));
  });

  it('asks for a login every app can store', () => {
    const problem = (username: unknown, password: unknown) =>
      loginProblem({ username, password });
    assert.equal(problem('owner', 'correct horse'), undefined);
    assert.equal(problem('me@example.com', `it's "$5" & <b>`), undefined);
    assert.equal(problem('a:b', 'correct horse'), 'username_invalid');
    assert.equal(problem('', 'correct horse'), 'username_invalid');
    assert.equal(problem('owner', 'short'), 'password_short');
    assert.equal(problem('owner', undefined), 'password_short');
    for (const password of [
      'line\nbreaks',
      ' spaces around ',
      'an ${option} name',
      '********',
      'caf\u00e9 au lait',
      'x'.repeat(129),
    ]) {
      assert.equal(problem('owner', password), 'password_invalid', password);
    }
  });
});

describe('the plan of an install', () => {
  it('lists every app, port and folder for Unraid', () => {
    const { plan, problems } = planInstall(
      { platform: 'unraid', apps: ALL },
      { timezone: 'America/New_York' }
    );

    assert.deepEqual(problems, []);
    assert.deepEqual(
      plan.apps.map(({ name, port, folder }) => [name, port, folder]),
      [
        ['binhex-prowlarr', 9696, '/mnt/user/appdata/binhex-prowlarr'],
        ['binhex-nzbget', 6789, '/mnt/user/appdata/binhex-nzbget'],
        ['binhex-radarr', 7878, '/mnt/user/appdata/binhex-radarr'],
        ['binhex-sonarr', 8989, '/mnt/user/appdata/binhex-sonarr'],
        ['binhex-lidarr', 8686, '/mnt/user/appdata/binhex-lidarr'],
        ['Talearr', 8789, '/mnt/user/appdata/talearr'],
      ]
    );
    assert.equal(plan.mediaFolder, '/mnt/user/data');
    assert.deepEqual(plan.folders, [
      'media/movies',
      'media/tv',
      'media/music',
      'media/books',
      'media/audiobooks',
      'usenet/incomplete',
      'usenet/complete',
      'usenet/complete/movies',
      'usenet/complete/tv',
      'usenet/complete/music',
      'usenet/complete/books',
    ]);
  });

  it('only creates the folders the chosen apps use', () => {
    const { plan } = planInstall({ platform: 'docker', apps: ['sonarr'] });
    assert.deepEqual(plan.folders, ['media/tv']);
    assert.equal(plan.stackFolder, '~/allseerr-stack');
    assert.equal(plan.apps[0].folder, '~/allseerr-stack/settings/sonarr');
    assert.equal(plan.timezone, 'Etc/UTC');
  });

  it('moves a usual port that is taken to the next free one', () => {
    const { plan, problems } = planInstall(
      {
        platform: 'unraid',
        apps: ['radarr', 'sonarr'],
        changes: { sonarr: { port: 7879 } },
      },
      { takenPorts: new Set([7878, 7880]) }
    );
    assert.deepEqual(problems, []);
    assert.deepEqual(
      plan.apps.map(({ port, portMoved }) => [port, portMoved]),
      [
        [7881, true],
        [7879, undefined],
      ]
    );
  });

  it('says so when a port that was typed is taken', () => {
    const { problems } = planInstall(
      {
        platform: 'unraid',
        apps: ['radarr'],
        changes: { radarr: { port: 8080 } },
      },
      { takenPorts: new Set([8080]) }
    );
    assert.deepEqual(problems, [
      { code: 'port_taken', field: 'port', app: 'radarr' },
    ]);
  });

  it('finds what is given out twice', () => {
    const { problems } = planInstall({
      platform: 'unraid',
      apps: ['radarr', 'sonarr'],
      changes: {
        radarr: { name: 'Movies', port: 9000, folder: '/mnt/user/appdata/a' },
        sonarr: { name: 'movies', port: 9000, folder: '/mnt/user/appdata/A/b' },
      },
    });
    assert.deepEqual(problems, [
      { code: 'name_twice', field: 'name', app: 'sonarr' },
      { code: 'port_twice', field: 'port', app: 'sonarr' },
      { code: 'folder_shared', field: 'folder', app: 'sonarr' },
    ]);
  });

  it('keeps media and settings apart', () => {
    const problemsOf = (
      ...[choices, options]: Parameters<typeof planInstall>
    ) => planInstall(choices, options).problems.map(({ code }) => code);

    assert.deepEqual(problemsOf({ platform: 'unraid', apps: [] }), ['no_apps']);
    assert.deepEqual(
      problemsOf({
        platform: 'unraid',
        apps: ['radarr'],
        mediaFolder: '/mnt/user/appdata',
      }),
      ['folder_system', 'folder_shared']
    );
    assert.deepEqual(
      problemsOf({
        platform: 'unraid',
        apps: ['radarr'],
        mediaFolder: '/mnt/user/data',
        changes: { radarr: { folder: '/mnt/user/data/radarr' } },
      }),
      ['folder_shared']
    );
    assert.deepEqual(
      problemsOf({
        platform: 'unraid',
        apps: ['radarr'],
        changes: { radarr: { folder: '/mnt/user/appdata' } },
      }),
      ['folder_system']
    );
    assert.deepEqual(
      problemsOf({
        platform: 'docker',
        apps: ['radarr'],
        mediaFolder: '~/allseerr-stack',
      }),
      ['folder_shared']
    );
    assert.deepEqual(
      problemsOf({
        platform: 'docker',
        apps: ['radarr'],
        mediaFolder: '/srv/media',
        stackFolder: '/srv/stack',
      }),
      []
    );
  });
});
