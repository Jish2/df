# Shared option type for fleet.gdriveSync jobs (used by both the Home Manager
# module and its nix-darwin bridge).
{ lib }:
lib.types.attrsOf (
  lib.types.submodule {
    options = {
      type = lib.mkOption {
        type = lib.types.enum [
          "rclone"
          "restic"
        ];
        default = "rclone";
        description = "Sync backend: 'rclone' for plain file/folder copy or mirror, 'restic' for encrypted versioned snapshots over rclone.";
      };

      source = lib.mkOption {
        type = lib.types.str;
        description = "Local file or directory path. Supports $HOME and leading ~/ expansion.";
      };

      destination = lib.mkOption {
        type = lib.types.str;
        description = "Path inside the rclone remote. For rclone files, the full destination file path; for rclone directories, the destination folder; for restic, the base repository path (/<host> appended when perHost = true).";
      };

      intervalHours = lib.mkOption {
        type = lib.types.int;
        default = 6;
        description = "How often to run the job, in whole hours.";
      };

      beforeSync = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "Optional shell command to run before syncing or snapshotting; it must succeed.";
      };

      exclude = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "Exclude patterns passed to rclone (--exclude) or restic (--exclude).";
      };

      commandName = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional extra CLI alias installed alongside gdrive-sync-<job> (e.g. 't3-backup').";
      };

      # --- rclone-only options ----------------------------------------------

      mode = lib.mkOption {
        type = lib.types.enum [
          "copy"
          "sync"
        ];
        default = "copy";
        description = "rclone directory sync mode: 'copy' adds/updates without deleting remote extras; 'sync' mirrors and deletes remote extras. Single files always use copyto.";
      };

      # --- restic-only options ----------------------------------------------

      perHost = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "For restic jobs, append /<host> to destination so each machine keeps its own repository.";
      };

      tag = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "For restic jobs, snapshot tag (defaults to the job name).";
      };

      sqlite = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "For restic jobs, required SQLite database paths relative to source to hot-snapshot via sqlite3 .backup and verify with PRAGMA quick_check.";
      };

      optionalSqlite = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "For restic jobs, optional SQLite database paths relative to source to hot-snapshot when present and non-empty.";
      };

      include = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "For restic jobs, specific files or subdirectories relative to source to stage alongside SQLite snapshots. When sqlite, optionalSqlite, and include are all empty, source is backed up directly.";
      };

      passwordFile = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "For restic jobs, local encryption passphrase file (defaults to ~/.config/gdrive-sync/<job>-restic-password, falling back to ~/.config/gdrive-sync/restic-password).";
      };

      healthcheckFile = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "For restic jobs, optional file containing a dead-man's-switch ping URL (e.g. https://hc-ping.com/<uuid>).";
      };

      keepHourly = lib.mkOption {
        type = lib.types.int;
        default = 24;
        description = "For restic jobs, hourly snapshots retained by restic forget.";
      };

      keepDaily = lib.mkOption {
        type = lib.types.int;
        default = 14;
        description = "For restic jobs, daily snapshots retained by restic forget.";
      };

      keepWeekly = lib.mkOption {
        type = lib.types.int;
        default = 8;
        description = "For restic jobs, weekly snapshots retained by restic forget.";
      };

      keepMonthly = lib.mkOption {
        type = lib.types.int;
        default = 24;
        description = "For restic jobs, monthly snapshots retained by restic forget.";
      };

      keepYearly = lib.mkOption {
        type = lib.types.int;
        default = 5;
        description = "For restic jobs, yearly snapshots retained by restic forget.";
      };

      maintenanceIntervalDays = lib.mkOption {
        type = lib.types.int;
        default = 7;
        description = "For restic jobs, days between automatic forget/prune and 5% repository integrity check runs.";
      };
    };
  }
)
