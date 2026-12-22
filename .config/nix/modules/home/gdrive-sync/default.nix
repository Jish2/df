# fleet.gdriveSync — opt-in scheduled rclone syncs of chosen local paths to
# Google Drive (or any configured rclone remote).
#
# Enable per host and declare jobs by name:
#   fleet.gdriveSync = {
#     enable = true;
#     jobs.hex-vocabulary = {
#       source = "$HOME/.local/share/hex/vocabulary.json";
#       destination = "hex-vocabulary/vocabulary.json";
#       intervalHours = 1;
#       beforeSync = "hex-vocab-sync snapshot"; # optional
#     };
#   };
#
# The rclone remote lives in the machine-local, untracked
# ~/.config/rclone/rclone.conf (never put its token in this repo).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.fleet.gdriveSync;
  home = config.home.homeDirectory;
  jobType = import ./job-type.nix { inherit lib; };
  runtimePath = lib.makeBinPath [
    pkgs.rclone
    pkgs.coreutils
  ];

  mkJobScript =
    name: job:
    pkgs.writeShellScriptBin "gdrive-sync-${name}" ''
      set -euo pipefail
      export PATH="${runtimePath}:${home}/.local/bin:$PATH"
      log() { printf '[%s] [gdrive-sync:${name}] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"; }

      ${job.beforeSync}

      src="${job.source}"
      if [ ! -e "$src" ]; then
        log "source not found: $src" >&2
        exit 1
      fi
      dest="${cfg.remote}:${job.destination}"
      if [ -d "$src" ]; then
        rclone ${job.mode} --create-empty-src-dirs "$src" "$dest"
      else
        rclone copyto "$src" "$dest"
      fi
      log "synced $src -> $dest"
    '';

  jobScripts = lib.mapAttrs mkJobScript cfg.jobs;
in
{
  options.fleet.gdriveSync = {
    enable = lib.mkEnableOption "scheduled rclone syncs of chosen paths to Google Drive";

    remote = lib.mkOption {
      type = lib.types.str;
      default = "gdrive";
      description = "rclone remote name configured in ~/.config/rclone/rclone.conf.";
    };

    jobs = lib.mkOption {
      type = jobType;
      default = { };
      description = "Named local paths to sync to the rclone remote.";
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        home.packages = [ pkgs.rclone ] ++ lib.attrValues jobScripts;
      }

      (lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
        launchd.agents = lib.mapAttrs' (
          name: job:
          lib.nameValuePair "gdrive-sync-${name}" {
            enable = true;
            config = {
              Label = "org.jgoon.gdrive-sync-${name}";
              ProgramArguments = [ "${jobScripts.${name}}/bin/gdrive-sync-${name}" ];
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
              Description = "gdrive-sync ${name}: ${job.source} -> ${cfg.remote}:${job.destination}";
              After = [ "network-online.target" ];
            };
            Service = {
              Type = "oneshot";
              ExecStart = "${jobScripts.${name}}/bin/gdrive-sync-${name}";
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
