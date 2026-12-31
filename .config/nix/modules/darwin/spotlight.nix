# Keep Spotlight's metadata index available for app launchers without letting
# it continuously recrawl dependency stores, builds, and agent worktrees.
#
# Alfred's Default Results use the same metadata index as Spotlight. App
# bundles in /Applications and ~/Applications stay indexed; only the paths
# below disappear from Spotlight, Finder search, and Alfred file search.
{
  config,
  lib,
  pkgs,
  user,
  ...
}:
let
  cfg = config.fleet.spotlight;
  privacyScript = pkgs.writeText "fleet-spotlight-privacy.py" (
    builtins.readFile ./spotlight-privacy.py
  );
  pathsFile = pkgs.writeText "fleet-spotlight-exclusions" (
    lib.concatMapStrings (path: path + "\n") cfg.exclusions
  );
  home = "/Users/${user}";
  stateFile = "${home}/Library/Application Support/Fleet/Spotlight/managed-exclusions";
in
{
  options.fleet.spotlight = {
    enable = lib.mkEnableOption "Spotlight indexing with developer-file exclusions";

    exclusions = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        # Repos and worktrees, including agent-created worktrees.
        "~/github"
        "~/.t3"

        # Package stores, build outputs, VMs, and generated developer data.
        "~/Library/Caches"
        "~/Library/Developer"
        "~/go/pkg"
        "~/.cache"
        "~/.cargo"
        "~/.rustup"
        "~/.gradle"
        "~/.m2"
        "~/.npm"
        "~/.pnpm-store"
        "~/Library/pnpm"
        "~/.bun"
        "~/.deno"
        "~/.nvm"
        "~/.pyenv"
        "~/.rbenv"
        "~/.cocoapods"
        "~/.conda"
        "~/.anaconda"
        "~/.docker"
        "~/.orbstack"
        "~/.colima"
        "~/.lima"
        "~/Library/Containers/com.docker.docker"
        "~/.mozbuild"

        # Agent transcripts, checkpoints, caches, and editor workspaces.
        "~/.agents"
        "~/.claude"
        "~/.codex"
        "~/.gemini"
        "~/.copilot"
        "~/.cursor"
        "~/.grok"
        "~/.grokbot"
        "~/.tau"
        "~/.local/share/opencode"
        "~/Library/Application Support/Claude"
        "~/Library/Application Support/Codex"
        "~/Library/Application Support/Cursor"

        # Nix is mounted nobrowse anyway. These are per-user Search Privacy
        # entries, not filesystem markers, and affect only this user account.
        "/nix"
        "/opt/homebrew"
      ];
      description = ''
        Paths to exclude from this user's Spotlight Search Privacy list.
        ~/ is expanded to the primary user's home. Missing directories and
        leaf symlinks are skipped; existing manual exclusions are preserved.
      '';
    };
  };

  config = {
    # postActivation is a fixed nix-darwin hook and runs as root. Arbitrary
    # activationScripts attributes are silently ignored. Search Privacy, on
    # the other hand, is per-user, so make the CoreServices calls as `user`.
    # A timeout and warning keep unavailable sessions/APIs from aborting a
    # remote switch. Index only / and Data (not every mounted volume), and
    # only after the exclusions are applied, never as a full-disk fallback.
    system.activationScripts.postActivation.text =
      lib.optionalString cfg.enable ''
        spotlight_uid="$(/usr/bin/id -u -- ${user})"
        if ! /usr/bin/perl -e 'alarm 90; exec @ARGV' -- \
          /bin/launchctl asuser "$spotlight_uid" /usr/bin/sudo --user=${user} -- \
          ${pkgs.python3}/bin/python3 ${privacyScript} \
            --home ${home} --state "${stateFile}" --paths-file ${pathsFile}; then
          echo "warning: Spotlight Search Privacy exclusions failed; indexing was not enabled" >&2
        else
          /usr/bin/mdutil -i on /
          /usr/bin/mdutil -i on /System/Volumes/Data
        fi
        unset spotlight_uid
      ''
      + lib.optionalString (!cfg.enable) ''
        # mini is a headless server and explicitly opts out below; it has no
        # Alfred launcher that needs a current app metadata index.
        /usr/bin/mdutil -a -i off
      '';
  };
}
