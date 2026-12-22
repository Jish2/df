# pc — NixOS (x86_64-linux), dual-boots Windows for gaming.
# this file stays host-local HM additions; the system half lives in
# ./configuration.nix + ./hardware-configuration.nix.
{
  inputs,
  pkgs,
  lib,
  ...
}:
{
  # Scheduled Google Drive backups/syncs (generic fleet.gdriveSync module;
  # systemd user timer with Persistent=true catches up after Windows boots).
  fleet.gdriveSync = {
    enable = true;
    jobs.t3-backup = import ../../modules/home/gdrive-sync/jobs/t3-backup.nix;
  };

  # CLI env comes from modules/tools.nix (nix column) via the hm-linux shared
  # module; host-local additions go below.
  home.packages = with pkgs; [
    # make — the fleet Makefile (`make here`) is the only switch path, and
    # NixOS's minimal install doesn't ship gnumake
    gnumake
    # skills-sync loader (github.com/Jish2/skills) is a python3 script
    python3
    # herdr — from the pinned herdrdev flake input, so CLI and server come
    # from one closure and pc's herdr is reproducible from this repo
    # (replacing the manual `nix profile install` that a rebuilt pc lost).
    # darwin boxes keep brew — see hosts/work brews + FLEET.md.
    inputs.herdr.packages.${pkgs.system}.herdr
    # coding-agent CLIs. claude-code is on mini+pc only (darwin uses the
    # brew cask so it floats current; work/personal/devspace stay without
    # it). codex + cursor-cli (ships `cursor-agent`) are pc-only for now.
    # claude-code and cursor-cli are unfree — allowUnfree is set in
    # configuration.nix.
    claude-code
    codex
    cursor-cli
    # node — T3 Code's Antigravity provider needs it on PATH for sign-in
    # ("Antigravity sign-in requires Node.js"); macs get it from brew.
    nodejs
    # `grok` — xAI's Grok Build coding agent (unfree). not `grok-cli`, an
    # unrelated third-party tool that ships the same command name.
    grok-build
    # `agy` — T3 Code's Antigravity provider (Google AI Pro), as on mini and
    # personal. wrapped so AGY_CLI_DISABLE_AUTO_UPDATE is set however it is
    # launched (T3's service doesn't read shell env): nix owns the version,
    # matching the brew cask's wrapper on the macs.
    (symlinkJoin {
      name = "antigravity-cli-wrapped";
      paths = [ antigravity-cli ];
      nativeBuildInputs = [ makeWrapper ];
      postBuild = ''
        wrapProgram $out/bin/agy --set AGY_CLI_DISABLE_AUTO_UPDATE 1
      '';
      meta.mainProgram = "agy";
    })
  ];

  # herdr server as a boot-persistent user service. shape mirrors hosts/
  # devspace (herdr is the fleet multiplexer — the only surface an agent
  # can drive and the human can attach to). resolution order below puts
  # ~/.local/bin first — a deliberate escape hatch: `herdr update` on pc
  # installs the self-updating binary there and the service follows it
  # without a rebuild — with the HM package as the reproducible floor.
  # linger (configuration.nix) runs the user manager at boot; NixOS has
  # no home-mount race, so no wait wrapper.
  systemd.user.services.herdr-server = {
    Unit.Description = "herdr: headless session server (persistent panes for pc)";
    Service = {
      Type = "simple";
      ExecStart = "${pkgs.writeShellScript "herdr-server-start" ''
        home="$1"
        H=""
        # resolution order: self-updating install first (escape hatch
        # — `herdr update` works without a rebuild), then the HM-managed
        # package (the reproducible floor), then the legacy manual nix
        # profile (removed at rollout; kept for the transition switch).
        for c in \
          "$home/.local/bin/herdr" \
          "/etc/profiles/per-user/jgoon/bin/herdr" \
          "$home/.nix-profile/bin/herdr"; do
          [ -x "$c" ] && H="$c" && break
        done
        if [ -z "$H" ]; then
          echo "herdr-server: no herdr binary found" >&2
          exit 1
        fi
        # wait out any pre-service server (TUI-opened or hand-started
        # before this service existed), then take over — a second
        # instance would just crash-loop on the busy socket
        while "$H" status 2>/dev/null | grep -q 'status: running'; do
          sleep 30
        done
        exec "$H" server
      ''} %h";
      Restart = "on-failure";
      RestartSec = 15;
      StartLimitIntervalSec = 0;
    };
    Install.WantedBy = [ "default.target" ];
  };
}
