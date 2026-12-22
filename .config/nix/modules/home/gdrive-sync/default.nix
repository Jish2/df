# fleet.gdriveSync — generic opt-in scheduled Google Drive syncs and encrypted
# restic backups of chosen local paths.
#
# Simple file/folder sync (rclone, default):
#   fleet.gdriveSync = {
#     enable = true;
#     jobs.hex-vocabulary = {
#       source = "$HOME/.local/share/hex/vocabulary.json";
#       destination = "hex-vocabulary/vocabulary.json";
#       intervalHours = 1;
#       beforeSync = "hex-vocab-sync snapshot";
#     };
#   };
#
# Encrypted versioned backup (restic over rclone; supports SQLite hot snapshots):
#   fleet.gdriveSync = {
#     enable = true;
#     jobs.notes = {
#       type = "restic";
#       source = "$HOME/notes";
#       destination = "backups/notes";
#     };
#   };
#
# Secrets stay strictly local (chmod 600, never in this public repo):
#   ~/.config/rclone/rclone.conf
#   ~/.config/gdrive-sync/restic-password (or job.passwordFile)
{
  config,
  lib,
  pkgs,
  selfAttr ? "local",
  user,
  ...
}:
let
  cfg = config.fleet.gdriveSync;
  home = config.home.homeDirectory;
  jobType = import ./job-type.nix { inherit lib; };

  rcloneRuntimePath = lib.makeBinPath [
    pkgs.rclone
    pkgs.coreutils
    pkgs.gnugrep
    pkgs.gawk
  ];

  resticRuntimePath = lib.makeBinPath [
    pkgs.restic
    pkgs.rclone
    pkgs.sqlite
    pkgs.coreutils
    pkgs.findutils
    pkgs.gnugrep
    pkgs.gawk
    pkgs.curl
  ];

  # Extra search paths so beforeSync hooks work under LaunchAgents / systemd
  # (whose default PATH omits homebrew and Nix profile bins).
  userEnvPath = lib.concatStringsSep ":" [
    "${home}/.local/bin"
    "${home}/.nix-profile/bin"
    "/etc/profiles/per-user/${user}/bin"
    "/run/current-system/sw/bin"
    "/opt/homebrew/bin"
  ];

  toBashArray = xs: "(" + lib.concatMapStringsSep " " lib.escapeShellArg xs + ")";

  mkJobScript =
    name: job:
    let
      cmdName = if job.commandName != null then job.commandName else "gdrive-sync-${name}";
      body =
        if job.type == "restic" then
          builtins.replaceStrings
            [
              "@jobName@"
              "@cmdName@"
              "@defaultHost@"
              "@defaultRemote@"
              "@destination@"
              "@perHost@"
              "@tag@"
              "@keepHourly@"
              "@keepDaily@"
              "@keepWeekly@"
              "@keepMonthly@"
              "@keepYearly@"
              "@maintIntervalSec@"
              "@source@"
              "@sqliteDbs@"
              "@optionalSqliteDbs@"
              "@includePaths@"
              "@excludes@"
              "@passwordFile@"
              "@healthcheckFile@"
              "@beforeSync@"
            ]
            [
              name
              cmdName
              cfg.host
              cfg.remote
              job.destination
              (if job.perHost then "1" else "0")
              (if job.tag != null then job.tag else name)
              (toString job.keepHourly)
              (toString job.keepDaily)
              (toString job.keepWeekly)
              (toString job.keepMonthly)
              (toString job.keepYearly)
              (toString (job.maintenanceIntervalDays * 86400))
              job.source
              (toBashArray job.sqlite)
              (toBashArray job.optionalSqlite)
              (toBashArray job.include)
              (toBashArray job.exclude)
              (if job.passwordFile != null then job.passwordFile else "")
              (if job.healthcheckFile != null then job.healthcheckFile else "")
              job.beforeSync
            ]
            (builtins.readFile ./restic-job.sh)
        else
          builtins.replaceStrings
            [
              "@jobName@"
              "@cmdName@"
              "@defaultHost@"
              "@defaultRemote@"
              "@mode@"
              "@source@"
              "@destination@"
              "@excludes@"
              "@beforeSync@"
            ]
            [
              name
              cmdName
              cfg.host
              cfg.remote
              job.mode
              job.source
              job.destination
              (toBashArray job.exclude)
              job.beforeSync
            ]
            (builtins.readFile ./rclone-job.sh);
      runtimePath = if job.type == "restic" then resticRuntimePath else rcloneRuntimePath;
    in
    pkgs.writeShellScriptBin "gdrive-sync-${name}" ''
      export PATH="${runtimePath}:${userEnvPath}:''${PATH:-/usr/bin:/bin}"
      ${body}
    '';

  jobScripts = lib.mapAttrs mkJobScript cfg.jobs;

  # Optional convenience command aliases (e.g. `t3-backup` -> `gdrive-sync-t3-backup`).
  aliasPackages = lib.concatLists (
    lib.mapAttrsToList (
      name: job:
      lib.optional (job.commandName != null && job.commandName != "gdrive-sync-${name}") (
        pkgs.runCommand "gdrive-sync-alias-${job.commandName}" { } ''
          mkdir -p "$out/bin"
          ln -s "${jobScripts.${name}}/bin/gdrive-sync-${name}" "$out/bin/${job.commandName}"
        ''
      )
    ) cfg.jobs
  );

  # Top-level dispatcher: `gdrive-sync list | status [job] | <job> <cmd> [args...]`
  jobListLines = lib.concatStringsSep "\n" (
    lib.mapAttrsToList (
      name: job:
      let
        dest =
          if job.type == "restic" && job.perHost then
            "${cfg.remote}:${job.destination}/${cfg.host}"
          else
            "${cfg.remote}:${job.destination}";
      in
      "printf '%-20s %-7s every %2sh  %s -> %s\\n' ${lib.escapeShellArg name} ${lib.escapeShellArg job.type} ${lib.escapeShellArg (toString job.intervalHours)} ${lib.escapeShellArg job.source} ${lib.escapeShellArg dest}"
    ) cfg.jobs
  );

  jobStatusLines = lib.concatStringsSep "\n" (
    lib.mapAttrsToList (name: _: ''
      echo "=== ${name} ==="
      "${jobScripts.${name}}/bin/gdrive-sync-${name}" status || true
      echo
    '') cfg.jobs
  );

  jobCaseArms = lib.concatStringsSep "\n" (
    lib.mapAttrsToList (name: _: ''
      ${lib.escapeShellArg name})
        shift
        exec "${jobScripts.${name}}/bin/gdrive-sync-${name}" "$@"
        ;;
    '') cfg.jobs
  );

  dispatcherBin = pkgs.writeShellScriptBin "gdrive-sync" ''
        set -euo pipefail
        case "''${1:-list}" in
          list)
            ${if cfg.jobs == { } then ''echo "No gdriveSync jobs configured."'' else jobListLines}
            ;;
          status)
            if [[ -n "''${2:-}" ]]; then
              job="$2"
              shift 2
              exec "$0" "$job" status "$@"
            fi
            ${if cfg.jobs == { } then ''echo "No gdriveSync jobs configured."'' else jobStatusLines}
            ;;
          run)
            if [[ -z "''${2:-}" ]]; then
              echo "usage: gdrive-sync run <job>" >&2
              exit 2
            fi
            job="$2"
            shift 2
            exec "$0" "$job" run "$@"
            ;;
          ${jobCaseArms}
          -h|--help|help)
            cat <<'EOF'
    Usage: gdrive-sync <command|job> [args...]

    Commands:
      list                     List configured sync/backup jobs on this machine
      status [job]             Show status for all jobs or one named job
      run <job>                Run a job now
      <job> <subcommand> ...   Forward directly to gdrive-sync-<job> (run, status, restore, init, snapshots, maintain, setup-guide)
    EOF
            ;;
          *)
            echo "gdrive-sync: unknown command or job '$1' (try 'gdrive-sync list')" >&2
            exit 2
            ;;
        esac
  '';

  hasResticJobs = lib.any (j: j.type == "restic") (lib.attrValues cfg.jobs);
in
{
  options.fleet.gdriveSync = {
    enable = lib.mkEnableOption "scheduled rclone syncs and restic backups of chosen paths to Google Drive";

    host = lib.mkOption {
      type = lib.types.str;
      default = selfAttr;
      description = "Host identifier used for per-host restic repository paths and snapshot host tags.";
    };

    remote = lib.mkOption {
      type = lib.types.str;
      default = "gdrive";
      description = "rclone remote name configured in ~/.config/rclone/rclone.conf.";
    };

    jobs = lib.mkOption {
      type = jobType;
      default = { };
      description = "Named local paths to sync or back up to the rclone remote.";
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        home.packages = [
          dispatcherBin
          pkgs.rclone
        ]
        ++ lib.optional hasResticJobs pkgs.restic
        ++ lib.attrValues jobScripts
        ++ aliasPackages;
      }

      (lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
        launchd.agents = lib.mapAttrs' (
          name: job:
          lib.nameValuePair "gdrive-sync-${name}" {
            enable = true;
            config = {
              Label = "org.jgoon.gdrive-sync-${name}";
              ProgramArguments = [
                "${jobScripts.${name}}/bin/gdrive-sync-${name}"
                "run"
              ];
              StartInterval = job.intervalHours * 3600;
              Nice = 10;
              ProcessType = "Background";
              LowPriorityIO = true;
              StandardOutPath = "${home}/Library/Logs/gdrive-sync-${name}.log";
              StandardErrorPath = "${home}/Library/Logs/gdrive-sync-${name}.log";
            };
          }
        ) cfg.jobs;
      })

      (lib.mkIf pkgs.stdenv.hostPlatform.isLinux {
        systemd.user.services = lib.mapAttrs' (
          name: job:
          lib.nameValuePair "gdrive-sync-${name}" {
            Unit = {
              Description = "gdrive-sync ${name} (${job.type}): ${job.source} -> ${cfg.remote}:${job.destination}";
              After = [ "network-online.target" ];
            };
            Service = {
              Type = "oneshot";
              ExecStart = "${jobScripts.${name}}/bin/gdrive-sync-${name} run";
              Nice = 10;
              IOSchedulingClass = "idle";
            };
          }
        ) cfg.jobs;

        systemd.user.timers = lib.mapAttrs' (
          name: job:
          lib.nameValuePair "gdrive-sync-${name}" {
            Unit.Description = "gdrive-sync ${name} periodic run (every ${toString job.intervalHours}h)";
            Timer = {
              OnBootSec = "10min";
              OnUnitActiveSec = "${toString job.intervalHours}h";
              Persistent = true;
              RandomizedDelaySec = "5min";
            };
            Install.WantedBy = [ "timers.target" ];
          }
        ) cfg.jobs;
      })
    ]
  );
}
