set -euo pipefail

# Generic encrypted, versioned restic backup job over rclone (driven by fleet.gdriveSync).
# Supports both direct path backups and SQLite-safe staged backups.
#
# Secrets stay strictly local (chmod 600, never in the public flake/yadm repo):
#   ~/.config/rclone/rclone.conf
#   $PASSWORD_FILE   (restic repository encryption passphrase)
#   $HEALTHCHECK_FILE (optional dead-man's-switch URL, e.g. https://hc-ping.com/<uuid>)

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
DEST_PATH="${GDRIVE_SYNC_DESTINATION:-@destination@}"
PER_HOST="@perHost@"
TAG="@tag@"

KEEP_HOURLY="${GDRIVE_SYNC_KEEP_HOURLY:-@keepHourly@}"
KEEP_DAILY="${GDRIVE_SYNC_KEEP_DAILY:-@keepDaily@}"
KEEP_WEEKLY="${GDRIVE_SYNC_KEEP_WEEKLY:-@keepWeekly@}"
KEEP_MONTHLY="${GDRIVE_SYNC_KEEP_MONTHLY:-@keepMonthly@}"
KEEP_YEARLY="${GDRIVE_SYNC_KEEP_YEARLY:-@keepYearly@}"
MAINT_INTERVAL_SEC="${GDRIVE_SYNC_MAINT_INTERVAL_SEC:-@maintIntervalSec@}"

SRC_RAW="${GDRIVE_SYNC_SOURCE:-@source@}"
SRC="$(expand_path "$SRC_RAW")"

SQLITE_DBS=@sqliteDbs@
OPTIONAL_SQLITE_DBS=@optionalSqliteDbs@
INCLUDE_PATHS=@includePaths@
EXCLUDES=@excludes@

CONFIG_BASE="${XDG_CONFIG_HOME:-$HOME/.config}/gdrive-sync"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/gdrive-sync/${JOB_NAME}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/gdrive-sync/${JOB_NAME}"

PASSWORD_FILE_CFG="@passwordFile@"
if [[ -n "${GDRIVE_SYNC_PASSWORD_FILE:-}" ]]; then
  PASSWORD_FILE="$(expand_path "$GDRIVE_SYNC_PASSWORD_FILE")"
elif [[ -n "$PASSWORD_FILE_CFG" ]]; then
  PASSWORD_FILE="$(expand_path "$PASSWORD_FILE_CFG")"
elif [[ -f "$CONFIG_BASE/${JOB_NAME}-restic-password" ]]; then
  PASSWORD_FILE="$CONFIG_BASE/${JOB_NAME}-restic-password"
else
  PASSWORD_FILE="$CONFIG_BASE/restic-password"
fi

HEALTHCHECK_FILE_CFG="@healthcheckFile@"
if [[ -n "${GDRIVE_SYNC_HEALTHCHECK_FILE:-}" ]]; then
  HEALTHCHECK_FILE="$(expand_path "$GDRIVE_SYNC_HEALTHCHECK_FILE")"
elif [[ -n "$HEALTHCHECK_FILE_CFG" ]]; then
  HEALTHCHECK_FILE="$(expand_path "$HEALTHCHECK_FILE_CFG")"
else
  HEALTHCHECK_FILE="$CONFIG_BASE/${JOB_NAME}-healthcheck-url"
fi

RCLONE_CONF="${RCLONE_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/rclone/rclone.conf}"

# Fixed staging path so restic matches the parent snapshot across runs for fast dedup.
STAGE_DIR="$CACHE_DIR/stage"
LOCK_DIR="$CACHE_DIR/lock"
RESTIC_CACHE="$CACHE_DIR/restic-cache"
LAST_SUCCESS_FILE="$STATE_DIR/last-success"
LAST_MAINT_FILE="$STATE_DIR/last-maintenance"

if [[ -n "${GDRIVE_SYNC_REPOSITORY:-}" ]]; then
  REPO="$GDRIVE_SYNC_REPOSITORY"
elif [[ "$PER_HOST" == "1" ]]; then
  REPO="rclone:${REMOTE_NAME}:${DEST_PATH}/${HOST_NAME}"
else
  REPO="rclone:${REMOTE_NAME}:${DEST_PATH}"
fi

RCLONE_ARGS="serve restic --stdio --drive-chunk-size=64M --tpslimit=8 --tpslimit-burst=10"

USE_STAGING=0
if (( ${#SQLITE_DBS[@]} > 0 || ${#OPTIONAL_SQLITE_DBS[@]} > 0 || ${#INCLUDE_PATHS[@]} > 0 )); then
  USE_STAGING=1
fi

# Track whether this process owns the lock/stage and whether a scheduled run succeeded.
OWNS_LOCK=0
RUN_STARTED=0
RUN_SUCCEEDED=0

log() {
  printf '[%s] [gdrive-sync:%s:%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$JOB_NAME" "$HOST_NAME" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

ping_healthcheck() {
  local suffix="${1:-}"
  if [[ ! -f "$HEALTHCHECK_FILE" ]]; then
    return 0
  fi
  local url
  url="$(tr -d '[:space:]' < "$HEALTHCHECK_FILE")"
  [[ -n "$url" ]] || return 0
  curl -fsS -m 10 --retry 2 "${url}${suffix}" >/dev/null 2>&1 || true
}

restic_cmd() {
  RESTIC_REPOSITORY="$REPO" \
  RESTIC_PASSWORD_FILE="$PASSWORD_FILE" \
  RESTIC_CACHE_DIR="$RESTIC_CACHE" \
  RCLONE_CONFIG="$RCLONE_CONF" \
    restic -o "rclone.args=$RCLONE_ARGS" "$@"
}

cleanup() {
  local rc=$?
  if [[ "$OWNS_LOCK" -eq 1 ]]; then
    rm -rf "$STAGE_DIR" "$LOCK_DIR"
  fi
  if [[ "$RUN_STARTED" -eq 1 && "$RUN_SUCCEEDED" -eq 0 ]]; then
    ping_healthcheck "/fail"
  fi
  exit "$rc"
}

acquire_lock() {
  mkdir -p "$CACHE_DIR" "$STATE_DIR" "$RESTIC_CACHE"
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
    die "another $JOB_NAME run is already active (pid $existing_pid)"
  fi

  log "removing stale lock (pid ${existing_pid:-unknown} not running)"
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR" || die "failed to acquire lock after clearing stale lock"
  printf '%s\n' "$$" > "$LOCK_DIR/pid"
  OWNS_LOCK=1
  trap cleanup EXIT INT TERM
}

check_prereqs() {
  if [[ ! -f "$PASSWORD_FILE" ]]; then
    die "missing restic password file at $PASSWORD_FILE (run '$CMD_NAME setup-guide')"
  fi
  if [[ "$REPO" == rclone:* ]]; then
    if [[ ! -f "$RCLONE_CONF" ]]; then
      die "missing rclone config at $RCLONE_CONF (run '$CMD_NAME setup-guide')"
    fi
    if ! RCLONE_CONFIG="$RCLONE_CONF" rclone listremotes 2>/dev/null | grep -Fxq "${REMOTE_NAME}:"; then
      die "rclone remote '${REMOTE_NAME}:' not found in $RCLONE_CONF (run '$CMD_NAME setup-guide')"
    fi
  fi
}

check_free_space() {
  local needed_kb=0
  local db db_file wal_file sz

  local -a all_dbs=()
  if (( ${#SQLITE_DBS[@]} > 0 )); then
    all_dbs+=("${SQLITE_DBS[@]}")
  fi
  if (( ${#OPTIONAL_SQLITE_DBS[@]} > 0 )); then
    all_dbs+=("${OPTIONAL_SQLITE_DBS[@]}")
  fi

  for db in "${all_dbs[@]}"; do
    db_file="$SRC/$db"
    wal_file="${db_file}-wal"
    if [[ -f "$db_file" ]]; then
      sz="$(du -k "$db_file" | awk '{print $1}')"
      needed_kb=$((needed_kb + sz))
    fi
    if [[ -f "$wal_file" ]]; then
      sz="$(du -k "$wal_file" | awk '{print $1}')"
      needed_kb=$((needed_kb + sz))
    fi
  done

  # Require DB + WAL + 1 GiB headroom so staging never fills the disk.
  local min_free_kb=$((needed_kb + 1048576))
  local avail_kb
  avail_kb="$(df -Pk "$CACHE_DIR" | awk 'NR==2 {print $4}')"

  if [[ "$avail_kb" -lt "$min_free_kb" ]]; then
    die "insufficient free disk space for staging: ${avail_kb} KB free, need at least ${min_free_kb} KB"
  fi
}

snapshot_sqlite() {
  local src="$1"
  local dst="$2"
  local name
  name="$(basename "$src")"

  mkdir -p "$(dirname "$dst")"
  log "snapshotting $name via sqlite3 .backup"
  sqlite3 "$src" ".timeout 30000" ".backup '$dst'"

  local check
  check="$(sqlite3 "$dst" "PRAGMA quick_check;")"
  if [[ "$check" != "ok" ]]; then
    die "$name failed PRAGMA quick_check after snapshot: $check"
  fi
  log "$name snapshot verified (PRAGMA quick_check = ok)"
}

stage_source() {
  [[ -d "$SRC" ]] || die "source directory not found: $SRC"

  local db
  if (( ${#SQLITE_DBS[@]} > 0 )); then
    for db in "${SQLITE_DBS[@]}"; do
      [[ -f "$SRC/$db" ]] || die "required SQLite database not found: $SRC/$db"
    done
  fi

  if (( ${#SQLITE_DBS[@]} > 0 || ${#OPTIONAL_SQLITE_DBS[@]} > 0 )); then
    check_free_space
  fi

  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"

  if (( ${#SQLITE_DBS[@]} > 0 )); then
    for db in "${SQLITE_DBS[@]}"; do
      snapshot_sqlite "$SRC/$db" "$STAGE_DIR/$db"
    done
  fi

  if (( ${#OPTIONAL_SQLITE_DBS[@]} > 0 )); then
    for db in "${OPTIONAL_SQLITE_DBS[@]}"; do
      if [[ -f "$SRC/$db" && -s "$SRC/$db" ]]; then
        snapshot_sqlite "$SRC/$db" "$STAGE_DIR/$db"
      fi
    done
  fi

  if (( ${#INCLUDE_PATHS[@]} > 0 )); then
    local item src_item dst_item
    for item in "${INCLUDE_PATHS[@]}"; do
      src_item="$SRC/$item"
      dst_item="$STAGE_DIR/$item"
      if [[ -d "$src_item" ]]; then
        mkdir -p "$(dirname "$dst_item")"
        cp -pR "$src_item" "$dst_item"
      elif [[ -f "$src_item" ]]; then
        mkdir -p "$(dirname "$dst_item")"
        cp -p "$src_item" "$dst_item"
      fi
    done
  fi

  {
    printf 'job=%s\n' "$JOB_NAME"
    printf 'host=%s\n' "$HOST_NAME"
    printf 'timestamp_utc=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    printf 'source=%s\n' "$SRC"
    if (( ${#SQLITE_DBS[@]} > 0 )); then
      for db in "${SQLITE_DBS[@]}"; do
        printf 'sqlite_bytes_%s=%s\n' "${db//[^a-zA-Z0-9_]/_}" "$(wc -c < "$STAGE_DIR/$db" | tr -d ' ')"
      done
    fi
  } > "$STAGE_DIR/manifest.txt"
}

run_before_sync() {
  @beforeSync@
  :
}

run_maintenance() {
  log "running retention prune (hourly=$KEEP_HOURLY daily=$KEEP_DAILY weekly=$KEEP_WEEKLY monthly=$KEEP_MONTHLY yearly=$KEEP_YEARLY)"
  restic_cmd forget \
    --host "$HOST_NAME" \
    --group-by host \
    --keep-hourly "$KEEP_HOURLY" \
    --keep-daily "$KEEP_DAILY" \
    --keep-weekly "$KEEP_WEEKLY" \
    --keep-monthly "$KEEP_MONTHLY" \
    --keep-yearly "$KEEP_YEARLY" \
    --prune

  log "running repository integrity check (5% data subset)"
  restic_cmd check --read-data-subset=5%

  date +%s > "$LAST_MAINT_FILE"
}

maybe_run_maintenance() {
  local now last=0
  now="$(date +%s)"
  if [[ -f "$LAST_MAINT_FILE" ]]; then
    last="$(cat "$LAST_MAINT_FILE" 2>/dev/null || echo 0)"
  fi
  if [[ $((now - last)) -ge "$MAINT_INTERVAL_SEC" ]]; then
    run_maintenance
  fi
}

cmd_init() {
  check_prereqs
  mkdir -p "$RESTIC_CACHE" "$STATE_DIR"
  if restic_cmd cat config >/dev/null 2>&1; then
    log "repository already initialized: $REPO"
    return 0
  fi
  log "initializing restic repository: $REPO"
  restic_cmd init
  log "repository initialized"
}

cmd_run() {
  check_prereqs
  acquire_lock
  RUN_STARTED=1

  run_before_sync

  local -a extra_args=()
  if (( ${#EXCLUDES[@]} > 0 )); then
    local pat
    for pat in "${EXCLUDES[@]}"; do
      extra_args+=(--exclude "$pat")
    done
  fi

  local backup_target
  if [[ "$USE_STAGING" -eq 1 ]]; then
    stage_source
    backup_target="$STAGE_DIR"
  else
    [[ -e "$SRC" ]] || die "source path not found: $SRC"
    backup_target="$SRC"
  fi

  log "uploading snapshot to $REPO"
  restic_cmd backup \
    --host "$HOST_NAME" \
    --tag "$TAG" \
    --compression auto \
    "${extra_args[@]}" \
    "$backup_target"

  # Drop stage immediately after upload so maintenance/check runs with full free disk.
  if [[ "$USE_STAGING" -eq 1 ]]; then
    rm -rf "$STAGE_DIR"
  fi

  maybe_run_maintenance

  printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(date +%s)" > "$LAST_SUCCESS_FILE"
  RUN_SUCCEEDED=1
  ping_healthcheck ""
  log "backup complete"
}

cmd_maintain() {
  check_prereqs
  acquire_lock
  run_maintenance
  log "maintenance complete"
}

cmd_snapshots() {
  check_prereqs
  restic_cmd snapshots --host "$HOST_NAME" "$@"
}

cmd_restore() {
  check_prereqs
  local target="${1:-}"
  local snap="${2:-latest}"
  [[ -n "$target" ]] || die "usage: $CMD_NAME restore <target-dir> [snapshot-id]"

  mkdir -p "$target"
  log "restoring snapshot '$snap' from $REPO into $target"
  restic_cmd restore "$snap" --host "$HOST_NAME" --target "$target"

  local -a verify_dbs=()
  if (( ${#SQLITE_DBS[@]} > 0 )); then
    verify_dbs+=("${SQLITE_DBS[@]}")
  fi
  if (( ${#OPTIONAL_SQLITE_DBS[@]} > 0 )); then
    verify_dbs+=("${OPTIONAL_SQLITE_DBS[@]}")
  fi

  if (( ${#verify_dbs[@]} > 0 )); then
    local db base restored_db check
    for db in "${verify_dbs[@]}"; do
      base="$(basename "$db")"
      restored_db="$(find "$target" -type f -name "$base" | head -n 1 || true)"
      if [[ -n "$restored_db" ]]; then
        log "verifying restored database: $restored_db"
        check="$(sqlite3 "$restored_db" "PRAGMA integrity_check;")"
        if [[ "$check" != "ok" ]]; then
          die "restored $base failed PRAGMA integrity_check: $check"
        fi
        log "restore verified: $restored_db (PRAGMA integrity_check = ok)"
      fi
    done
  fi
}

cmd_status() {
  printf 'job:             %s (restic)\n' "$JOB_NAME"
  printf 'host:            %s\n' "$HOST_NAME"
  printf 'repository:      %s\n' "$REPO"
  printf 'source:          %s\n' "$SRC"

  if (( ${#SQLITE_DBS[@]} > 0 )); then
    local db
    for db in "${SQLITE_DBS[@]}"; do
      if [[ -f "$SRC/$db" ]]; then
        printf '%-16s %s\n' "${db}:" "$(du -sh "$SRC/$db" | awk '{print $1}')"
      else
        printf '%-16s MISSING\n' "${db}:"
      fi
    done
  elif [[ -e "$SRC" ]]; then
    printf 'source size:     %s\n' "$(du -sh "$SRC" | awk '{print $1}')"
  else
    printf 'source size:     MISSING\n'
  fi

  if [[ -f "$PASSWORD_FILE" ]]; then
    printf 'password file:   ok (%s)\n' "$PASSWORD_FILE"
  else
    printf 'password file:   MISSING (%s)\n' "$PASSWORD_FILE"
  fi

  if [[ "$REPO" == rclone:* ]]; then
    if [[ -f "$RCLONE_CONF" ]] && RCLONE_CONFIG="$RCLONE_CONF" rclone listremotes 2>/dev/null | grep -Fxq "${REMOTE_NAME}:"; then
      printf 'rclone remote:   ok (%s: in %s)\n' "$REMOTE_NAME" "$RCLONE_CONF"
    else
      printf 'rclone remote:   MISSING (%s: in %s)\n' "$REMOTE_NAME" "$RCLONE_CONF"
    fi
  fi

  if [[ -f "$LAST_SUCCESS_FILE" ]]; then
    printf 'last success:    %s\n' "$(awk '{print $1}' "$LAST_SUCCESS_FILE")"
  else
    printf 'last success:    never\n'
  fi

  if [[ -f "$LAST_MAINT_FILE" ]]; then
    local ts
    ts="$(cat "$LAST_MAINT_FILE")"
    printf 'last prune/chk:  %s\n' "$(date -u -r "$ts" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -d "@$ts" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo "$ts")"
  else
    printf 'last prune/chk:  never\n'
  fi

  if [[ -f "$PASSWORD_FILE" ]] && { [[ "$REPO" != rclone:* ]] || [[ -f "$RCLONE_CONF" ]]; }; then
    printf '\nRecent snapshots:\n'
    restic_cmd snapshots --host "$HOST_NAME" --latest 5 || true
  fi
}

cmd_setup_guide() {
  local pw_dir
  pw_dir="$(dirname "$PASSWORD_FILE")"
  cat <<EOF
$CMD_NAME first-time setup ($HOST_NAME -> $REPO)

1. Authorize Google Drive once (or copy ~/.config/rclone/rclone.conf from another fleet machine):
     rclone config
     # New remote -> name: $REMOTE_NAME -> type: drive -> scope: drive

2. Create the restic encryption password file (AND save it in your password manager —
   losing it makes backups unrecoverable):
     mkdir -p "$pw_dir" && chmod 700 "$pw_dir"
     umask 077 && openssl rand -base64 32 > "$PASSWORD_FILE"

3. (Optional) Add a dead-man's-switch ping URL (e.g. Healthchecks.io):
     umask 077 && printf 'https://hc-ping.com/<uuid>\n' > "$HEALTHCHECK_FILE"

4. Initialize the remote repository and run the first backup:
     $CMD_NAME init
     $CMD_NAME run
     $CMD_NAME status

5. Verify recoverability once:
     $CMD_NAME restore /tmp/${JOB_NAME}-restore-test
     rm -rf /tmp/${JOB_NAME}-restore-test
EOF
}

usage() {
  cat <<EOF
Usage: $CMD_NAME <command> [args]

Commands:
  run                           Snapshot $SRC and back up to $REPO
  init                          Initialize the restic repository for this host
  status                        Check local prereqs, last backup time, and recent snapshots
  snapshots [restic args...]    List snapshots for this host
  restore <dir> [snapshot-id]   Restore a snapshot (default: latest) and verify SQLite DBs
  maintain                      Run retention forget/prune and 5% repository integrity check
  setup-guide                   Print one-time rclone + restic password setup steps
EOF
}

case "${1:-}" in
  run)         shift; cmd_run "$@" ;;
  init)        shift; cmd_init "$@" ;;
  status)      shift; cmd_status "$@" ;;
  snapshots)   shift; cmd_snapshots "$@" ;;
  restore)     shift; cmd_restore "$@" ;;
  maintain)    shift; cmd_maintain "$@" ;;
  setup-guide) shift; cmd_setup_guide "$@" ;;
  -h|--help|help|"") usage ;;
  *) die "unknown command: $1 (try '$CMD_NAME --help')" ;;
esac
