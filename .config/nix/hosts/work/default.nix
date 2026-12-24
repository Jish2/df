# work — MBP M4 Max (aarch64-darwin)
# package lists imported from `brew bundle dump` on 2026-01; see the PR
# description for the kept/dropped triage.
{
  pkgs,
  lib,
  user,
  ...
}:
{
  # Hex voice dictation (fleet transform config module). The cask itself stays
  # in the homebrew list below — brew lists are a single option, so they cannot
  # be split across files.
  imports = [ ./hex.nix ];

  # Corporate EDR (CrowdStrike Falcon) SIGKILLs the nix-built tailscaled's
  # ifconfig child at router.Up (argv matching) — the daemon crash-loops and
  # can never establish the tunnel. The App Store network-extension variant
  # is Falcon-allowed and keeps this box on the tailnet; do not enable the
  # nix daemon here until that changes.
  fleet.tailscaled.enable = lib.mkForce false;

  fleet.herdr.enable = true;

  # Docked at the desk, keep the box awake (lid closed included) while on AC
  # power so the phone / tailnet / T3 environment stay reachable. No-op on
  # battery — the laptop still sleeps normally in a bag.
  fleet.keepAwake.enable = true;

  # ...but `-s` alone is AC-only, and nothing else here bounded the battery
  # timer, so it had drifted to `sleep 0` (never) with no config asserting it.
  # Lid open + unplugged then meant 14h awake at ~15%/hr, three times to 1%
  # (2026-11-22/23). 10 min is macOS's laptop default and restores the
  # assumed invariant: on battery this machine sleeps when nothing is asking
  # it not to.
  fleet.keepAwake.batterySleepMinutes = 10;

  # Stop overnight DarkWake churn on battery (`powernap 0`, `tcpkeepalive 0`,
  # `ttyskeepawake 0` — battery only; AC stays 1 for docked remote access).
  # Stock macOS defaults woke this laptop 1,057 times across 7 days (12h 07m
  # awake during sleep; 167 DarkWakes / 106m awake in a single 17h overnight
  # session, ~75% Wi-Fi/BT TCP keepalive + ~22% RTC Power Nap, with Falcon/
  # Kolide/GlobalProtect spinning up on every wake). Trade-off: while asleep
  # AND unplugged, remote SSH/Tailscale/T3 Connect won't wake this box and
  # Wi-Fi takes ~1-3s to reconnect on lid open.
  fleet.keepAwake.quietBatterySleep = true;

  # keep this machine's t3s sidecar fresh (search surface for agents; see
  # common/t3-history skill). user confirmed work machines: this laptop + devspace.
  fleet.t3s.enable = true;

  # Scheduled Google Drive syncs (generic fleet.gdriveSync module). Refresh
  # Hex's vocabulary snapshot from the running app, then upload it hourly.
  fleet.gdriveSync = {
    enable = true;
    jobs.hex-vocabulary = {
      source = "$HOME/.local/share/hex/vocabulary.json";
      destination = "hex-vocabulary/vocabulary.json";
      intervalHours = 1;
      beforeSync = "hex-vocab-sync snapshot";
    };
  };

  # Karabiner-Elements config generated from karabiner-config.ts (see the
  # module: the GUI is no longer an authoring surface).
  fleet.karabiner.enable = true;

  networking.hostName = "HQ-KP2HJMHQ7R";
  networking.localHostName = "HQ-KP2HJMHQ7R";
  networking.computerName = "HQ-KP2HJMHQ7R";

  # set the default browser (bundle id com.jgoon.satori; the defaultbrowser
  # cli wants the lowercased last component, i.e. "satori")
  system.activationScripts.postActivation.text = ''
    defaultbrowser satori 2>/dev/null || true # no-op on macs without satori yet
  '';

  # actual dock contents (`defaults read com.apple.dock persistent-apps`).
  # note: this makes the dock fully declarative — drag a new app in and the
  # next rebuild removes it again.
  system.defaults.dock.persistent-apps = [
    "/Applications/Satori.app"
    "/Applications/Slack.app"
    # artifact of the t3-code@nightly cask (casks list below)
    "/Applications/T3 Code (Nightly).app"
    "/System/Applications/System Settings.app"
  ];

  # ported from the brew bundle go:/cargo: directives
  environment.systemPackages = with pkgs; [
    gopls
    go-tools # honnef.co/go/tools, provides staticcheck
    delve
    protoc-gen-go
    protoc-gen-go-grpc
    cargo-audit
    cargo-nextest

    # t3load: build the latest T3 Code custom frontend (Jish2/t3code-custom-frontend)
    # for the desktop app's View → Use Custom Frontend, which watches apps/web/dist.
    # main is force-pushed on every rebase, hence reset --hard: never edit that clone.
    # `vp env on pnpm` matters here: this box's volta pnpm is too old and skips the
    # repo's patches, which breaks the build.
    (writeShellApplication {
      name = "t3load";
      text = ''
        cd "$HOME/github/t3code-custom-frontend"
        git fetch origin
        git reset --hard origin/main
        vp env on pnpm
        vp i
        cd apps/web
        vp build
      '';
    })
  ];

  # nix-darwin's set-environment (/etc/zshenv) replaces PATH wholesale, so
  # non-interactive zsh — e.g. the corp git wrapper (#safe-git-push) — loses
  # brew and /opt/rbx. Append them back for every zsh; login shells still get
  # the full PATH from ~/.zprofile.
  programs.zsh.shellInit = ''
    export PATH="$PATH:/opt/homebrew/bin:/opt/rbx/infosec/safe-git-push"
  '';

  # Must be visible to a LOGIN SHELL, not just launchd: the desktop app probes
  # `zsh -ilc` with a fixed allowlist that includes this name. nix-darwin's
  # environment.variables land in /etc/static/set-environment, which
  # /etc/zshenv sources for every zsh — same path LIBSQLITE already takes.
  environment.variables.T3CODE_TELEMETRY_ENABLED = "false";

  homebrew = {
    taps = [
      "anomalyco/tap"
      "ankitpokhrel/jira-cli"
      "ardia-browser/tap" # Ardia nightly (see casks below)
      "eurfelux/tap" # lyrisland (menu-bar Spotify lyrics)
      "ariga/tap"
      "aserto-dev/tap"
      "cloudflare/cloudflare"
      "laishulu/homebrew"
      "opcr-io/tap"
      "steipete/tap"
      "thaw-app/tap" # thaw@2 (menu-bar manager; was jordanbaird-ice)
      "vanchonlee/tap"
    ];

    brews = [
      # --- k8s / infra -------------------------------------------------------
      "argocd"
      "helm"
      "krew"
      "popeye"
      "cloudflared"
      "grpcurl"
      # --- languages / toolchains -------------------------------------------
      "go"
      "php"
      "pyenv"
      "uv"
      "volta"
      "zig"
      "zig@0.15"
      "swiftformat"
      "xcbeautify"
      "xcode-build-server"
      "cocoapods"
      # --- cli ---------------------------------------------------------------
      "act"
      "atlas"
      "ffmpeg"
      "git-filter-repo"
      "git-lfs"
      "gnu-tar"
      "googleworkspace-cli"
      "herdr"
      "jira-cli"
      "lcov"
      "markdownlint-cli"
      # EarPods karabiner scripts (earpods-lib.sh) hardcode both of these
      # absolute paths — karabiner.json binds them to the USB-C center button
      "nowplaying-cli"
      "switchaudio-osx"
      # pi fetch_content needs this + ffmpeg for YouTube transcripts/frames
      "yt-dlp"
      "md-tui"
      "pandoc"
      "pipx"
      "sshpass"
      "terminal-notifier"
      "tree-sitter-cli"
      # --- services ----------------------------------------------------------
      {
        name = "ollama";
        restart_service = "changed";
      }
      {
        name = "postgresql@14";
        restart_service = "changed";
      }
      "container"
      # --- tap formulae -------------------------------------------------------
      # topaz and policy moved formula→cask upstream (GoReleaser casks);
      # declared in casks below
      # tart: NOT declared via brew — the cirruslabs tap formula is broken on
      # modern brew; capture-baseline.sh installs the signed release binary
      # to ~/.local/bin as a workaround
      "steipete/tap/remindctl"
      {
        name = "tfenv";
        link = false;
      }
    ];

    casks = [
      # --- terminals / editors ----------------------------------------------
      "iterm2"
      "cursor"
      "visual-studio-code"
      "datagrip"
      # vercel moved from brews to casks: homebrew removed the core formula
      # (formulae.brew.sh/api/formula/vercel.json is 404) and it's cask-only now
      "vercel"
      # --- window management / ui utils --------------------------------------
      "rectangle"
      "alt-tab"
      # jordanbaird-ice -> thaw-app/tap/thaw@2 (2026-12): Ice upstream is dead
      # (last release 2024-10, 2 commits in all of 2025). Thaw is the GPL
      # continuation of the same codebase. On macOS 26 use the thaw@2 cask;
      # plain "thaw" is Thaw 3 and requires macOS 27. Settings were imported
      # from Ice's prefs; NewItemsSection=visible so new icons land in Visible.
      "thaw-app/tap/thaw@2"
      "hiddenbar"
      "homerow"
      "karabiner-elements"
      "monitorcontrol"
      "itsycal"
      # LinearMouse: per-device pointer/scroll config (~/.config/linearmouse);
      # not running right now but config + cask are live-declared, keep it
      "linearmouse"
      # menu-bar lyrics for Spotify, in active use (last run 2026-10-21)
      "eurfelux/tap/lyrisland"
      # --- k8s / cloud --------------------------------------------------------
      "docker-desktop"
      "gcloud-cli"
      "headlamp"
      "session-manager-plugin"
      "vanchonlee/tap/krust"
      # --- tap casks (moved formula→cask upstream) -----------------------------
      # topaz: DROPPED — aserto-dev/tap's cask has an invalid zap stanza
      # (`zap :not_required`, wrong number of arguments), so every `brew bundle`
      # that parses it fails and the whole switch aborts before activation.
      # Still broken upstream as of v0.33.30 (tap HEAD bf490a0). Restore once
      # fixed; the binary is already installed, so plain `make here` is unaffected.
      # "aserto-dev/tap/topaz"
      # policy: DROPPED for the same reason — opcr-io/tap's cask has an invalid
      # `zap :not_required` stanza (tap HEAD 25bb3c2, "Brew cask update for
      # policy version v0.4.6"), so every `brew bundle` that parses it fails and
      # the whole switch aborts before activation. Restore once fixed; the
      # binary is already installed, so plain `make here` is unaffected.
      # "opcr-io/tap/policy"
      # --- apps ---------------------------------------------------------------
      "anomalyco/tap/hex" # local voice dictation, hold-Option push-to-talk
      "1password-cli"
      "t3-code@nightly"
      "aldente"
      "alfred"
      "asset-catalog-tinkerer"
      "beekeeper-studio"
      "chromium"
      # nightly: 0.2.53 adds Switch to existing tabs (absent from stable 0.2.52);
      # move back to stable `ardia` once 0.2.53+ ships
      "ardia-browser/tap/ardia@nightly"
      "daisydisk"
      "dotnet-sdk"
      "git-credential-manager"
      "github"
      "handy"
      "mactex"
      "numi"
      "obsidian"
      "postman"
      "postman-cli"
      "shottr"
      "skills-manager"
      "spotify"
      "temurin"
      "temurin@17"
    ];
  };

  # self-cleaning stays opt-in per switch: `make work-zap` runs this host
  # with homebrew.onActivation.cleanup = "zap" for one activation (see
  # flake.nix); plain `make work` never removes anything.

  # not ported (imperative package managers, left as-is for now):
  #   krew plugins: modify-secret, resource-capacity, view-utilization
  #   npm globals:  corepack, pi-acp (volta/corepack manage these)
  #   go tools:     bbolt, boltdbweb — dropped, etcd debugging relics
  #
  # dropped brew formulae that were in the old Brewfile but are no longer
  # installed: acli, coder, k9s, kubecolor, nomad, terraform, vault, bun,
  # numi-cli, speedtest
  #
  # Persistent Coder TCP tunnel to Robox's T3 Code server (127.0.0.1:13773 ->
  # robox:3773) so this laptop's T3 Code peer-links to Robox over loopback
  # without Tailscale or T3 Connect. Home Manager LaunchAgent (gui/<uid>), not
  # nix-darwin's, so it runs in the login session with this user's Coder config.
  home-manager.users.${user}.launchd.agents.robox-t3-tunnel = {
    enable = true;
    config = {
      Label = "com.jgoon.robox-t3-tunnel";
      ProgramArguments = [
        "/Users/${user}/.local/bin/coder"
        "--global-config"
        "/Users/${user}/Library/Application Support/coderv2"
        "port-forward"
        "--disable-autostart"
        "--tcp"
        "127.0.0.1:13773:3773"
        "jgoon-robox"
      ];
      RunAtLoad = true;
      KeepAlive = true;
      LimitLoadToSessionType = "Aqua";
      ProcessType = "Background";
      ThrottleInterval = 30;
      StandardOutPath = "/Users/${user}/Library/Logs/robox-t3-tunnel.log";
      StandardErrorPath = "/Users/${user}/Library/Logs/robox-t3-tunnel.log";
    };
  };
}
