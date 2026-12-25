#!/bin/bash
# Written by Allseerr. Installs: Prowlarr, NZBGet, Radarr, Sonarr, Lidarr, Talearr.
#
# It looks at everything first and stops, with nothing changed, when something
# is in the way. It never overwrites, deletes, stops or restarts what is there.
# All of it is one function that is called on the last line, so a copy that was
# cut off does nothing.
main() {
  set -u
  trap '' HUP # closing the terminal does not stop it
  umask 022

  local allseerr='Allseerr'
  local script='/app/config/stack/install.sh'
  local report='/app/config/stack/report-1'
  local expires=1800000000
  local room=500 # MB in Docker's storage
  local owner=99 group=100 home='' before='' said='' in_the_way=0
  local listening='' published='' address other ids free docker_root
  local unchanged='Nothing was changed. Go back to Allseerr.'
  local unraid='/etc/unraid-version'
  local network='' name
  local media stack part

  # A line for the person in the terminal, and one for Allseerr's page
  say() { printf '%s\n' "$1" 2>/dev/null; }
  tell() {
    printf '%s\n' "$*" |
      docker exec -i "$allseerr" sh -c '[ -f "$1" ] && cat >> "$1"' sh "$report" >/dev/null 2>&1
  }
  # What an earlier run of this same line has done already
  told() { printf '%s\n' "$said" | grep -qxF -- "$1"; }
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
      path="${path%/*}"
      [ -n "$path" ] || return 1
    done
    [ -d "$path" ] && [ "$(cd -P -- "$path" 2>/dev/null && pwd -P)" = "$path" ]
  }
  # Who publishes a port, running or not; "-" when it is not an app of Docker
  port_owner() {
    local name
    name="$(printf '%s\n' "$published" | awk -v port="$1" '$1 ~ /tcp$/ && $2 == port { sub("^/", "", $3); print $3; exit }')"
    if [ -n "$name" ]; then
      printf '%s\n' "$name"
    elif printf '%s\n' "$listening" | grep -qx "$1"; then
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
    local rest="${1#/}" path='' part
    while [ -n "$rest" ]; do
      part="${rest%%/*}"
      path="$path/$part"
      folder "$path" || return 1
      [ "$rest" != "$part" ] || break
      rest="${rest#*/}"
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
    folders_to "${2%/*}" || return 1
    rm -f "$2.new"
    printf '%s\n' "$text" | put "$2.new" && own "$2.new" && mv -f "$2.new" "$2" || return 1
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
      if [ "$new_folder" = 1 ] && [ "${6%/*}" != "$5" ]; then rmdir "${6%/*}" 2>/dev/null; fi
    fi
    if [ "$new_folder" = 1 ]; then rmdir "$5" 2>/dev/null; fi
    say "$2 could not be made. It is left out."
    tell "failed $1 create"
  }
  look_here() { :; }
  # The compose file is only ever swapped for a complete new one
  swap() {
    rm -f "$stack/compose.yaml.new"
    put "$stack/compose.yaml.new" && own "$stack/compose.yaml.new" &&
      mv -f "$stack/compose.yaml.new" "$stack/compose.yaml"
  }
  create() { # app name
    if ! grep -qx "  $1:" "$stack/compose.yaml"; then
      before="$(cat "$stack/compose.yaml")"
      { printf '%s\n' "$before"; "definition_$1"; } | swap || return 1
      made_definition=1
    fi
    docker compose -f "$stack/compose.yaml" up -d "$1" >/dev/null 2>&1
    docker container inspect "$2" >/dev/null 2>&1
  }
  forget() { printf '%s\n' "$before" | swap; }
  remember() { :; }

  # The files it creates, word for word
  compose_head() {
    cat <<'ALLSEERR_FILE'
# Made by Allseerr. To update the apps, in this folder:
#   docker compose pull
#   docker compose up -d
name: "allseerr-stack"
services:
ALLSEERR_FILE
  }
  compose_head_network() {
    cat <<'ALLSEERR_FILE'
# Made by Allseerr. To update the apps, in this folder:
#   docker compose pull
#   docker compose up -d
name: "allseerr-stack"
networks:
  default:
    external: true
    name: "${STACK_NETWORK}"
services:
ALLSEERR_FILE
  }
  settings_prowlarr() {
    cat <<'ALLSEERR_FILE'
<Config>
  <ApiKey>11111111111111111111111111111111</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
ALLSEERR_FILE
  }
  definition_prowlarr() {
    cat <<'ALLSEERR_FILE'
  prowlarr:
    image: "lscr.io/linuxserver/prowlarr:latest"
    container_name: "prowlarr"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/prowlarr:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "9696:9696"
ALLSEERR_FILE
  }
  definition_nzbget() {
    cat <<'ALLSEERR_FILE'
  nzbget:
    image: "lscr.io/linuxserver/nzbget:latest"
    container_name: "nzbget"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/nzbget:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "6789:6789"
ALLSEERR_FILE
  }
  settings_radarr() {
    cat <<'ALLSEERR_FILE'
<Config>
  <ApiKey>22222222222222222222222222222222</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
ALLSEERR_FILE
  }
  definition_radarr() {
    cat <<'ALLSEERR_FILE'
  radarr:
    image: "lscr.io/linuxserver/radarr:latest"
    container_name: "radarr"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/radarr:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "7878:7878"
ALLSEERR_FILE
  }
  settings_sonarr() {
    cat <<'ALLSEERR_FILE'
<Config>
  <ApiKey>33333333333333333333333333333333</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
ALLSEERR_FILE
  }
  definition_sonarr() {
    cat <<'ALLSEERR_FILE'
  sonarr:
    image: "lscr.io/linuxserver/sonarr:latest"
    container_name: "sonarr"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/sonarr:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "8989:8989"
ALLSEERR_FILE
  }
  settings_lidarr() {
    cat <<'ALLSEERR_FILE'
<Config>
  <ApiKey>44444444444444444444444444444444</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
ALLSEERR_FILE
  }
  definition_lidarr() {
    cat <<'ALLSEERR_FILE'
  lidarr:
    image: "lscr.io/linuxserver/lidarr:latest"
    container_name: "lidarr"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/lidarr:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "8686:8686"
ALLSEERR_FILE
  }
  settings_talearr() {
    cat <<'ALLSEERR_FILE'
<Config>
  <ApiKey>55555555555555555555555555555555</ApiKey>
  <AuthenticationMethod>Forms</AuthenticationMethod>
  <AuthenticationRequired>Enabled</AuthenticationRequired>
</Config>
ALLSEERR_FILE
  }
  definition_talearr() {
    cat <<'ALLSEERR_FILE'
  talearr:
    image: "ghcr.io/dancue44/talearr:latest"
    container_name: "talearr"
    restart: unless-stopped
    environment:
      PUID: "${STACK_UID}"
      PGID: "${STACK_GID}"
      UMASK: "002"
      TZ: "America/New_York"
    volumes:
      - "./settings/talearr:/config"
      - "${STACK_DATA}:/data"
    ports:
      - "8789:8789"
ALLSEERR_FILE
  }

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
  other="$(printf '%s\n' "$said" | sed -n 's/^running \([1-9][0-9]*\)$/\1/p' | tail -n 1)"
  if [ -n "$other" ] && [ "$other" != "$$" ] && kill -0 "$other" 2>/dev/null; then
    say 'The installer is running already, in another terminal.'
    exit 1
  fi
  tell "running $$" || lost
  if told folders; then
    unchanged='Nothing more was changed. Go back to Allseerr.'
  fi
  if [ "$(uname -s)" != Linux ]; then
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
  home="${HOME:-}"
  if [ "$owner" = 0 ]; then
    # Started with sudo: the files belong to who did that
    owner="${SUDO_UID:-1000}"
    group="${SUDO_GID:-1000}"
    if [ -n "${SUDO_UID:-}" ]; then
      home="$(getent passwd "$SUDO_UID" | cut -d: -f6)"
    fi
  fi
  case "$owner$group" in '' | *[!0-9]*) stop server 'This server does not say who you are.' ;; esac
  home="$(cd -P -- "${home:-/}" 2>/dev/null && pwd -P)"
  case "$home" in
    '' | / | *[!A-Za-z0-9/._\ -]*)
      stop home 'Your own folder has a name Allseerr cannot use. Pick another folder there.'
      ;;
  esac
  media="$home"'/allseerr-stack/data'
  stack="$home"'/allseerr-stack'
  address="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)"
  tell "looking ${address:--}"

  if command -v ss >/dev/null 2>&1; then
    listening="$(ss -ltn 2>/dev/null)"
  elif command -v netstat >/dev/null 2>&1; then
    listening="$(netstat -ltn 2>/dev/null)"
  else
    stop ports 'The ports in use cannot be read here: both ss and netstat are missing.'
  fi
  listening="$(printf '%s\n' "$listening" | awk '{ print $4 }' | sed -n 's/.*[:.]\([0-9][0-9]*\)$/\1/p' | sort -un)"
  ids="$(docker ps -aq 2>/dev/null)"
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    published="$(docker inspect -f '{{$name := .Name}}{{range $port, $on := .HostConfig.PortBindings}}{{range $on}}{{$port}} {{.HostPort}} {{$name}}{{"\n"}}{{end}}{{end}}' $ids 2>/dev/null)"
  fi

  for part in '' '/media' '/media/movies' '/media/tv' '/media/music' '/media/books' '/media/audiobooks' '/usenet' '/usenet/incomplete' '/usenet/complete' '/usenet/complete/movies' '/usenet/complete/tv' '/usenet/complete/music' '/usenet/complete/books'; do
    if ! real "$media$part"; then
      taken - place "$media$part" "$media$part is not a plain folder, or in a place that is not there."
      break
    fi
  done
  if ! told folders; then
    if ! real "$stack"; then
      taken - place "$stack" "$stack is not a plain folder, or in a place that is not there."
    elif [ -e "$stack/compose.yaml" ] || [ -e "$stack/.env" ] || [ -n "$(ls -A "$stack/settings" 2>/dev/null)" ]; then
      taken - stack "$stack" "There are apps in $stack already."
    fi
  fi
  look prowlarr 'Prowlarr' 'prowlarr' "$stack"'/settings/prowlarr' 9696
  told 'started prowlarr' || room=$((room + 900))
  look nzbget 'NZBGet' 'nzbget' "$stack"'/settings/nzbget' 6789
  told 'started nzbget' || room=$((room + 900))
  look radarr 'Radarr' 'radarr' "$stack"'/settings/radarr' 7878
  told 'started radarr' || room=$((room + 900))
  look sonarr 'Sonarr' 'sonarr' "$stack"'/settings/sonarr' 8989
  told 'started sonarr' || room=$((room + 900))
  look lidarr 'Lidarr' 'lidarr' "$stack"'/settings/lidarr' 8686
  told 'started lidarr' || room=$((room + 900))
  look talearr 'Talearr' 'talearr' "$stack"'/settings/talearr' 8789
  told 'started talearr' || room=$((room + 900))
  if [ "$in_the_way" = 1 ]; then
    tell "used $(printf '%s\n' "$listening" "$(printf '%s\n' "$published" | awk '{ print $2 }')" | sort -un | tr '\n' ' ')"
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
  # The network Allseerr is on, so that the apps can call each other by name
  for name in $(docker inspect -f '{{range $name, $on := .NetworkSettings.Networks}}{{$name}} {{end}}' "$allseerr" 2>/dev/null); do
    case "$name" in bridge | host | none | *[!A-Za-z0-9_.-]*) continue ;; esac
    if [ "$(docker network inspect -f '{{.Driver}}' "$name" 2>/dev/null)" = bridge ]; then
      network="$name"
      break
    fi
  done

  # 2. Create what was on the page, and nothing else.
  tell folders || lost
  say 'Creating the folders'
  for part in '' '/media' '/media/movies' '/media/tv' '/media/music' '/media/books' '/media/audiobooks' '/usenet' '/usenet/incomplete' '/usenet/complete' '/usenet/complete/movies' '/usenet/complete/tv' '/usenet/complete/music' '/usenet/complete/books'; do
    if ! folders_to "$media$part"; then
      unchanged='Go back to Allseerr.'
      stop folder "$media$part could not be created."
    fi
  done
  if ! folders_to "$stack/settings"; then
    unchanged='Go back to Allseerr.'
    stop folder "$stack/settings could not be created."
  fi
  if [ ! -e "$stack/.env" ]; then
    printf "STACK_UID=%s\nSTACK_GID=%s\nSTACK_DATA='%s'\nSTACK_NETWORK=%s\n" "$owner" "$group" "$media" "$network" | put "$stack/.env"
    own "$stack/.env"
  fi
  if [ ! -e "$stack/compose.yaml" ]; then
    if [ -n "$network" ]; then compose_head_network; else compose_head; fi | put "$stack/compose.yaml"
    own "$stack/compose.yaml"
  fi
  tell "network ${network:--}"
  install prowlarr 'Prowlarr' 'prowlarr' 'lscr.io/linuxserver/prowlarr:latest' "$stack"'/settings/prowlarr' "$stack"'/settings/prowlarr''/config.xml'
  install nzbget 'NZBGet' 'nzbget' 'lscr.io/linuxserver/nzbget:latest' "$stack"'/settings/nzbget' ''
  install radarr 'Radarr' 'radarr' 'lscr.io/linuxserver/radarr:latest' "$stack"'/settings/radarr' "$stack"'/settings/radarr''/config.xml'
  install sonarr 'Sonarr' 'sonarr' 'lscr.io/linuxserver/sonarr:latest' "$stack"'/settings/sonarr' "$stack"'/settings/sonarr''/config.xml'
  install lidarr 'Lidarr' 'lidarr' 'lscr.io/linuxserver/lidarr:latest' "$stack"'/settings/lidarr' "$stack"'/settings/lidarr''/config.xml'
  install talearr 'Talearr' 'talearr' 'ghcr.io/dancue44/talearr:latest' "$stack"'/settings/talearr' "$stack"'/settings/talearr''/config.xml'

  # 3. Clean up.
  if ! grep -q '^    image:' "$stack/compose.yaml"; then
    # Not one app could be made
    rm -f "$stack/compose.yaml" "$stack/.env"
    rmdir "$stack/settings" "$stack" 2>/dev/null
  fi
  tell 'done'
  docker exec "$allseerr" rm -f "$script" >/dev/null 2>&1
  say 'Done. Go back to Allseerr.'
}
main </dev/null
