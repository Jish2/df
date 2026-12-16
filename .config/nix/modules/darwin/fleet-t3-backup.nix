# fleet.t3Backup (darwin bridge) — exposes fleet.t3Backup at the nix-darwin
# host level so hosts/{mini,personal}/default.nix can enable it the same way
# as fleet.t3s / fleet.autoCompact while Home Manager owns the LaunchAgent
# (running as the user in gui/<uid>, never as root).
{
  config,
  lib,
  user,
  ...
}:
let
  cfg = config.fleet.t3Backup;
in
{
  options.fleet.t3Backup = {
    enable = lib.mkEnableOption "encrypted T3 Code chat backups to Google Drive (restic + rclone)";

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
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${user}.fleet.t3Backup = {
      enable = true;
      inherit (cfg) remote remotePath intervalHours;
    };
  };
}
