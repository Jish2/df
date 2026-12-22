# fleet.gdriveSync (darwin bridge) — exposes fleet.gdriveSync at the
# nix-darwin host level so hosts/<name>/default.nix can opt in with
# `fleet.gdriveSync = { enable = true; jobs.<name> = ...; }` while Home Manager
# owns the scripts and LaunchAgents (running as the user in gui/<uid>).
{
  config,
  user,
  lib,
  ...
}:
let
  cfg = config.fleet.gdriveSync;
  jobType = import ../home/gdrive-sync/job-type.nix { inherit lib; };
in
{
  options.fleet.gdriveSync = {
    enable = lib.mkEnableOption "scheduled rclone syncs and restic backups of chosen paths to Google Drive";

    host = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Optional host identifier override (defaults to the flake host name).";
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

  config = lib.mkIf cfg.enable {
    home-manager.users.${user}.fleet.gdriveSync = {
      enable = true;
      inherit (cfg) remote jobs;
    }
    // lib.optionalAttrs (cfg.host != null) {
      inherit (cfg) host;
    };
  };
}
