#!/usr/bin/env bash
set -euo pipefail

# t3-backup — hot, verified, encrypted backups of T3 Code chat state to Google Drive via restic + rclone.
#
# Secrets stay strictly local (chmod 600, never in the public flake/yadm repo):
#   ~/.config/rclone/rclone.conf        (remote named "$T3_BACKUP_REMOTE", default "gdrive")
#   ~/.config/t3-backup/restic-password (restic repository encryption passphrase)
#   ~/.config/t3-backup/healthcheck-url (optional dead-man's-switch URL, e.g. https://hc-ping.com/<uuid>)

HOST_NAME="${T3_BACKUP_HOST:-@defaultHost@}"
REMOTE_NAME="${T3_BACKUP_REMOTE:-@defaultRemote@}"
REMOTE_PATH="${T3_BACKUP_REMOTE_PATH:-@defaultRemotePath@}"
KEEP_HOURLY="${T3_BACKUP_KEEP_HOURLY:-@keepHourly@}"
KEEP_DAILY="${T3_BACKUP_KEEP_DAILY:-@keepDaily@}"
KEEP_WEEKLY="${T3_BACKUP_KEEP_WEEKLY:-@keepWeekly@}"
KEEP_MONTHLY="${T3_BACKUP_KEEP_MONTHLY:-@keepMonthly@}"
KEEP_YEARLY="${T3_BACKUP_KEEP_YEARLY:-@keepYearly@}"

T3_USERDATA="${T3_BACKUP_USERDATA:-$HOME/.t3/userdata}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/t3-backup"
CACHE_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/t3-backup"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/t3-backup"

PASSWORD_FILE="${T3_BACKUP_PASSWORD_FILE:-$CONFIG_DIR/restic-password}"
HEALTHCHECK_FILE="${T3_BACKUP_HEALTHCHECK_FILE:-$CONFIG_DIR/healthcheck-url}"
RCLONE_CONF="${RCLONE_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/rclone/rclone.conf}"

# Fixed staging path so restic matches the parent snapshot across runs for fast dedup.
STAGE_DIR="$CACHE_DIR/stage"
LOCK_DIR="$CACHE_DIR/lock"
RESTIC_CACHE="$CACHE_DIR/restic-cache"
LAST_SUCCESS_FILE="$STATE_DIR/last-success"
LAST_MAINT_FILE="$STATE_DIR/last-maintenance"
MAINT_INTERVAL_SEC="${T3_BACKUP_MAINT_INTERVAL_SEC:-604800}" # 7 days

REPO="${T3_BACKUP_REPOSITORY:-rclone:${REMOTE_NAME}:${REMOTE_PATH}/${HOST_NAME}}"
RCLONE_ARGS="serve restic --stdio --drive-chunk-size=64M --tpslimit=8 --tpslimit-burst=10"

# Track whether this process owns the lock/stage and whether a scheduled run succeeded.
OWNS_LOCK=0
RUN_STARTED=0
RUN_SUCCEEDED=0

log() {
  printf '[%s] [t3-backup:%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$HOST_NAME" "$*"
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
    die "another t3-backup run is already active (pid $existing_pid)"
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
    die "missing restic password file at $PASSWORD_FILE (run 't3-backup setup-guide')"
  fi
  if [[ "$REPO" == rclone:* ]]; then
    if [[ ! -f "$RCLONE_CONF" ]]; then
      die "missing rclone config at $RCLONE_CONF (run 't3-backup setup-guide')"
    fi
    if ! RCLONE_CONFIG="$RCLONE_CONF" rclone listremotes 2>/dev/null | grep -Fxq "${REMOTE_NAME}:"; then
      die "rclone remote '${REMOTE_NAME}:' not found in $RCLONE_CONF (run 't3-backup setup-guide')"
    fi
  fi
}

check_free_space() {
  local db_file="$1"
  local wal_file="${db_file}-wal"
  local needed_kb=0
  local sz

  if [[ -f "$db_file" ]]; then
    sz="$(du -k "$db_file" | awk '{print $1}')"
    needed_kb=$((needed_kb + sz))
  fi
  if [[ -f "$wal_file" ]]; then
    sz="$(du -k "$wal_file" | awk '{print $1}')"
    needed_kb=$((needed_kb + sz))
  fi
  # Require DB + WAL + 1 GiB headroom so staging never fills the disk (important on mini).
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

  log "snapshotting $name via sqlite3 .backup"
  sqlite3 "$src" ".timeout 30000" ".backup '$dst'"

  local check
  check="$(sqlite3 "$dst" "PRAGMA quick_check;")"
  if [[ "$check" != "ok" ]]; then
    die "$name failed PRAGMA quick_check after snapshot: $check"
  fi
  log "$name snapshot verified (PRAGMA quick_check = ok)"
}

stage_userdata() {
  [[ -d "$T3_USERDATA" ]] || die "T3 userdata directory not found: $T3_USERDATA"
  local main_db="$T3_USERDATA/statev2.sqlite"
  [[ -f "$main_db" ]] || die "statev2.sqlite not found at $main_db"

  check_free_space "$main_db"

  rm -rf "$STAGE_DIR"
  mkdir -p "$STAGE_DIR"

  snapshot_sqlite "$main_db" "$STAGE_DIR/statev2.sqlite"

  if [[ -f "$T3_USERDATA/state.sqlite" && -s "$T3_USERDATA/state.sqlite" ]]; then
    snapshot_sqlite "$T3_USERDATA/state.sqlite" "$STAGE_DIR/state.sqlite"
  fi

  local dir
  for dir in attachments themes; do
    if [[ -d "$T3_USERDATA/$dir" ]]; then
      cp -pR "$T3_USERDATA/$dir" "$STAGE_DIR/$dir"
    fi
  done

  local f
  for f in \
    settings.json \
    client-settings.json \
    keybindings.json \
    desktop-settings.json \
    environment-id \
    connection-catalog.json; do
    if [[ -f "$T3_USERDATA/$f" ]]; then
      cp -p "$T3_USERDATA/$f" "$STAGE_DIR/$f"
    fi
  done

  {
    printf 'host=%s\n' "$HOST_NAME"
    printf 'timestamp_utc=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    printf 'source=%s\n' "$T3_USERDATA"
    printf 'statev2_bytes=%s\n' "$(wc -c < "$STAGE_DIR/statev2.sqlite" | tr -d ' ')"
  } > "$STAGE_DIR/manifest.txt"
}

run_maintenance() {
  log "running retention prune (hourly=$KEEP_HOURLY daily=$KEEP_DAILY weekly=$KEEP_WEEKLY monthly=$KEEP_MONTHLY yearly=$KEEP_YEARLY)"
  restic_cmd forget \
    --host "$HOST_NAME" \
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

  stage_userdata
  log "uploading snapshot to $REPO"
  restic_cmd backup \
    --host "$HOST_NAME" \
    --tag t3-chats \
    --compression auto \
    "$STAGE_DIR"

  # Drop stage immediately after upload so maintenance/check runs with full free disk.
  rm -rf "$STAGE_DIR"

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
  [[ -n "$target" ]] || die "usage: t3-backup restore <target-dir> [snapshot-id]"

  mkdir -p "$target"
  log "restoring snapshot '$snap' from $REPO into $target"
  restic_cmd restore "$snap" --host "$HOST_NAME" --target "$target"

  local restored_db
  restored_db="$(find "$target" -type f -name 'statev2.sqlite' | head -n 1 || true)"
  if [[ -n "$restored_db" ]]; then
    log "verifying restored database: $restored_db"
    local check
    check="$(sqlite3 "$restored_db" "PRAGMA integrity_check;")"
    if [[ "$check" != "ok" ]]; then
      die "restored statev2.sqlite failed PRAGMA integrity_check: $check"
    fi
    log "restore verified: $restored_db (PRAGMA integrity_check = ok)"
  else
    log "warning: no statev2.sqlite found under $target"
  fi
}

cmd_status() {
  printf 'host:            %s\n' "$HOST_NAME"
  printf 'repository:      %s\n' "$REPO"
  printf 'userdata:        %s\n' "$T3_USERDATA"

  if [[ -f "$T3_USERDATA/statev2.sqlite" ]]; then
    printf 'statev2.sqlite:  %s\n' "$(du -sh "$T3_USERDATA/statev2.sqlite" | awk '{print $1}')"
  else
    printf 'statev2.sqlite:  MISSING\n'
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
  cat <<EOF
t3-backup first-time setup ($HOST_NAME -> $REPO)

1. Authorize Google Drive once (easiest on 'personal', then scp rclone.conf to mini and pc):
     rclone config
     # New remote -> name: $REMOTE_NAME -> type: drive -> scope: drive
     # Tip: pass your own Google Cloud OAuth Desktop client_id + client_secret to avoid rate limits.

2. Create the restic encryption password file (use the same or per-host strong passphrase,
   AND save it in your password manager — losing it makes backups unrecoverable):
     mkdir -p "$CONFIG_DIR" && chmod 700 "$CONFIG_DIR"
     umask 077 && openssl rand -base64 32 > "$PASSWORD_FILE"

3. (Optional) Add a dead-man's-switch ping URL (e.g. Healthchecks.io):
     umask 077 && printf 'https://hc-ping.com/<uuid>\n' > "$HEALTHCHECK_FILE"

4. Initialize the remote repository and run the first backup:
     t3-backup init
     t3-backup run
     t3-backup status

5. Verify recoverability once:
     t3-backup restore /tmp/t3-restore-test
     rm -rf /tmp/t3-restore-test
EOF
}

usage() {
  cat <<'EOF'
Usage: t3-backup <command> [args]

Commands:
  run                           Snapshot statev2.sqlite + attachments/config and back up to Google Drive
  init                          Initialize the restic repository for this host
  status                        Check local prereqs, last backup time, and recent snapshots
  snapshots [restic args...]    List snapshots for this host
  restore <dir> [snapshot-id]   Restore a snapshot (default: latest) and run PRAGMA integrity_check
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
  *) die "unknown command: $1 (try 't3-backup --help')" ;;
esac
