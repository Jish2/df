set -euo pipefail

# Generic rclone sync job driven by fleet.gdriveSync.
# Secrets stay strictly local (chmod 600, never in the public flake/yadm repo):
#   ~/.config/rclone/rclone.conf (remote named "$REMOTE_NAME", default "gdrive")

expand_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "${1#~/}" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

JOB_NAME="@jobName@"
CMD_NAME="@cmdName@"
HOST_NAME="${GDRIVE_SYNC_HOST:-@defaultHost@}"
REMOTE_NAME="${GDRIVE_SYNC_REMOTE:-@defaultRemote@}"
MODE="@mode@"
SRC_RAW="${GDRIVE_SYNC_SOURCE:-@source@}"
DEST_PATH="${GDRIVE_SYNC_DESTINATION:-@destination@}"
EXCLUDES=@excludes@

SRC="$(expand_path "$SRC_RAW")"
DEST="${REMOTE_NAME}:${DEST_PATH}"

CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/gdrive-sync/${JOB_NAME}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/gdrive-sync/${JOB_NAME}"
LOCK_DIR="$CACHE_DIR/lock"
LAST_SUCCESS_FILE="$STATE_DIR/last-success"
RCLONE_CONF="${RCLONE_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/rclone/rclone.conf}"

OWNS_LOCK=0

log() {
  printf '[%s] [gdrive-sync:%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$JOB_NAME" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

cleanup() {
  local rc=$?
  if [[ "$OWNS_LOCK" -eq 1 ]]; then
    rm -rf "$LOCK_DIR"
  fi
  exit "$rc"
}

acquire_lock() {
  mkdir -p "$CACHE_DIR" "$STATE_DIR"
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    OWNS_LOCK=1
    trap cleanup EXIT INT TERM
    return 0
  fi

  local existing_pid=""
  if [[ -f "$LOCK_DIR/pid" ]]; then
    existing_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  fi
  if [[ -n "$existing_pid" ]] && kill -0 "$existing_pid" 2>/dev/null; then
    die "another run of $JOB_NAME is already active (pid $existing_pid)"
  fi

  log "removing stale lock (pid ${existing_pid:-unknown} not running)"
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR" || die "failed to acquire lock after clearing stale lock"
  printf '%s\n' "$$" > "$LOCK_DIR/pid"
  OWNS_LOCK=1
  trap cleanup EXIT INT TERM
}

check_prereqs() {
  if [[ ! -f "$RCLONE_CONF" ]]; then
    die "missing rclone config at $RCLONE_CONF"
  fi
  if ! RCLONE_CONFIG="$RCLONE_CONF" rclone listremotes 2>/dev/null | grep -Fxq "${REMOTE_NAME}:"; then
    die "rclone remote '${REMOTE_NAME}:' not found in $RCLONE_CONF"
  fi
}

run_before_sync() {
  @beforeSync@
  :
}

cmd_run() {
  check_prereqs
  acquire_lock

  run_before_sync

  if [[ ! -e "$SRC" ]]; then
    die "source not found: $SRC"
  fi

  local -a extra_args=()
  if (( ${#EXCLUDES[@]} > 0 )); then
    local pat
    for pat in "${EXCLUDES[@]}"; do
      extra_args+=(--exclude "$pat")
    done
  fi

  if [[ -d "$SRC" ]]; then
    RCLONE_CONFIG="$RCLONE_CONF" rclone "$MODE" --create-empty-src-dirs "${extra_args[@]}" "$SRC" "$DEST"
  else
    RCLONE_CONFIG="$RCLONE_CONF" rclone copyto "${extra_args[@]}" "$SRC" "$DEST"
  fi

  printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(date +%s)" > "$LAST_SUCCESS_FILE"
  log "synced $SRC -> $DEST"
}

cmd_restore() {
  check_prereqs
  local target="${1:-$SRC}"
  target="$(expand_path "$target")"

  if [[ -d "$SRC" ]] || [[ -d "$target" ]]; then
    mkdir -p "$target"
    RCLONE_CONFIG="$RCLONE_CONF" rclone copy "$DEST" "$target"
  else
    mkdir -p "$(dirname "$target")"
    RCLONE_CONFIG="$RCLONE_CONF" rclone copyto "$DEST" "$target"
  fi
  log "restored $DEST -> $target"
}

cmd_status() {
  printf 'job:             %s (rclone/%s)\n' "$JOB_NAME" "$MODE"
  printf 'host:            %s\n' "$HOST_NAME"
  printf 'source:          %s\n' "$SRC"
  printf 'destination:     %s\n' "$DEST"

  if [[ -e "$SRC" ]]; then
    printf 'source size:     %s\n' "$(du -sh "$SRC" | awk '{print $1}')"
  else
    printf 'source size:     MISSING\n'
  fi

  if [[ -f "$RCLONE_CONF" ]] && RCLONE_CONFIG="$RCLONE_CONF" rclone listremotes 2>/dev/null | grep -Fxq "${REMOTE_NAME}:"; then
    printf 'rclone remote:   ok (%s: in %s)\n' "$REMOTE_NAME" "$RCLONE_CONF"
  else
    printf 'rclone remote:   MISSING (%s: in %s)\n' "$REMOTE_NAME" "$RCLONE_CONF"
  fi

  if [[ -f "$LAST_SUCCESS_FILE" ]]; then
    printf 'last success:    %s\n' "$(awk '{print $1}' "$LAST_SUCCESS_FILE")"
  else
    printf 'last success:    never\n'
  fi
}

usage() {
  cat <<EOF
Usage: $CMD_NAME [command] [args]

Commands:
  run                Sync $SRC -> $DEST (default when no command given)
  status             Check local prereqs, source size, and last sync time
  restore [target]   Download $DEST back to [target] (default: $SRC)
EOF
}

case "${1:-run}" in
  run)         shift || true; cmd_run "$@" ;;
  status)      shift; cmd_status "$@" ;;
  restore)     shift; cmd_restore "$@" ;;
  -h|--help|help) usage ;;
  *) die "unknown command: $1 (try '$CMD_NAME --help')" ;;
esac
