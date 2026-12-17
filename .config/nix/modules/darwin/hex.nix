# fleet.hex — Hex voice dictation (brew cask anomalyco/tap/hex) config.
#
# Declares fleet.hex at the darwin level (same pattern as fleet-t3s.nix)
# and manages ~/.config/hex/hex.config.ts through home-manager.
#
# Hex reads that file and hot-reloads it ~1/3s after it changes. Hex OWNS
# the other files in ~/.config/hex (hex.d.ts, AGENTS.md, tsconfig.json —
# it rewrites them itself); only the config is managed here. The source
# of truth is hex.config.ts next to this file.
#
# Three layers for fixing misheard words, cheapest to strongest:
#   - vocabulary (below, or `hex vocabulary add <term> --sounds-like <spellings>`
#     for a quick try): transcription-time; Parakeet needs Labs > Vocabulary
#     biasing on.
#     Cannot help short terms *without a spelling* — rescoring skips terms
#     under 5 letters, but an exact "sounds like" spelling resolves first
#     with no scoring and no length ratio, so `tau` with spelling `tao` works
#     (`yadm`, `ROS`, `Tuo` still need corrections below).
#   - corrections (below): `{ matched_phrase, output }` fixed swaps at
#     paste time. Whole-phrase, case-insensitive. This is the reliable
#     layer for short or very differently-spelled terms.
#   - transformations in hex.config.ts (paste-time, JS, trust prompt)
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

  # Corrections ride in Hex's own settings.json, which is NOT managed as a
  # file: it holds the local API token and dictation history next to it, and
  # Hex rewrites it on every hotkey or vocabulary change. So declare them
  # here and merge them in at activation, leaving every other key alone.
  correctionsJson = pkgs.writeText "fleet-hex-corrections.json" (builtins.toJSON cfg.corrections);
  vocabularyJson = pkgs.writeText "fleet-hex-vocabulary.json" (builtins.toJSON cfg.vocabulary);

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

  # Merge `corrections` into the Global mode's replacements: keep whatever is
  # already there, append only phrases not already present. Idempotent, so a
  # rebuild never duplicates a rule. No-op while Hex has no settings file.
  installCorrections = pkgs.writeShellScript "fleet-hex-corrections" ''
    set -eu
    settings="$HOME/Library/Application Support/hex/settings.json"
    [ -f "$settings" ] || exit 0
    ${pkgs.jq}/bin/jq --slurpfile declared ${correctionsJson} '
      .dictation_processing.default_mode.replacements = (
        (.dictation_processing.default_mode.replacements // []) as $cur
        | $cur + ($declared[0]
            | map(select(.matched_phrase as $p | $cur | any(.matched_phrase == $p) | not)))
      )
    ' "$settings" > "$settings.fleet-hex-new"
    ${pkgs.diffutils}/bin/diff -q "$settings" "$settings.fleet-hex-new" >/dev/null 2>&1 && {
      rm -f "$settings.fleet-hex-new"
      exit 0
    }
    mv "$settings.fleet-hex-new" "$settings"
  '';

  # Merge `vocabulary` into Hex's vocabulary list: append terms not already
  # present, and add any missing `sounds_like` spellings to a term that is.
  # Idempotent; entries hand-added in Hex survive. No-op without a settings file.
  installVocabulary = pkgs.writeShellScript "fleet-hex-vocabulary" ''
    set -eu
    settings="$HOME/Library/Application Support/hex/settings.json"
    [ -f "$settings" ] || exit 0
    ${pkgs.jq}/bin/jq --slurpfile declared ${vocabularyJson} '
      def norm: if type == "string" then { term: ., sounds_like: [] } else . end;
      .vocabulary = (
        (.vocabulary // []) as $cur
        | reduce $declared[0][] as $d ($cur;
            ($d.term | ascii_downcase) as $t
            | (map(norm.term | ascii_downcase) | index($t)) as $i
            | if $i == null then . + [$d]
              elif (($d.sounds_like // []) | length) == 0 then .
              else .[$i] = (
                (.[$i] | norm) as $e
                | $e
                | .sounds_like = (
                    ($e.sounds_like // [])
                    + (($d.sounds_like // [])
                        | map(select(. as $s | ($e.sounds_like // []) | index($s) | not)))
                  )
              )
              end
          )
      )
    ' "$settings" > "$settings.fleet-hex-new"
    ${pkgs.diffutils}/bin/diff -q "$settings" "$settings.fleet-hex-new" >/dev/null 2>&1 && {
      rm -f "$settings.fleet-hex-new"
      exit 0
    }
    mv "$settings.fleet-hex-new" "$settings"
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

    corrections = lib.mkOption {
      type = lib.types.listOf (
        lib.types.submodule {
          options = {
            matched_phrase = lib.mkOption {
              type = lib.types.str;
              description = "Phrase as the transcript shows it (whole-phrase, case-insensitive)";
            };
            output = lib.mkOption {
              type = lib.types.str;
              description = "What to paste instead";
            };
          };
        }
      );
      default = [ ];
      example = lib.literalExpression ''
        [
          { matched_phrase = "remind cuddle"; output = "remindctl"; }
          { matched_phrase = "yeah dum"; output = "yadm"; }
        ]
      '';
      description = ''
        Fixed swaps merged into Hex's Global dictation mode at activation.
        Appended only when the phrase is absent, so rules added by hand in
        Hex survive a rebuild.
      '';
    };

    vocabulary = lib.mkOption {
      type = lib.types.listOf (
        lib.types.submodule {
          options = {
            term = lib.mkOption {
              type = lib.types.str;
              description = "What to write instead";
            };
            sounds_like = lib.mkOption {
              type = lib.types.listOf lib.types.str;
              default = [ ];
              description = "Spellings the transcript may show instead";
            };
          };
        }
      );
      default = [ ];
      example = lib.literalExpression ''
        [
          { term = "Codex"; sounds_like = [ "codecs" ]; }
          { term = "jgoon"; sounds_like = [ "jagoon" ]; }
        ]
      '';
      description = ''
        Vocabulary terms merged into Hex's settings at activation. Missing
        terms are appended; missing spellings are added to an existing term.
        Terms added by hand in Hex survive a rebuild.
      '';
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

      # Corrections merge into Hex's settings, not a managed file.
      # A plain string: this is a darwin module, so `lib` is nixpkgs lib and
      # has no `lib.hm.dag`. Home Manager coerces a string into a DAG entry.
      home.activation.fleetHexCorrections = lib.mkIf (cfg.corrections != [ ]) ''
        run ${installCorrections}
      '';

      # Vocabulary merges into Hex's settings the same way.
      home.activation.fleetHexVocabulary = lib.mkIf (cfg.vocabulary != [ ]) ''
        run ${installVocabulary}
      '';
    };
  };
}
