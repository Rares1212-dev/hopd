#!/usr/bin/env bash
# Server half of hopd. It arrives on stdin: ssh host bash -s -- <command> [args...]
set -euo pipefail
cd "$HOME"
# Prefix of hopd's services and tmux sessions; tests set their own so they never touch a real one.
prefix=${HOPD_NAME:-hopd}

if command -v sha256sum >/dev/null; then hasher=(sha256sum); else hasher=(shasum -a 256); fi
# GNU tar reads option-looking lines and escapes in -T lists; file names must stay literal.
if tar --version 2>/dev/null | grep -q GNU; then verbatim=(--verbatim-files-from --no-unquote); else verbatim=(); fi

conv_dir() { printf '%s/.claude/projects/%s' "$HOME" "$1"; }

# "<sha256>  <path>" for every file under $1, node_modules left out.
manifest() {
  [ -d "$1" ] || return 0
  (cd "$1" && find . -name node_modules -prune -o \( -type f -o -type l \) -print0 \
    | xargs -0 -r "${hasher[@]}" 2>/dev/null | sed 's|  \./|  |') || true
}

# home: where server paths that aren't absolute start.
home() { printf '%s\n' "$HOME"; }

# survey <slug> <id> <dir>...: home, the conversation's step ids, then a manifest per dir.
survey() {
  local conv
  conv="$(conv_dir "$1")/$2.jsonl"
  shift 2
  # leftovers of transfers that were cut off
  find /tmp -maxdepth 1 -name 'hopd-*-*-*-*-*' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
  printf '%s\n' "$HOME"
  if [ -f "$conv" ]; then grep -o '"uuid":"[^"]*"' "$conv" | tr '\n' ' ' || true; fi
  echo
  for dir in "$@"; do
    printf '@@ %s\n' "$dir"
    manifest "$dir"
  done
}

prune_backups() {
  find "$HOME/.hopd/backups" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -r | tail -n +6 | xargs -r rm -rf
}

# apply <bundle> <slug> <stamp>: back up what will change, delete, unpack, store the conversation.
apply() {
  local bundle=$1 slug=$2 work="${1%.tar}" backup="$HOME/.hopd/backups/$3" conv tree dir name
  rm -rf "$work"
  mkdir -p "$work" "$backup"
  tar -xf "$bundle" -C "$work"
  rm -f "$bundle"

  for tree in "$work"/trees/*/; do
    dir=$(cat "$tree/dir")
    name=$(basename "$tree")
    mkdir -p "$dir"
    (cd "$dir" && cat "$tree/send" "$tree/delete" | while IFS= read -r f; do
      if [ -e "$f" ]; then printf '%s\n' "$f"; fi
    done) > "$tree/affected"
    if [ -s "$tree/affected" ]; then
      tar -czf "$backup/$name.tgz" -C "$dir" ${verbatim[@]+"${verbatim[@]}"} -T "$tree/affected"
      printf '%s\n' "$dir" > "$backup/$name.dir"
    fi
    (cd "$dir" && while IFS= read -r f; do
      if [ -n "$f" ]; then
        rm -f -- "$f"
        rmdir -p -- "$(dirname -- "$f")" 2>/dev/null || true
      fi
    done < "$tree/delete")
    if [ -f "$tree/files.tgz" ]; then tar -xzf "$tree/files.tgz" -C "$dir"; fi
  done

  if [ -d "$work/conversation" ]; then
    conv=$(conv_dir "$slug")
    mkdir -p "$conv"
    for f in "$work"/conversation/*.jsonl; do
      if [ -f "$conv/$(basename "$f")" ]; then cp "$conv/$(basename "$f")" "$backup/"; fi
    done
    cp -R "$work/conversation/." "$conv/"
  fi
  rm -rf "$work"
  prune_backups
}

# pack <request> <reply> <slug> <id>: the files the laptop asked for, plus the conversation.
pack() {
  local work="${2%.tar}" conv tree dir
  conv=$(conv_dir "$3")
  # Stop Claude and the phone link so the conversation stops changing, unless what runs is
  # another session: that one keeps going.
  local current
  current=$(running | cut -f1)
  if [ -z "$current" ] || [ "$current" = "$4" ]; then stop_services; fi
  test -f "$conv/$4.jsonl"
  rm -rf "$work"
  mkdir -p "$work/conversation"
  tar -xf "$1" -C "$work"
  rm -f "$1"
  for tree in "$work"/trees/*/; do
    dir=$(cat "$tree/dir")
    if [ -s "$tree/send" ]; then tar -czf "$tree/files.tgz" -C "$dir" ${verbatim[@]+"${verbatim[@]}"} -T "$tree/send"; fi
    rm -f "$tree/send" "$tree/dir"
  done
  cp "$conv/$4.jsonl" "$work/conversation/"
  for d in "$conv/$4" "$conv/memory"; do
    if [ -d "$d" ]; then cp -R "$d" "$work/conversation/"; fi
  done
  tar -cf "$2" -C "$work" .
  rm -rf "$work"
}

wipe_env() {
  for dir in "$@"; do
    if [ -d "$dir" ]; then
      find "$dir" -name node_modules -prune -o -type f -name '.env*' ! -name '*.example' -exec rm -f {} +
    fi
  done
}

cleanup() { rm -f -- "$@"; }

# A program's full path, even when ssh hands us a bare PATH.
find_bin() {
  local p
  for p in "$(command -v "$1" 2>/dev/null || true)" "$HOME/.local/bin/$1" "$HOME/bin/$1" "/usr/local/bin/$1"; do
    if [ -n "$p" ] && [ -x "$p" ]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}

# install_app <archive>: the copy of hopd the server runs, swapped in whole.
install_app() {
  local app="$HOME/.hopd/app"
  rm -rf "$app.new" "$app.old"
  mkdir -p "$app.new"
  tar -xzf "$1" -C "$app.new"
  rm -f "$1"
  if [ -d "$app" ]; then mv "$app" "$app.old"; fi
  mv "$app.new" "$app"
  rm -rf "$app.old"
}

# systemd keeps services up after logout and reboot, but only with lingering on.
use_systemd() {
  if [ -n "${HOPD_NO_SYSTEMD:-}" ]; then return 1; fi
  systemctl --user show-environment >/dev/null 2>&1 || return 1
  loginctl show-user "$(id -un)" -p Linger 2>/dev/null | grep -q yes && return 0
  sudo -n loginctl enable-linger "$(id -un)" 2>/dev/null
}

stop_services() {
  systemctl --user disable --now "$prefix-serve.service" "$prefix-tunnel.service" >/dev/null 2>&1 || true
  local s
  for s in serve tunnel claude; do tmux kill-session -t "$prefix-$s" 2>/dev/null || true; done
}

unit() {
  printf '[Unit]\nDescription=%s\n\n[Service]\nExecStart=%s\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n' "$1" "$2"
}

# running: "<id><TAB><dir>" of the session hopd runs here, or nothing. One session runs at a time.
running() {
  [ -f "$HOME/.hopd/session" ] || return 0
  if systemctl --user is-active --quiet "$prefix-serve.service" 2>/dev/null || tmux has-session -t "$prefix-serve" 2>/dev/null; then
    cat "$HOME/.hopd/session"
  fi
}

# start_services <id> <dir> <port> [force]: Claude with the phone link, plus a tunnel when cloudflared
# is installed. Another session running here is stopped only with force.
start_services() {
  local id=$1 dir=$2 port=$3 force=${4:-} node cloudflared units="$HOME/.config/systemd/user" names=("$prefix-serve") current
  node=$(find_bin node) || { echo "node is not installed on the server" >&2; exit 3; }
  find_bin claude >/dev/null || { echo "Claude Code is not installed on the server" >&2; exit 3; }
  current=$(running)
  if [ -n "$current" ] && [ "${current%%$'\t'*}" != "$id" ] && [ "$force" != force ]; then
    printf 'another session runs on the server: %s\n' "$current" >&2
    exit 6
  fi
  stop_services
  # Our own services are down now, so anything still answering on the port is another program;
  # starting anyway would hand the phone a link to it.
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    echo "port $port is already used by another program on the server; move again with --port and a free one, e.g. --port $((port + 1))" >&2
    exit 5
  fi
  mkdir -p "$HOME/.hopd"
  # A fresh move starts fresh: forget an old STOP from the phone and the phones paired before.
  # Quick tunnels get a new address each time, so those phones couldn't reach this one anyway.
  rm -f "$HOME/.hopd/tunnel.log" "$HOME/.hopd/run-tunnel" "$HOME/.hopd/killed" "$HOME/.hopd/devices.json" "$HOME/.hopd/trust.json"
  # Small launchers keep the quoting in bash instead of systemd's own syntax. They carry HOME and
  # PATH because systemd and an already running tmux server would hand them their own.
  printf '#!/usr/bin/env bash\nexport HOME=%q PATH=%q\nexec %q %q serve %q --project %q --port %q --name %q\n' \
    "$HOME" "$PATH" "$node" "$HOME/.hopd/app/bin/hopd.js" "$id" "$dir" "$port" "$prefix-claude" > "$HOME/.hopd/run-serve"
  printf '%s\t%s\n' "$id" "$dir" > "$HOME/.hopd/session"
  if cloudflared=$(find_bin cloudflared); then
    printf '#!/usr/bin/env bash\nexec %q tunnel --no-autoupdate --url %q --logfile %q\n' \
      "$cloudflared" "http://127.0.0.1:$port" "$HOME/.hopd/tunnel.log" > "$HOME/.hopd/run-tunnel"
    names+=("$prefix-tunnel")
  fi
  chmod 700 "$HOME"/.hopd/run-*

  if use_systemd; then
    mkdir -p "$units"
    unit "hopd: Claude Code and the phone link" "$HOME/.hopd/run-serve" > "$units/$prefix-serve.service"
    if [ -f "$HOME/.hopd/run-tunnel" ]; then unit "hopd: tunnel to the phone" "$HOME/.hopd/run-tunnel" > "$units/$prefix-tunnel.service"; fi
    systemctl --user daemon-reload
    systemctl --user enable --now "${names[@]/%/.service}" >/dev/null 2>&1
    echo systemd
  else
    tmux new-session -d -s "$prefix-serve" "$HOME/.hopd/run-serve"
    if [ -f "$HOME/.hopd/run-tunnel" ]; then tmux new-session -d -s "$prefix-tunnel" "$HOME/.hopd/run-tunnel"; fi
    echo tmux
  fi
}

# link <port>: once hopd serve answers, a one-time pairing code and the tunnel's public address
# (empty without a tunnel).
link() {
  local i url='' node
  node=$(find_bin node)
  for i in $(seq 60); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; then break; fi
    if [ "$i" = 60 ]; then echo "hopd serve did not start; see ~/.hopd" >&2; exit 4; fi
    sleep 0.5
  done
  if [ -f "$HOME/.hopd/run-tunnel" ]; then
    for i in $(seq 60); do
      url=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$HOME/.hopd/tunnel.log" 2>/dev/null | head -1 || true)
      if [ -n "$url" ] && grep -q 'Registered tunnel connection' "$HOME/.hopd/tunnel.log"; then break; fi
      sleep 0.5
    done
    # Best effort: the link still works later if public DNS is slow today.
    if [ -n "$url" ]; then "$node" "$HOME/.hopd/app/bin/hopd.js" published "${url#https://}" >&2 || true; fi
  fi
  "$node" "$HOME/.hopd/app/bin/hopd.js" phone --here --new
  printf '%s
' "$url"
}

# phones [--list | --revoke <id|all>]: the paired phones, managed from the laptop.
phones() {
  local node
  node=$(find_bin node)
  "$node" "$HOME/.hopd/app/bin/hopd.js" phone --here "$@"
}

# activity: the last events from the activity log, readable.
activity() {
  local node
  node=$(find_bin node)
  "$node" "$HOME/.hopd/app/bin/hopd.js" log --here
}

command=$1
shift
case $command in
  home | survey | apply | pack | wipe_env | cleanup | install_app | running | start_services | stop_services | link | phones | activity) "$command" "$@" ;;
  *) echo "unknown command: $command" >&2; exit 2 ;;
esac
