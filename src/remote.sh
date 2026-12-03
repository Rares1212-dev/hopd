#!/usr/bin/env bash
# Server half of hopd. It arrives on stdin: ssh host bash -s -- <command> [args...]
set -euo pipefail
cd "$HOME"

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
  # The phone bridge runs Claude in this tmux session; stop it so the conversation stops changing.
  tmux kill-session -t hopd-claude 2>/dev/null || true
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

command=$1
shift
case $command in
  survey | apply | pack | wipe_env | cleanup) "$command" "$@" ;;
  *) echo "unknown command: $command" >&2; exit 2 ;;
esac
