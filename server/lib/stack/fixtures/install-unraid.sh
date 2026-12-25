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
  local templates='/boot/config/plugins/dockerMan/templates-user'
  local update='/usr/local/emhttp/plugins/dynamix.docker.manager/scripts/update_container'
  local autostart='/var/lib/docker/unraid-autostart'
  local state='/var/local/emhttp/var.ini'
  local mounts='/mnt'
  local media mount part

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
  look_here() { # app name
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
      printf '\n' >> "$autostart"
    fi
    printf '%s\n' "$1" >> "$autostart"
  }

  # The files it creates, word for word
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
<?xml version="1.0"?>
<Container version="2">
  <Name>binhex-prowlarr</Name>
  <Repository>ghcr.io/binhex/arch-prowlarr</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/Prowlarr/Prowlarr</Project>
  <Overview>Keeps your indexers in one place and hands them to every app.</Overview>
  <Category>Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:9696]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/templates/prowlarr.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/images/prowlarr-icon.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="9696" Default="9696" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">9696</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/binhex-prowlarr" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/binhex-prowlarr</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="000" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">000</Config>
</Container>
ALLSEERR_FILE
  }
  settings_nzbget() {
    docker run --rm --entrypoint cat 'ghcr.io/binhex/arch-nzbget' '/usr/local/share/nzbget/nzbget.conf' 2>/dev/null |
      sed -e 's~^MainDir=.*~MainDir=/config~' -e 's~^DestDir=.*~DestDir=/data/usenet/complete~' -e 's~^InterDir=.*~InterDir=/data/usenet/incomplete~'
  }
  definition_nzbget() {
    cat <<'ALLSEERR_FILE'
<?xml version="1.0"?>
<Container version="2">
  <Name>binhex-nzbget</Name>
  <Repository>ghcr.io/binhex/arch-nzbget</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/nzbgetcom/nzbget</Project>
  <Overview>Does the downloading, from usenet.</Overview>
  <Category>Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:6789]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/templates/nzbget.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/images/nzbget-icon.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="6789" Default="6789" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">6789</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/binhex-nzbget" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/binhex-nzbget</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="000" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">000</Config>
</Container>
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
<?xml version="1.0"?>
<Container version="2">
  <Name>binhex-radarr</Name>
  <Repository>ghcr.io/binhex/arch-radarr</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/Radarr/Radarr</Project>
  <Overview>Finds and organizes movies.</Overview>
  <Category>MediaApp:Video Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:7878]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/templates/radarr.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/images/radarr-icon.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="7878" Default="7878" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">7878</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/binhex-radarr" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/binhex-radarr</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="000" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">000</Config>
</Container>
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
<?xml version="1.0"?>
<Container version="2">
  <Name>binhex-sonarr</Name>
  <Repository>ghcr.io/binhex/arch-sonarr</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/Sonarr/Sonarr</Project>
  <Overview>Finds and organizes series.</Overview>
  <Category>MediaApp:Video Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:8989]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/templates/sonarr.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/images/sonarr-icon.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="8989" Default="8989" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">8989</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/binhex-sonarr" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/binhex-sonarr</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="000" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">000</Config>
</Container>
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
<?xml version="1.0"?>
<Container version="2">
  <Name>binhex-lidarr</Name>
  <Repository>ghcr.io/binhex/arch-lidarr</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/Lidarr/Lidarr</Project>
  <Overview>Finds and organizes music.</Overview>
  <Category>MediaApp:Music Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:8686]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/templates/lidarr.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/binhex/templates/main/unraid/binhex/images/lidarr-icon.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="8686" Default="8686" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">8686</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/binhex-lidarr" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/binhex-lidarr</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="000" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">000</Config>
</Container>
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
<?xml version="1.0"?>
<Container version="2">
  <Name>Talearr</Name>
  <Repository>ghcr.io/dancue44/talearr:latest</Repository>
  <Network>bridge</Network>
  <Shell>bash</Shell>
  <Privileged>false</Privileged>
  <Project>https://github.com/DanCue44/Talearr</Project>
  <Overview>Finds and organizes books and audiobooks.</Overview>
  <Category>MediaApp:Books Downloaders:</Category>
  <WebUI>http://[IP]:[PORT:8789]</WebUI>
  <TemplateURL>https://raw.githubusercontent.com/DanCue44/Talearr/main/unraid/talearr.xml</TemplateURL>
  <Icon>https://raw.githubusercontent.com/DanCue44/Talearr/main/Logo/talearr.png</Icon>
  <ExtraParams>--restart=unless-stopped</ExtraParams>
  <Config Name="Port: Web Interface" Target="8789" Default="8789" Mode="tcp" Description="" Type="Port" Display="always" Required="true" Mask="false">8789</Config>
  <Config Name="Path: /config" Target="/config" Default="/mnt/user/appdata/talearr" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/appdata/talearr</Config>
  <Config Name="Path: /data" Target="/data" Default="/mnt/user/data" Mode="rw" Description="" Type="Path" Display="always" Required="true" Mask="false">/mnt/user/data</Config>
  <Config Name="Variable: PUID" Target="PUID" Default="99" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">99</Config>
  <Config Name="Variable: PGID" Target="PGID" Default="100" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">100</Config>
  <Config Name="Variable: UMASK" Target="UMASK" Default="002" Mode="" Description="" Type="Variable" Display="advanced" Required="true" Mask="false">002</Config>
</Container>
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
  if [ "$(id -u)" != 0 ]; then
    stop root 'This has to be pasted by root, in the terminal of the Unraid page.'
  fi
  if [ ! -x "$update" ] || [ ! -d "$templates" ] || [ ! -d "$mounts/user" ] ||
    ! grep -q '^fsState="\{0,1\}Started' "$state" 2>/dev/null; then
    stop server 'This does not look like an Unraid server with its array started.'
  fi
  for mount in '/mnt/user'; do
    if [ ! -d "$mount" ]; then
      taken - place "$mount" "$mount is not there."
    fi
  done
  media='/mnt/user/data'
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
  look prowlarr 'Prowlarr' 'binhex-prowlarr' '/mnt/user/appdata/binhex-prowlarr' 9696
  told 'started prowlarr' || room=$((room + 900))
  look nzbget 'NZBGet' 'binhex-nzbget' '/mnt/user/appdata/binhex-nzbget' 6789
  told 'started nzbget' || room=$((room + 900))
  look radarr 'Radarr' 'binhex-radarr' '/mnt/user/appdata/binhex-radarr' 7878
  told 'started radarr' || room=$((room + 900))
  look sonarr 'Sonarr' 'binhex-sonarr' '/mnt/user/appdata/binhex-sonarr' 8989
  told 'started sonarr' || room=$((room + 900))
  look lidarr 'Lidarr' 'binhex-lidarr' '/mnt/user/appdata/binhex-lidarr' 8686
  told 'started lidarr' || room=$((room + 900))
  look talearr 'Talearr' 'Talearr' '/mnt/user/appdata/talearr' 8789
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

  # 2. Create what was on the page, and nothing else.
  tell folders || lost
  say 'Creating the folders'
  for part in '' '/media' '/media/movies' '/media/tv' '/media/music' '/media/books' '/media/audiobooks' '/usenet' '/usenet/incomplete' '/usenet/complete' '/usenet/complete/movies' '/usenet/complete/tv' '/usenet/complete/music' '/usenet/complete/books'; do
    if ! folders_to "$media$part"; then
      unchanged='Go back to Allseerr.'
      stop folder "$media$part could not be created."
    fi
  done
  install prowlarr 'Prowlarr' 'binhex-prowlarr' 'ghcr.io/binhex/arch-prowlarr' '/mnt/user/appdata/binhex-prowlarr' '/mnt/user/appdata/binhex-prowlarr''/prowlarr/config.xml'
  install nzbget 'NZBGet' 'binhex-nzbget' 'ghcr.io/binhex/arch-nzbget' '/mnt/user/appdata/binhex-nzbget' '/mnt/user/appdata/binhex-nzbget''/nzbget.conf'
  install radarr 'Radarr' 'binhex-radarr' 'ghcr.io/binhex/arch-radarr' '/mnt/user/appdata/binhex-radarr' '/mnt/user/appdata/binhex-radarr''/config.xml'
  install sonarr 'Sonarr' 'binhex-sonarr' 'ghcr.io/binhex/arch-sonarr' '/mnt/user/appdata/binhex-sonarr' '/mnt/user/appdata/binhex-sonarr''/config.xml'
  install lidarr 'Lidarr' 'binhex-lidarr' 'ghcr.io/binhex/arch-lidarr' '/mnt/user/appdata/binhex-lidarr' '/mnt/user/appdata/binhex-lidarr''/config.xml'
  install talearr 'Talearr' 'Talearr' 'ghcr.io/dancue44/talearr:latest' '/mnt/user/appdata/talearr' '/mnt/user/appdata/talearr''/config.xml'

  # 3. Clean up.
  tell 'done'
  docker exec "$allseerr" rm -f "$script" >/dev/null 2>&1
  say 'Done. Go back to Allseerr.'
}
main </dev/null
