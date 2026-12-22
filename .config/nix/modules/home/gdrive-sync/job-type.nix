# Shared option type for fleet.gdriveSync jobs (used by both the Home Manager
# module and its nix-darwin bridge).
{ lib }:
lib.types.attrsOf (
  lib.types.submodule {
    options = {
      source = lib.mkOption {
        type = lib.types.str;
        description = "Local file or directory path. Shell expansion such as $HOME is allowed.";
      };

      destination = lib.mkOption {
        type = lib.types.str;
        description = "Path inside the rclone remote. For a file, the full destination file path; for a directory, the destination folder.";
      };

      mode = lib.mkOption {
        type = lib.types.enum [
          "copy"
          "sync"
        ];
        default = "copy";
        description = "Directory sync mode: copy adds/updates without deleting remote extras; sync mirrors and deletes remote extras. Files always use copyto.";
      };

      intervalHours = lib.mkOption {
        type = lib.types.int;
        default = 6;
        description = "How often to run the sync, in whole hours.";
      };

      beforeSync = lib.mkOption {
        type = lib.types.str;
        default = "";
        description = "Optional shell command to run before syncing; it must succeed.";
      };
    };
  }
)
