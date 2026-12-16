# fleet.t3Backup — periodic, hot, encrypted backups of T3 Code chat state
# (~/.t3/userdata/statev2.sqlite + attachments + settings) to Google Drive
# via restic + rclone.
#
# Personal fleet only (mini, personal, pc). Disabled by default so work,
# devspace, and robox never install restic/rclone or any backup agent.
#
# Secrets stay strictly local (chmod 600, never in this public repo):
#   ~/.config/rclone/rclone.conf
#   ~/.config/t3-backup/restic-password
#   ~/.config/t3-backup/healthcheck-url   (optional)
{
  config,
  lib,
  pkgs,
  selfAttr,
  ...
}:
let
  cfg = config.fleet.t3Backup;
  home = config.home.homeDirectory;

  runtimePath = lib.makeBinPath [
    pkgs.restic
    pkgs.rclone
    pkgs.sqlite
    pkgs.coreutils
    pkgs.findutils
    pkgs.gnugrep
    pkgs.gawk
    pkgs.curl
  ];

  scriptBody =
    builtins.replaceStrings
      [
        "@defaultHost@"
        "@defaultRemote@"
        "@defaultRemotePath@"
        "@keepHourly@"
        "@keepDaily@"
        "@keepWeekly@"
        "@keepMonthly@"
        "@keepYearly@"
      ]
      [
        cfg.host
        cfg.remote
        cfg.remotePath
        (toString cfg.keepHourly)
        (toString cfg.keepDaily)
        (toString cfg.keepWeekly)
        (toString cfg.keepMonthly)
        (toString cfg.keepYearly)
      ]
      (builtins.readFile ./t3-backup.sh);

  t3BackupBin = pkgs.writeShellScriptBin "t3-backup" ''
    export PATH="${runtimePath}:$PATH"
    ${scriptBody}
  '';
in
{
  options.fleet.t3Backup = {
    enable = lib.mkEnableOption "encrypted T3 Code chat backups to Google Drive (restic + rclone)";

    host = lib.mkOption {
      type = lib.types.str;
      default = selfAttr;
      description = "Host identifier used for the per-machine restic repo path and snapshot host tag.";
    };

    remote = lib.mkOption {
      type = lib.types.str;
      default = "gdrive";
      description = "rclone remote name configured in ~/.config/rclone/rclone.conf.";
    };

    remotePath = lib.mkOption {
      type = lib.types.str;
      default = "t3-backups";
      description = "Base folder inside the rclone remote (each host backs up to <remotePath>/<host>).";
    };

    intervalHours = lib.mkOption {
      type = lib.types.int;
      default = 6;
      description = "How often (in hours) to snapshot and upload T3 chat state.";
    };

    keepHourly = lib.mkOption {
      type = lib.types.int;
      default = 24;
      description = "Hourly snapshots retained by restic forget.";
    };

    keepDaily = lib.mkOption {
      type = lib.types.int;
      default = 14;
      description = "Daily snapshots retained by restic forget.";
    };

    keepWeekly = lib.mkOption {
      type = lib.types.int;
      default = 8;
      description = "Weekly snapshots retained by restic forget.";
    };

    keepMonthly = lib.mkOption {
      type = lib.types.int;
      default = 24;
      description = "Monthly snapshots retained by restic forget.";
    };

    keepYearly = lib.mkOption {
      type = lib.types.int;
      default = 5;
      description = "Yearly snapshots retained by restic forget.";
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        home.packages = [
          t3BackupBin
          pkgs.restic
          pkgs.rclone
        ];
      }

      (lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
        # Home Manager LaunchAgent (~/Library/LaunchAgents, bootstrapped into
        # gui/<uid>), so the job runs as the user with real $HOME — never root.
        launchd.agents.t3-backup = {
          enable = true;
          config = {
            Label = "org.jgoon.t3-backup";
            ProgramArguments = [
              "${t3BackupBin}/bin/t3-backup"
              "run"
            ];
            StartInterval = cfg.intervalHours * 3600;
            Nice = 10;
            ProcessType = "Background";
            LowPriorityIO = true;
            StandardOutPath = "${home}/Library/Logs/t3-backup.log";
            StandardErrorPath = "${home}/Library/Logs/t3-backup.log";
          };
        };
      })

      (lib.mkIf pkgs.stdenv.hostPlatform.isLinux {
        systemd.user.services.t3-backup = {
          Unit = {
            Description = "t3-backup: snapshot and back up T3 Code chats to Google Drive";
            After = [ "network-online.target" ];
          };
          Service = {
            Type = "oneshot";
            ExecStart = "${t3BackupBin}/bin/t3-backup run";
            Nice = 10;
            IOSchedulingClass = "idle";
          };
        };

        systemd.user.timers.t3-backup = {
          Unit.Description = "t3-backup periodic run (every ${toString cfg.intervalHours}h)";
          Timer = {
            OnBootSec = "10min";
            OnUnitActiveSec = "${toString cfg.intervalHours}h";
            # Catch up immediately on the next Linux boot (pc dual-boots Windows).
            Persistent = true;
            RandomizedDelaySec = "5min";
          };
          Install.WantedBy = [ "timers.target" ];
        };
      })
    ]
  );
}
