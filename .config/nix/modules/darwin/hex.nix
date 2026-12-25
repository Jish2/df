# fleet.hex — Hex voice dictation (brew cask anomalyco/tap/hex) config.
#
# Declares fleet.hex at the darwin level (same pattern as fleet-herdr.nix)
# and manages ~/.config/hex/hex.config.ts through home-manager.
#
# Hex reads that file and hot-reloads it ~1/3s after it changes. Hex OWNS
# the other files in ~/.config/hex (hex.d.ts, AGENTS.md, tsconfig.json —
# it rewrites them itself); only the config is managed here. The source
# of truth is hex.config.ts next to this file.
#
# Vocabulary and corrections are managed inside Hex itself (UI / `hex
# vocabulary` / CLI) rather than declared here. The vocabulary is snapshotted
# to ~/.config/hex/vocabulary.json with `hex-vocab-sync export`.
#
# Validate after editing: `hex commands check` (loads it as Hex does), or
# `npx -y -p typescript tsc` in ~/.config/hex.
{
  config,
  user,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.fleet.hex;

  # Hex canonicalizes this path and refuses any config that resolves outside
  # ~/.config/hex ("only files inside the config folder can be imported"),
  # and BOTH home.file `source` and `text` deploy a symlink into /nix/store.
  # Hex would realpath it, reject it, and silently keep its last good config.
  # So copy a real file in at activation instead of linking one.
  installHexConfig = pkgs.writeShellScript "fleet-hex-config" ''
    set -eu
    src=${cfg.configFile}
    dest="$HOME/.config/hex/hex.config.ts"
    mkdir -p "$HOME/.config/hex"
    # `install -m 0644`, not `cp`: the store source is 0444, and cp would
    # either create a read-only file (so the NEXT content change fails on
    # cp's open-for-write) or preserve a stale mode. Set it explicitly.
    #
    # An earlier generation may have left a store symlink here (home.file did
    # exactly that). Replace it with a real file unconditionally — Hex rejects
    # the symlink even when its content is identical, and install would
    # otherwise write through it into the read-only store and fail.
    if [ -L "$dest" ]; then
      rm -f "$dest"
      ${pkgs.coreutils}/bin/install -m 0644 "$src" "$dest"
      exit 0
    fi
    # A real file with unchanged content: leave it, and Hex's reload, alone.
    if [ -f "$dest" ] && ${pkgs.diffutils}/bin/diff -q "$src" "$dest" >/dev/null 2>&1; then
      exit 0
    fi
    ${pkgs.coreutils}/bin/install -m 0644 "$src" "$dest"
  '';
in
{
  options.fleet.hex = {
    enable = lib.mkEnableOption "Hex voice dictation transformations config";

    configFile = lib.mkOption {
      type = lib.types.path;
      default = ./hex.config.ts;
      description = "hex.config.ts source to install into ~/.config/hex";
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${user} = {
      # hex CLI on PATH (brew installs the app but not the binary; the CLI
      # talks to the running app over its owner-only local API)
      home.packages = [
        (pkgs.writeShellScriptBin "hex" ''
          exec /Applications/Hex.app/Contents/MacOS/hex "$@"
        '')
      ];

      # Hex watches the folder and reloads on change. Not home.file: see
      # installHexConfig — Hex rejects a config symlinked out of its folder.
      home.activation.fleetHexConfig = "run ${installHexConfig}";
    };
  };
}
