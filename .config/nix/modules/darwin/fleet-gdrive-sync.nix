# fleet.gdriveSync (darwin bridge) — exposes fleet.gdriveSync at the
# nix-darwin host level so hosts/<name>/default.nix can opt in with
# `fleet.gdriveSync = { enable = true; jobs... = ...; }` while Home Manager
# owns the scripts and LaunchAgents.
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

  config = lib.mkIf cfg.enable {
    home-manager.users.${user}.fleet.gdriveSync = {
      enable = true;
      inherit (cfg) remote jobs;
    };
  };
}
