import type { InstallKind } from '@server/lib/stack/catalog';
import { foldersFor, installableApp } from '@server/lib/stack/catalog';
import type { InstallPlan, PlannedApp } from '@server/lib/stack/installPlan';
import { isTimezone, planProblems } from '@server/lib/stack/installPlan';

/**
 * Writes the installer: one bash script that the admin starts once, as root,
 * in the server's own terminal.
 *
 * - It is written from the plan and the fixed list of apps. Every value is
 *   checked again here and quoted, and every file it creates is in it word
 *   for word, in a heredoc the shell does not look into.
 * - It looks at everything first and stops, with nothing changed, when a
 *   name, port, folder or template is taken. It never overwrites, deletes,
 *   stops or restarts anything that was there.
 * - No password is in it. The API keys of the new apps are, since the apps
 *   need them in their first settings file.
 * - All of it is one function that is called on the last line, so a copy
 *   that was cut off does nothing.
 *
 * No side effects: the same input always gives the same text.
 */

export interface InstallScriptInput {
  plan: InstallPlan;
  /** The API key for each app that starts from a settings file */
  keys: Partial<Record<InstallKind, string>>;
  /** Allseerr's own container, by name or id */
  container: string;
  /** The script and the report, inside that container */
  scriptPath: string;
  reportPath: string;
  /** Not to be used after this moment, in seconds since 1970 */
  expiresAt: number;
  /** Tests only: a folder that stands in for the whole server */
  root?: string;
}

/** What one app needs of room in Docker's storage, in MB, on the safe side */
const ROOM_PER_APP = 900;
const ROOM_TO_SPARE = 500;

const END = 'ALLSEERR_FILE';

/** One word for the shell, whatever is in it */
export const shellQuote = (value: string): string => {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('A value for the installer has control characters in it.');
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
};

const xmlEscape = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** A function that prints a file, which the shell does not interpret */
const fileFunction = (name: string, content: string): string => {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x09\x0b-\x1f\x7f]/.test(content) || content.includes(END)) {
    throw new Error('A file for the installer has something odd in it.');
  }
  return `  ${name}() {\n    cat <<'${END}'\n${content.replace(/\n*$/, '\n')}${END}\n  }`;
};

/** The settings file a Servarr app starts from. It fills in the rest itself. */
export const firstSettings = (key: string): string => `<Config>
  <ApiKey>${xmlEscape(key)}</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
`;

/** Prints the settings an app comes with, with some of them changed */
const changedSettings = (kind: InstallKind, image: string): string => {
  const change = installableApp(kind)?.unraid.changedSettings;
  if (!change) {
    return '';
  }
  const edits = Object.entries(change.values).map(
    ([name, value]) => ` -e ${shellQuote(`s~^${name}=.*~${name}=${value}~`)}`
  );
  return `  settings_${kind}() {
    docker run --rm --entrypoint cat ${shellQuote(image)} ${shellQuote(change.from)} 2>/dev/null |
      sed${edits.join('')}
  }`;
};

/** An Unraid template with everything filled in, for its Docker page */
export const unraidTemplate = (plan: InstallPlan, app: PlannedApp): string => {
  const about = installableApp(app.kind);
  if (!about) {
    throw new Error('That app is not one Allseerr installs.');
  }
  const { umask, category, project, templateUrl, icon, extraParams } =
    about.unraid;
  const tag = (name: string, value: string) =>
    `  <${name}>${xmlEscape(value)}</${name}>`;
  const config = (
    name: string,
    target: string,
    value: string,
    type: 'Port' | 'Path' | 'Variable',
    options: { mode?: string; initial?: string; display?: string } = {}
  ) =>
    `  <Config Name="${name}" Target="${target}" Default="${xmlEscape(
      options.initial ?? value
    )}" Mode="${options.mode ?? ''}" Description="" Type="${type}" Display="${
      options.display ?? 'always'
    }" Required="true" Mask="false">${xmlEscape(value)}</Config>`;

  return [
    '<?xml version="1.0"?>',
    '<Container version="2">',
    tag('Name', app.name),
    tag('Repository', app.image),
    '  <Network>bridge</Network>',
    '  <Shell>bash</Shell>',
    '  <Privileged>false</Privileged>',
    tag('Project', project),
    tag('Overview', about.overview),
    tag('Category', category),
    `  <WebUI>http://[IP]:[PORT:${app.appPort}]</WebUI>`,
    tag('TemplateURL', templateUrl),
    tag('Icon', icon),
    tag('ExtraParams', extraParams),
    config(
      'Port: Web Interface',
      String(app.appPort),
      String(app.port),
      'Port',
      {
        mode: 'tcp',
        initial: String(app.appPort),
      }
    ),
    config('Path: /config', '/config', app.folder, 'Path', { mode: 'rw' }),
    config('Path: /data', '/data', plan.mediaFolder, 'Path', { mode: 'rw' }),
    ...(
      [
        ['PUID', '99'],
        ['PGID', '100'],
        ['UMASK', umask],
      ] as const
    ).map(([name, value]) =>
      config(`Variable: ${name}`, name, value, 'Variable', {
        display: 'advanced',
      })
    ),
    '</Container>',
    '',
  ].join('\n');
};

// Every JSON string is a YAML string too
const yaml = (value: string): string => JSON.stringify(value);

const composeName = (plan: InstallPlan): string =>
  (plan.stackFolder ?? '')
    .split('/')
    .slice(-1)[0]
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '') || 'allseerr-stack';

/**
 * The compose file up to its first app. What only the server knows (the user
 * ids, the home folder, Allseerr's network) is in the `.env` file beside it.
 */
export const composeHead = (plan: InstallPlan, onNetwork: boolean): string =>
  [
    '# Made by Allseerr. To update the apps, in this folder:',
    '#   docker compose pull',
    '#   docker compose up -d',
    `name: ${yaml(composeName(plan))}`,
    ...(onNetwork
      ? [
          'networks:',
          '  default:',
          '    external: true',
          '    name: "${STACK_NETWORK}"',
        ]
      : []),
    'services:',
    '',
  ].join('\n');

/** One app of the compose file */
export const composeService = (plan: InstallPlan, app: PlannedApp): string =>
  [
    `  ${app.kind}:`,
    `    image: ${yaml(app.image)}`,
    `    container_name: ${yaml(app.name)}`,
    '    restart: unless-stopped',
    '    environment:',
    '      PUID: "${STACK_UID}"',
    '      PGID: "${STACK_GID}"',
    '      UMASK: "002"',
    `      TZ: ${yaml(plan.timezone)}`,
    '    volumes:',
    `      - ${yaml(`./settings/${app.kind}:/config`)}`,
    '      - "${STACK_DATA}:/data"',
    '    ports:',
    `      - "${app.port}:${app.appPort}"`,
    '',
  ].join('\n');

/** The whole compose file, as it is once every app of the plan is in it */
export const composeFile = (plan: InstallPlan, onNetwork = false): string =>
  composeHead(plan, onNetwork) +
  plan.apps.map((app) => composeService(plan, app)).join('');

/** A folder of the plan for the shell: `~/x` is in the owner's own folder */
const place = (folder: string, root: string): string =>
  folder.startsWith('~/')
    ? `"$home"${shellQuote(folder.slice(1))}`
    : shellQuote(`${root}${folder}`);

/** The parts of the script that are the same on every server */
const TOOLS = `  # A line for the person in the terminal, and one for Allseerr's page
  say() { printf '%s\\n' "$1" 2>/dev/null; }
  tell() {
    printf '%s\\n' "$*" |
      docker exec -i "$allseerr" sh -c '[ -f "$1" ] && cat >> "$1"' sh "$report" >/dev/null 2>&1
  }
  # What an earlier run of this same line has done already
  told() { printf '%s\\n' "$said" | grep -qxF -- "$1"; }
  stop() { # word sentence
    say "$2"
    say "$unchanged"
    tell "stopped $1"
    exit 1
  }
  lost() {
    say 'Allseerr does not answer any more, so the installer stopped.'
    say 'Start Allseerr and paste the line again. It carries on where it was.'
    exit 1
  }
  taken() { # app what value sentence
    in_the_way=1
    say "$4"
    tell "taken $1 $2 $3"
  }
  # Whether what there is of a path is a plain folder and not a link to
  # another place
  real() {
    local path="$1"
    while [ ! -e "$path" ] && [ ! -L "$path" ]; do
      path="\${path%/*}"
      [ -n "$path" ] || return 1
    done
    [ -d "$path" ] && [ "$(cd -P -- "$path" 2>/dev/null && pwd -P)" = "$path" ]
  }
  # Who publishes a port, running or not; "-" when it is not an app of Docker
  port_owner() {
    local name
    name="$(printf '%s\\n' "$published" | awk -v port="$1" '$1 ~ /tcp$/ && $2 == port { sub("^/", "", $3); print $3; exit }')"
    if [ -n "$name" ]; then
      printf '%s\\n' "$name"
    elif printf '%s\\n' "$listening" | grep -qx "$1"; then
      echo '-'
    fi
  }
  look() { # app label name folder port
    local owner_of_port
    # Its own work from a run that was cut off is not in the way
    if told "installing $1" || told "started $1"; then return; fi
    if docker container inspect "$3" >/dev/null 2>&1; then
      taken "$1" name "$3" "There is an app called $3 already."
    fi
    look_here "$1" "$3"
    if ! real "$4"; then
      taken "$1" place "$4" "$4 is not a plain folder, or in a place that is not there."
    elif [ -d "$4" ] && [ -n "$(ls -A "$4" 2>&1)" ]; then
      taken "$1" folder "$4" "There are files in $4 already."
    fi
    owner_of_port="$(port_owner "$5")"
    if [ -n "$owner_of_port" ]; then
      taken "$1" port "$5 $owner_of_port" "Port $5 for $2 is in use already."
    fi
  }
  # New things only: what is there keeps its owner and its rights
  own() { [ "$(id -u)" != 0 ] || chown -h "$owner:$group" "$1"; }
  folder() {
    [ -d "$1" ] && return 0
    mkdir -m 775 "$1" 2>/dev/null && own "$1"
  }
  folders_to() {
    local rest="\${1#/}" path='' part
    while [ -n "$rest" ]; do
      part="\${rest%%/*}"
      path="$path/$part"
      folder "$path" || return 1
      [ "$rest" != "$part" ] || break
      rest="\${rest#*/}"
    done
  }
  # Into a new file that only its owner can read. Never over one that is
  # there, and never through a link.
  put() { (
    umask 077
    set -C
    cat > "$1"
  ) 2>/dev/null; }
  # The file is there completely or not at all, also after a cut
  first_settings() { # app file
    local text
    if [ -e "$2" ]; then
      told "installing $1"
      return
    fi
    text="$("settings_$1")"
    # The app then makes its own, and Allseerr changes that afterwards
    [ -n "$text" ] || return 0
    folders_to "\${2%/*}" || return 1
    rm -f "$2.new"
    printf '%s\\n' "$text" | put "$2.new" && own "$2.new" && mv -f "$2.new" "$2" || return 1
    made_settings=1
  }
  install() { # app label name image folder settings-file
    local new_folder=0 made_settings=0 made_definition=0
    if told "started $1"; then return; fi
    say "Downloading $2"
    tell "downloading $1" || lost
    if ! docker pull "$4" >/dev/null 2>&1; then
      say "$2 could not be downloaded. It is left out."
      tell "failed $1 download"
      return
    fi
    say "Starting $2"
    tell "installing $1" || lost
    [ -d "$5" ] || new_folder=1
    if folders_to "$5" &&
      { [ -z "$6" ] || first_settings "$1" "$6"; } &&
      create "$1" "$3"; then
      if [ "$(docker container inspect -f '{{.State.Running}}' "$3" 2>/dev/null)" = true ]; then
        remember "$3"
        tell "started $1"
      else
        say "$2 was made, but it does not start. Its log says why."
        tell "failed $1 start"
      fi
      return
    fi
    # Leave no half-made app behind, so that a new try finds the way free
    if [ "$made_definition" = 1 ]; then forget "$3"; fi
    if [ -n "$6" ]; then
      rm -f "$6.new"
      if [ "$made_settings" = 1 ]; then rm -f "$6"; fi
      if [ "$new_folder" = 1 ] && [ "\${6%/*}" != "$5" ]; then rmdir "\${6%/*}" 2>/dev/null; fi
    fi
    if [ "$new_folder" = 1 ]; then rmdir "$5" 2>/dev/null; fi
    say "$2 could not be made. It is left out."
    tell "failed $1 create"
  }`;

/** How an app is made on Unraid */
const UNRAID_TOOLS = `  look_here() { # app name
    if [ -e "$templates/my-$2.xml" ]; then
      taken "$1" template "$2" "There is a template called my-$2.xml already."
    fi
  }
  # Unraid's own installer, the way Community Apps calls it: makes the app
  # from its template and starts it
  create() { # app name
    if ! docker container inspect "$2" >/dev/null 2>&1; then
      if told "installing $1"; then rm -f "$templates/my-$2.xml"; fi
      "definition_$1" | put "$templates/my-$2.xml" || return 1
      made_definition=1
      "$update" "$2" ca_docker_run_override >/dev/null 2>&1
    fi
    docker container inspect "$2" >/dev/null 2>&1
  }
  forget() { rm -f "$templates/my-$1.xml"; }
  # Unraid only starts what is on this list along with the array
  remember() {
    if awk -v name="$1" '$1 == name { found = 1 } END { exit !found }' "$autostart" 2>/dev/null; then
      return
    fi
    if [ -s "$autostart" ] && [ -n "$(tail -c 1 "$autostart")" ]; then
      printf '\\n' >> "$autostart"
    fi
    printf '%s\\n' "$1" >> "$autostart"
  }`;

/** How an app is made anywhere else */
const COMPOSE_TOOLS = `  look_here() { :; }
  # The compose file is only ever swapped for a complete new one
  swap() {
    rm -f "$stack/compose.yaml.new"
    put "$stack/compose.yaml.new" && own "$stack/compose.yaml.new" &&
      mv -f "$stack/compose.yaml.new" "$stack/compose.yaml"
  }
  create() { # app name
    if ! grep -qx "  $1:" "$stack/compose.yaml"; then
      before="$(cat "$stack/compose.yaml")"
      { printf '%s\\n' "$before"; "definition_$1"; } | swap || return 1
      made_definition=1
    fi
    docker compose -f "$stack/compose.yaml" up -d "$1" >/dev/null 2>&1
    docker container inspect "$2" >/dev/null 2>&1
  }
  forget() { printf '%s\\n' "$before" | swap; }
  remember() { :; }`;

const unraidLook = (needed: string): string => `  if [ "$(id -u)" != 0 ]; then
    stop root 'This has to be pasted by root, in the terminal of the Unraid page.'
  fi
  if [ ! -x "$update" ] || [ ! -d "$templates" ] || [ ! -d "$mounts/user" ] ||
    ! grep -q '^fsState="\\{0,1\\}Started' "$state" 2>/dev/null; then
    stop server 'This does not look like an Unraid server with its array started.'
  fi
${needed}`;

const composeLook = (
  home: boolean
): string => `  if [ "$(uname -s)" != Linux ]; then
    stop server 'This only works on a Linux server.'
  fi
  if [ -e "$unraid" ]; then
    stop unraid 'This is an Unraid server. Get the line for Unraid in Allseerr.'
  fi
  if ! docker compose version >/dev/null 2>&1; then
    stop compose 'Docker Compose is missing here. Install it first.'
  fi
  owner="$(id -u)"
  group="$(id -g)"
  home="\${HOME:-}"
  if [ "$owner" = 0 ]; then
    # Started with sudo: the files belong to who did that
    owner="\${SUDO_UID:-1000}"
    group="\${SUDO_GID:-1000}"
    if [ -n "\${SUDO_UID:-}" ]; then
      home="$(getent passwd "$SUDO_UID" | cut -d: -f6)"
    fi
  fi
  case "$owner$group" in '' | *[!0-9]*) stop server 'This server does not say who you are.' ;; esac
  home="$(cd -P -- "\${home:-/}" 2>/dev/null && pwd -P)"
  case "$home" in
    '' | / | *[!A-Za-z0-9/._\\ -]*)
      ${
        home
          ? `stop home 'Your own folder has a name Allseerr cannot use. Pick another folder there.'`
          : ':'
      }
      ;;
  esac`;

export const installScript = (input: InstallScriptInput): string => {
  const { plan, keys, container, root = '' } = input;
  const { platform, apps } = plan;
  const unraid = platform === 'unraid';

  // The page and the route have checked all of this. It is checked again
  // here, because this is the text that runs as root.
  if (planProblems(plan).length > 0 || !isTimezone(plan.timezone)) {
    throw new Error('This plan cannot be installed.');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(container)) {
    throw new Error('That is not the name of a container.');
  }
  if (!Number.isSafeInteger(input.expiresAt)) {
    throw new Error('The installer needs a moment to expire at.');
  }
  for (const app of apps) {
    const about = installableApp(app.kind);
    if (
      !about ||
      about[platform].image !== app.image ||
      about.port !== app.appPort ||
      about.label !== app.label ||
      (about.hasFirstSettings && !/^[0-9a-f]{32}$/.test(keys[app.kind] ?? ''))
    ) {
      throw new Error('The list of apps to install is not right.');
    }
  }
  const known = foldersFor(
    apps.flatMap((app) => installableApp(app.kind) ?? [])
  );
  if (plan.folders.some((folder) => !known.includes(folder))) {
    throw new Error('The list of folders is not right.');
  }

  const folderOf = (app: PlannedApp) =>
    unraid
      ? shellQuote(`${root}${app.folder}`)
      : `"$stack"${shellQuote(`/settings/${app.kind}`)}`;
  // The settings file it is given before its first start, or no word at all
  const settingsOf = (app: PlannedApp) => {
    const about = installableApp(app.kind);
    const file = about?.hasFirstSettings
      ? (unraid && about.unraid.settingsFile) || 'config.xml'
      : unraid && about?.unraid.changedSettings?.file;
    return file ? `${folderOf(app)}${shellQuote(`/${file}`)}` : "''";
  };
  const words = (values: string[]) => values.join(' ');
  const folders = [
    ...new Set(
      plan.folders.flatMap((folder) =>
        folder
          .split('/')
          .map((_, index, parts) => `/${parts.slice(0, index + 1).join('/')}`)
      )
    ),
  ];
  // On Unraid the disk, pool or share folder has to be there: what is made
  // straight in /mnt is in memory only
  const mounts = [
    ...new Set(
      [plan.mediaFolder, ...apps.map((app) => app.folder)].map((folder) =>
        folder.split('/').slice(0, 3).join('/')
      )
    ),
  ];

  const files = apps.flatMap((app) => {
    const key = keys[app.kind];
    return [
      ...(key && installableApp(app.kind)?.hasFirstSettings
        ? [fileFunction(`settings_${app.kind}`, firstSettings(key))]
        : []),
      ...(unraid && installableApp(app.kind)?.unraid.changedSettings
        ? [changedSettings(app.kind, app.image)]
        : []),
      fileFunction(
        `definition_${app.kind}`,
        unraid ? unraidTemplate(plan, app) : composeService(plan, app)
      ),
    ];
  });

  const names = apps.map((app) => app.label).join(', ');
  const usesHome = [plan.mediaFolder, plan.stackFolder].some((folder) =>
    folder?.startsWith('~/')
  );

  return `#!/bin/bash
# Written by Allseerr. Installs: ${names}.
#
# It looks at everything first and stops, with nothing changed, when something
# is in the way. It never overwrites, deletes, stops or restarts what is there.
# All of it is one function that is called on the last line, so a copy that was
# cut off does nothing.
main() {
  set -u
  trap '' HUP # closing the terminal does not stop it
  umask 022

  local allseerr=${shellQuote(container)}
  local script=${shellQuote(input.scriptPath)}
  local report=${shellQuote(input.reportPath)}
  local expires=${input.expiresAt}
  local room=${ROOM_TO_SPARE} # MB in Docker's storage
  local owner=99 group=100 home='' before='' said='' in_the_way=0
  local listening='' published='' address other ids free docker_root
  local unchanged='Nothing was changed. Go back to Allseerr.'
${
  unraid
    ? `  local templates=${shellQuote(`${root}/boot/config/plugins/dockerMan/templates-user`)}
  local update=${shellQuote(`${root}/usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container`)}
  local autostart=${shellQuote(`${root}/var/lib/docker/unraid-autostart`)}
  local state=${shellQuote(`${root}/var/local/emhttp/var.ini`)}
  local mounts=${shellQuote(`${root}/mnt`)}`
    : `  local unraid=${shellQuote(`${root}/etc/unraid-version`)}
  local network='' name`
}
  local media ${unraid ? 'mount' : 'stack'} part

${TOOLS}
${unraid ? UNRAID_TOOLS : COMPOSE_TOOLS}

  # The files it creates, word for word
${unraid ? '' : `${fileFunction('compose_head', composeHead(plan, false))}\n${fileFunction('compose_head_network', composeHead(plan, true))}\n`}${files.join('\n')}

  # 1. Look. Nothing is changed in this part.
  if ! command -v docker >/dev/null 2>&1; then
    say 'Docker was not found here. Open the terminal of the server itself.'
    exit 1
  fi
  if ! docker_root="$(docker info -f '{{.DockerRootDir}}' 2>/dev/null)" || [ -z "$docker_root" ]; then
    say 'Docker does not answer here. Is it running, and may you use it?'
    exit 1
  fi
  if ! said="$(docker exec "$allseerr" cat "$report" 2>/dev/null)"; then
    say 'Allseerr does not know this line any more. Get a new one there.'
    exit 1
  fi
  if told 'done'; then
    say 'This is done already. Go back to Allseerr.'
    exit 0
  fi
  if [ "$(date +%s)" -gt "$expires" ]; then
    stop old 'This line is too old. Get a new one in Allseerr.'
  fi
  other="$(printf '%s\\n' "$said" | sed -n 's/^running \\([1-9][0-9]*\\)$/\\1/p' | tail -n 1)"
  if [ -n "$other" ] && [ "$other" != "$$" ] && kill -0 "$other" 2>/dev/null; then
    say 'The installer is running already, in another terminal.'
    exit 1
  fi
  tell "running $$" || lost
  if told folders; then
    unchanged='Nothing more was changed. Go back to Allseerr.'
  fi
${
  unraid
    ? unraidLook(`  for mount in ${words(mounts.map((mount) => shellQuote(`${root}${mount}`)))}; do
    if [ ! -d "$mount" ]; then
      taken - place "$mount" "$mount is not there."
    fi
  done`)
    : composeLook(usesHome)
}
  media=${place(plan.mediaFolder, root)}${
    unraid ? '' : `\n  stack=${place(plan.stackFolder ?? '', root)}`
  }
  address="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p' | head -n 1)"
  tell "looking \${address:--}"

  if command -v ss >/dev/null 2>&1; then
    listening="$(ss -ltn 2>/dev/null)"
  elif command -v netstat >/dev/null 2>&1; then
    listening="$(netstat -ltn 2>/dev/null)"
  else
    stop ports 'The ports in use cannot be read here: both ss and netstat are missing.'
  fi
  listening="$(printf '%s\\n' "$listening" | awk '{ print $4 }' | sed -n 's/.*[:.]\\([0-9][0-9]*\\)$/\\1/p' | sort -un)"
  ids="$(docker ps -aq 2>/dev/null)"
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    published="$(docker inspect -f '{{$name := .Name}}{{range $port, $on := .HostConfig.PortBindings}}{{range $on}}{{$port}} {{.HostPort}} {{$name}}{{"\\n"}}{{end}}{{end}}' $ids 2>/dev/null)"
  fi

  for part in '' ${words(folders.map(shellQuote))}; do
    if ! real "$media$part"; then
      taken - place "$media$part" "$media$part is not a plain folder, or in a place that is not there."
      break
    fi
  done
${
  unraid
    ? ''
    : `  if ! told folders; then
    if ! real "$stack"; then
      taken - place "$stack" "$stack is not a plain folder, or in a place that is not there."
    elif [ -e "$stack/compose.yaml" ] || [ -e "$stack/.env" ] || [ -n "$(ls -A "$stack/settings" 2>/dev/null)" ]; then
      taken - stack "$stack" "There are apps in $stack already."
    fi
  fi
`
}${apps
    .map(
      (app) =>
        `  look ${app.kind} ${shellQuote(app.label)} ${shellQuote(app.name)} ${folderOf(app)} ${app.port}\n` +
        `  told ${shellQuote(`started ${app.kind}`)} || room=$((room + ${ROOM_PER_APP}))`
    )
    .join('\n')}
  if [ "$in_the_way" = 1 ]; then
    tell "used $(printf '%s\\n' "$listening" "$(printf '%s\\n' "$published" | awk '{ print $2 }')" | sort -un | tr '\\n' ' ')"
    stop taken 'Something is in the way, so the installer stopped.'
  fi
  free="$(df -Pk "$docker_root" 2>/dev/null | awk 'NR == 2 { print int($(NF - 2) / 1024) }')"
  case "$free" in
    '' | *[!0-9]*) stop docker "Allseerr could not see how much room Docker has left." ;;
  esac
  if [ "$free" -lt "$room" ]; then
    tell "room $free $room"
    stop room "Docker has $free MB left, and the apps need about $room MB."
  fi
${
  unraid
    ? ''
    : `  # The network Allseerr is on, so that the apps can call each other by name
  for name in $(docker inspect -f '{{range $name, $on := .NetworkSettings.Networks}}{{$name}} {{end}}' "$allseerr" 2>/dev/null); do
    case "$name" in bridge | host | none | *[!A-Za-z0-9_.-]*) continue ;; esac
    if [ "$(docker network inspect -f '{{.Driver}}' "$name" 2>/dev/null)" = bridge ]; then
      network="$name"
      break
    fi
  done
`
}
  # 2. Create what was on the page, and nothing else.
  tell folders || lost
  say 'Creating the folders'
  for part in '' ${words(folders.map(shellQuote))}; do
    if ! folders_to "$media$part"; then
      unchanged='Go back to Allseerr.'
      stop folder "$media$part could not be created."
    fi
  done
${
  unraid
    ? ''
    : `  if ! folders_to "$stack/settings"; then
    unchanged='Go back to Allseerr.'
    stop folder "$stack/settings could not be created."
  fi
  if [ ! -e "$stack/.env" ]; then
    printf "STACK_UID=%s\\nSTACK_GID=%s\\nSTACK_DATA='%s'\\nSTACK_NETWORK=%s\\n" "$owner" "$group" "$media" "$network" | put "$stack/.env"
    own "$stack/.env"
  fi
  if [ ! -e "$stack/compose.yaml" ]; then
    if [ -n "$network" ]; then compose_head_network; else compose_head; fi | put "$stack/compose.yaml"
    own "$stack/compose.yaml"
  fi
  tell "network \${network:--}"
`
}${apps
    .map(
      (app) =>
        `  install ${app.kind} ${shellQuote(app.label)} ${shellQuote(app.name)} ${shellQuote(app.image)} ${folderOf(app)} ${settingsOf(app)}`
    )
    .join('\n')}

  # 3. Clean up.
${
  unraid
    ? ''
    : `  if ! grep -q '^    image:' "$stack/compose.yaml"; then
    # Not one app could be made
    rm -f "$stack/compose.yaml" "$stack/.env"
    rmdir "$stack/settings" "$stack" 2>/dev/null
  fi
`
}  tell 'done'
  docker exec "$allseerr" rm -f "$script" >/dev/null 2>&1
  say 'Done. Go back to Allseerr.'
}
main </dev/null
`;
};

/** The script for reading on the page: every key is only dots */
export const withoutKeys = (
  script: string,
  keys: Partial<Record<InstallKind, string>>
): string =>
  Object.values(keys).reduce(
    (text, key) => text.split(key).join('•'.repeat(12)),
    script
  );
