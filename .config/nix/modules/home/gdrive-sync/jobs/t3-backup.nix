# Shared fleet.gdriveSync job definition for T3 Code chat state
# (~/.t3/userdata/statev2.sqlite + attachments + settings) backed up to
# Google Drive via restic + rclone.
#
# Usage in a host module:
#   fleet.gdriveSync = {
#     enable = true;
#     jobs.t3-backup = import ../../modules/home/gdrive-sync/jobs/t3-backup.nix;
#   };
{
  type = "restic";
  source = "$HOME/.t3/userdata";
  destination = "t3-backups";
  perHost = true;
  intervalHours = 6;
  tag = "t3-chats";
  commandName = "t3-backup";

  sqlite = [ "statev2.sqlite" ];
  optionalSqlite = [ "state.sqlite" ];
  include = [
    "attachments"
    "themes"
    "settings.json"
    "client-settings.json"
    "keybindings.json"
    "desktop-settings.json"
    "environment-id"
    "connection-catalog.json"
  ];

  # Keep the existing local secret paths on personal, mini, and pc.
  passwordFile = "$HOME/.config/t3-backup/restic-password";
  healthcheckFile = "$HOME/.config/t3-backup/healthcheck-url";

  keepHourly = 24;
  keepDaily = 14;
  keepWeekly = 8;
  keepMonthly = 24;
  keepYearly = 5;
}
