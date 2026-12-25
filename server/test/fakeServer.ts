import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * A server for the installer to run on: a folder that stands in for the whole
 * disk, and a folder of commands that stand in for Docker and the rest. The
 * script gets that folder as its whole PATH, so it cannot reach the real
 * thing, whatever it does.
 */

// What the installer may use of the machine the tests run on
const REAL_TOOLS = [
  'awk',
  'bash',
  'cat',
  'cut',
  'date',
  'grep',
  'head',
  'ls',
  'mkdir',
  'mv',
  'rm',
  'rmdir',
  'sed',
  'sh',
  'sort',
  'tail',
  'tr',
];

/** Answers like Docker, from the files in `$state` */
const DOCKER = `
printf 'docker %s\\n' "$*" | tr '\\n' ' ' >> "$state/log"
echo >> "$state/log"
add() { # name image port:port
  printf '%s\\n' "$2" > "$state/containers/$1"
  [ -z "$3" ] || printf '%s/tcp %s /%s\\n' "\${3#*:}" "\${3%:*}" "$1" >> "$state/ports"
  if grep -qx "$1" "$state/broken" 2>/dev/null; then echo false; else echo true; fi > "$state/running/$1"
  if [ -x "$state/on-start" ]; then "$state/on-start" "$1" "$2" "$3"; fi
}
[ ! -e "$state/refuses" ] || exit 1
case "$1 $2" in
  'info -f') cat "$state/docker-root" ;;
  'ps -aq') ls "$state/containers" ;;
  'exec '*)
    shift
    [ "$1" != -i ] || shift
    [ "$1" = "$(cat "$state/allseerr")" ] || exit 1
    [ ! -e "$state/allseerr-down" ] || exit 1
    shift
    "$@"
    ;;
  'container inspect')
    shift 2
    if [ "$1" = -f ]; then
      [ -f "$state/containers/$3" ] && cat "$state/running/$3"
    else
      [ -f "$state/containers/$1" ]
    fi
    ;;
  'network inspect') echo bridge ;;
  'inspect -f')
    case "$3" in
      *PortBindings*) cat "$state/ports" 2>/dev/null ;;
      *Networks*) cat "$state/networks" ;;
      *) exit 99 ;;
    esac
    ;;
  'pull '*)
    if grep -qx "$2" "$state/no-pull" 2>/dev/null; then exit 1; fi
    if [ -x "$state/on-pull" ]; then "$state/on-pull" "$2"; fi
    ;;
  'run --rm')
    # Reads a file out of an image
    [ "$3 $4" = '--entrypoint cat' ] || exit 99
    cat "$state/image-file" 2>/dev/null
    ;;
  'compose version') [ ! -e "$state/no-compose" ] ;;
  'compose -f')
    [ "$4 $5" = 'up -d' ] || exit 99
    service="$(sed -n "/^  $6:\\$/,/^  [a-z]*:\\$/p" "$3")"
    name="$(printf '%s\\n' "$service" | sed -n 's/^    container_name: "\\(.*\\)"$/\\1/p')"
    image="$(printf '%s\\n' "$service" | sed -n 's/^    image: "\\(.*\\)"$/\\1/p')"
    port="$(printf '%s\\n' "$service" | sed -n 's/^      - "\\([0-9]*:[0-9]*\\)"$/\\1/p')"
    [ -n "$name" ] || exit 1
    if grep -qx "$name" "$state/no-create" 2>/dev/null; then exit 1; fi
    add "$name" "$image" "$port"
    ;;
  'add '*) shift; add "$@" ;;
  *) echo "UNEXPECTED docker $*" >> "$state/log"; exit 99 ;;
esac
`;

/** Unraid's own installer: makes the app from its template */
const UPDATE_CONTAINER = `
echo "update_container $*" >> "$state/log"
[ "$2" = ca_docker_run_override ] || exit 99
template="$templates/my-$1.xml"
[ -f "$template" ] || exit 1
if grep -qx "$1" "$state/no-create" 2>/dev/null; then exit 1; fi
image="$(sed -n 's:.*<Repository>\\(.*\\)</Repository>.*:\\1:p' "$template")"
port="$(sed -n 's:.*Target="\\([0-9]*\\)".*Type="Port".*>\\([0-9]*\\)</Config>.*:\\2\\:\\1:p' "$template")"
docker add "$1" "$image" "$port"
`;

export interface FakeServer {
  /** The folder that stands in for the disk */
  root: string;
  /** The folder of commands: the whole PATH of the script */
  bin: string;
  /** The owner's own folder */
  home: string;
  /** Allseerr's config folder, where the script and report are */
  config: string;
  environment: Record<string, string>;
  /** Every call of Docker and of Unraid's installer, in order */
  log: () => string[];
  /** Leaves a file for the stand-in commands to act on */
  set: (name: string, content?: string) => void;
  /** Adds an app that was there before */
  addContainer: (name: string, port?: string, running?: boolean) => void;
  containers: () => string[];
  read: (file: string) => string;
  exists: (file: string) => boolean;
  /** Every file and folder with what is in it, to compare before and after */
  snapshot: () => Record<string, string>;
  remove: () => void;
}

const findTool = (tool: string): string => {
  const found = ['/usr/bin', '/bin', '/usr/local/bin']
    .map((folder) => path.join(folder, tool))
    .find((file) => existsSync(file));
  if (!found) {
    throw new Error(`${tool} is not on this machine`);
  }
  return found;
};

/** Everything in a folder. Links are named and never followed. */
const walk = (folder: string, root: string): [string, string][] =>
  readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry): [string, string][] => {
      const file = path.join(folder, entry.name);
      const name = path.relative(root, file);
      if (entry.isDirectory()) {
        return [[name, 'folder'], ...walk(file, root)];
      }
      return [
        [
          name,
          entry.isFile()
            ? `${statSync(file).mode.toString(8)} ${readFileSync(file, 'utf8')}`
            : 'link',
        ],
      ];
    });

export const createFakeServer = (
  platform: 'unraid' | 'docker',
  options: { container?: string; folder?: string } = {}
): FakeServer => {
  const base = realpathSync(
    options.folder ?? mkdtempSync(path.join(tmpdir(), 'allseerr-server-'))
  );
  const root = path.join(base, 'disk');
  const bin = path.join(base, 'bin');
  const state = path.join(base, 'state');
  const config = path.join(base, 'config');
  const home = path.join(root, 'home', 'owner');
  const templates = path.join(
    root,
    'boot/config/plugins/dockerMan/templates-user'
  );
  for (const folder of [
    root,
    bin,
    config,
    home,
    path.join(state, 'containers'),
    path.join(state, 'running'),
  ]) {
    mkdirSync(folder, { recursive: true });
  }

  const quoted = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const command = (file: string, content: string) => {
    writeFileSync(
      file,
      `#!/bin/bash\nPATH=${quoted(bin)}\nstate=${quoted(state)}\ntemplates=${quoted(templates)}\n${content}`
    );
    chmodSync(file, 0o755);
  };
  for (const tool of REAL_TOOLS) {
    symlinkSync(findTool(tool), path.join(bin, tool));
  }
  command(path.join(bin, 'docker'), DOCKER);
  command(
    path.join(bin, 'id'),
    platform === 'unraid'
      ? 'cat "$state/uid" 2>/dev/null || echo 0'
      : 'cat "$state/uid" 2>/dev/null || echo 1000'
  );
  command(
    path.join(bin, 'uname'),
    'cat "$state/uname" 2>/dev/null || echo Linux'
  );
  command(
    path.join(bin, 'ss'),
    `echo 'State Recv-Q Send-Q Local Address:Port Peer Address:Port'
for port in $(cat "$state/listening" 2>/dev/null); do
  echo "LISTEN 0 4096 0.0.0.0:$port 0.0.0.0:*"
  echo "LISTEN 0 4096 [::]:$port [::]:*"
done`
  );
  command(
    path.join(bin, 'ip'),
    'echo "1.1.1.1 via 10.20.0.1 dev eth0 src $(cat "$state/address") uid 0"'
  );
  command(
    path.join(bin, 'df'),
    `echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'
echo "/dev/loop2 41943040 1000 $(cat "$state/free" 2>/dev/null || echo 31457280) 3% /var/lib/docker"`
  );
  command(path.join(bin, 'getent'), `echo "owner:x:$2:$2::${home}:/bin/bash"`);
  // The tests are not root: who a file would go to is only written down
  command(path.join(bin, 'chown'), 'echo "chown $*" >> "$state/log"');

  writeFileSync(path.join(state, 'allseerr'), options.container ?? 'Allseerr');
  writeFileSync(path.join(state, 'docker-root'), '/var/lib/docker');
  writeFileSync(path.join(state, 'address'), '10.20.0.5');
  writeFileSync(path.join(state, 'networks'), 'bridge ');

  if (platform === 'unraid') {
    const scripts = path.join(
      root,
      'usr/local/emhttp/plugins/dynamix.docker.manager/scripts'
    );
    for (const folder of [
      templates,
      scripts,
      path.join(root, 'var/lib/docker'),
      path.join(root, 'var/local/emhttp'),
      path.join(root, 'mnt/user/appdata'),
    ]) {
      mkdirSync(folder, { recursive: true });
    }
    writeFileSync(
      path.join(root, 'var/local/emhttp/var.ini'),
      'version="7.2.0"\nfsState="Started"\n'
    );
    // Without a line end, the way a hand-edited one may be
    writeFileSync(path.join(root, 'var/lib/docker/unraid-autostart'), 'plex 5');
    command(path.join(scripts, 'update_container'), UPDATE_CONTAINER);
  }

  const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
  const server: FakeServer = {
    root,
    bin,
    home,
    config,
    environment: { PATH: bin, HOME: home },
    log: () =>
      existsSync(path.join(state, 'log'))
        ? readFileSync(path.join(state, 'log'), 'utf8')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        : [],
    set: (name, content = '') => {
      writeFileSync(path.join(state, name), content);
      if (name.startsWith('on-')) {
        chmodSync(path.join(state, name), 0o755);
      }
    },
    addContainer: (name, port, running = true) => {
      writeFileSync(path.join(state, 'containers', name), 'some/image');
      writeFileSync(path.join(state, 'running', name), String(running));
      if (port) {
        writeFileSync(
          path.join(state, 'ports'),
          `${port.split(':')[1]}/tcp ${port.split(':')[0]} /${name}\n`,
          { flag: 'a' }
        );
      }
    },
    containers: () => readdirSync(path.join(state, 'containers')).sort(),
    read,
    exists: (file) => existsSync(path.join(root, file)),
    snapshot: () => Object.fromEntries(walk(root, root)),
    remove: () => rmSync(base, { recursive: true, force: true }),
  };
  return server;
};
