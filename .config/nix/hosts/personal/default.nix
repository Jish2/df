# personal — MBP M3 Pro (aarch64-darwin), macOS 15, repurposed as an
# always-on house server that stays a laptop: it can be unplugged, so the
# power profile differs from mini's (see the pmset block below).
#
# package lists imported 2026-12-03 from a read-only pass over the machine
# (`brew leaves` for formulae, `brew bundle dump` for taps/casks), so they
# describe the status quo, like mini's — triage comes later, with
# `make plan` on the machine; cleanup stays "none" until the 'would be
# REMOVED' list is empty.
{ pkgs, ... }:
{
  # nix-owned tailscaled daemon (org.jgoon.tailscaled), same as mini — never
  # the brew service. !! FIRST SWITCH: this box currently runs the BREW daemon
  # (/Library/LaunchDaemons/homebrew.mxcl.tailscale.plist) with its node
  # state at /Library/Tailscale/tailscaled.state, while the nix daemon reads
  # /var/lib/tailscale/tailscaled.state. Retire the brew daemon and copy the
  # state across AT THE MACHINE before `make here` (steps in the onboarding
  # PR), or two daemons fight over /var/run/tailscaled.socket and the nix
  # one comes up unjoined (lost 100.64.0.5).
  fleet.tailscaled.enable = true;

  # Remote Login + Screen Sharing kept on (one-way; see the module), same as
  # mini: as a house server this box is reached over ssh / Screen Sharing.
  # No sshAllowUsers: the box has no `agent` user; jgoon is already in
  # com.apple.access_ssh as an admin.
  fleet.remoteAccess.enable = true;

  # LaunchAgent, not mini's `daemon = true`: FileVault is on, so after a
  # reboot nothing runs until someone unlocks the disk at the console —
  # which logs jgoon in and starts the agent. A boot-time daemon buys nothing.
  fleet.herdr.enable = true;

  # Scheduled Google Drive backups/syncs (generic fleet.gdriveSync module).
  # T3 Code chat state uses the shared restic+SQLite job definition.
  fleet.gdriveSync = {
    enable = true;
    jobs.t3-backup = import ../../modules/home/gdrive-sync/jobs/t3-backup.nix;
  };

  # idle T3 Claude threads get /compact before their prompt cache
  # expires (FLEET.md Auto-compact docs).
  fleet.autoCompact.enable = true;

  # The Samsung TV app's backend: resolver :8788, telemetry :8789, always on
  # (modules/darwin/tv-resolver.nix). This box is home and awake, so the TV
  # app is built against its LAN address.
  fleet.tvResolver.enable = true;

  # A second Hub Mac control instance (the first stays on mini, with
  # BlueBubbles). This one only forwards Hub's personal search to the search
  # server on this box (127.0.0.1:3738): its .env sets
  # MAC_CONTROL_ROUTES=personal-search. Own tunnel and Workers VPC service
  # (hub-mac-control-personal, terraform envs/cloudflare/mac-control-vpc.tf).
  # Same hand-installed prerequisites as mini's — see the module.
  fleet.hubMacControl.enable = true;

  # The persistent Hub agent (Jish2/hub agent/, modules/darwin/hub-agent.nix):
  # one pi-durable chat that answers Hub's chat page. This box is the one
  # that is always on and has the user's Calendar, Reminders and Notes.
  # Needs the clone, token and model login first (docs/runbooks/hub-agent.md
  # in the hub repo); without them the job just retries.
  fleet.hubAgent.enable = true;

  # Healthchecks.io emails when one of these stops working. The long grace
  # is for travel and sleep: this box can be off for a day without news.
  fleet.serviceChecks = {
    enable = true;
    host = "macbook";
    checks = builtins.mapAttrs (_: check: check // { graceSeconds = 24 * 3600; }) {
      mac-control = {
        kind = "http";
        url = "http://127.0.0.1:3737/";
      };
      mac-control-tunnel = {
        kind = "tunnel";
        label = "com.jgoon.hub-mac-control-tunnel";
      };
      personal-search = {
        kind = "http";
        url = "http://127.0.0.1:3738/healthz";
      };
      # It has no port, so read the logs: running, and the last word on its
      # connection to Hub is "connected" (a revoked token leaves it running).
      # Errors go to agent.err.log; lines start with an ISO time, so they sort.
      hub-agent = {
        kind = "command";
        argv = [
          "/bin/sh"
          "-c"
          ''
            launchctl print "gui/$(id -u)/com.jgoon.hub-agent" | grep -q "state = running" &&
              grep -hE "hub: (connect|reconnect|token|replaced|Hub revoked)" "$HOME"/Library/Logs/hub-agent/agent.{out,err}.log |
              sort | tail -1 | grep -q "hub: connected"
          ''
        ];
      };
    };
  };

  # caffeinate -s: never sleep on AC (lid closed included). Unlike mini this
  # box can be unplugged, and -s is a no-op on battery — so the battery timer
  # MUST be declared, or an open, unplugged laptop runs flat (the module's
  # docblock: work drained to 1% three times in 14h). 5 min matches the
  # value hand-set on 2026-12-03 (`pmset -b sleep 5`).
  fleet.keepAwake = {
    enable = true;
    batterySleepMinutes = 5;
  };

  networking.hostName = "Joshuas-MacBook-Pro-4";
  networking.localHostName = "Joshuas-MacBook-Pro-4";
  networking.computerName = "Joshua’s MacBook Pro"; # (curly apostrophe, as shipped)

  # server power settings on AC only (nix-darwin has no pmset module).
  # matches the profile hand-applied 2026-12-03: on AC never sleeps, wakes
  # for network, keeps TCP alive; the display may still sleep.
  # Deliberately NOT mini's `pmset -a sleep 0 ...` and no `disablesleep`:
  # either would apply on battery too, and this laptop can be unplugged —
  # it would run until it dies at 1%, then come back at the FileVault
  # screen, unreachable. Battery keeps `sleep 5` (fleet.keepAwake above)
  # and `displaysleep 2`.
  # (postActivation, not a custom attr: nix-darwin only runs its fixed
  # activation script list. types.lines, so this appends to keepAwake's and
  # remoteAccess's lines rather than replacing them.)
  system.activationScripts.postActivation.text = ''
    pmset -c sleep 0 disksleep 0 displaysleep 10 womp 1 powernap 1 tcpkeepalive 1
    pmset -b displaysleep 2
  '';

  # gcloud CLI, so Google Cloud setup doesn't need the browser console.
  environment.systemPackages = [ pkgs.google-cloud-sdk ];

  homebrew = {
    taps = [
      # homebrew/services omitted: merged into brew itself (mini/work too)
      "anomalyco/tap"
      "ariga/tap"
      "aserto-dev/tap"
      "codecrafters-io/tap"
      "derailed/k9s"
      "hashicorp/tap"
      "hidetatz/tap"
      "nikitabobko/tap"
      "nikolaeu/numi"
      "opcr-io/tap"
      "osx-cross/arm"
      "osx-cross/avr"
      "oven-sh/bun"
      "pinecone-io/tap"
      "qmk/qmk"
      "supabase/tap"
      "teamookla/speedtest"
    ];

    # `brew leaves`, minus what modules/tools.nix already declares for every
    # mac (neovim fzf ripgrep zoxide yq gh git git-delta tmux yadm
    # kubernetes-cli awscli wget). dependencies the dump also listed
    # (jpeg-xl, openssl@3, boost, glib, harfbuzz, libraqm, erlang) stay
    # installed as deps and aren't declared.
    brews = [
      # --- k8s / infra -------------------------------------------------------
      "argocd"
      "helm"
      "krew"
      "minikube"
      "cloudflared"
      "grpcurl"
      # --- languages / toolchains -------------------------------------------
      "go"
      "php"
      "pyenv"
      "nvm"
      "volta"
      "pnpm"
      "yarn"
      "uv"
      "deno"
      "elixir"
      "gleam"
      "cmake"
      "catch2"
      "protobuf"
      "pillow"
      "cocoapods"
      "fastlane"
      "swift-format"
      "swiftformat"
      "xcbeautify"
      "xcode-build-server"
      "watchman"
      # --- cli ---------------------------------------------------------------
      "act"
      "ffmpeg"
      "git-lfs"
      "graphviz"
      "latexindent"
      "markdownlint-cli"
      "pandoc"
      "pure"
      "zsh-autosuggestions"
      "zsh-syntax-highlighting"
      "spotifyd"
      # --- services (running today under brew services) -----------------------
      {
        name = "postgresql@14";
        restart_service = "changed";
      }
      {
        name = "redis";
        restart_service = "changed";
      }
      # tailscale: not declared — fleet.tailscaled (nix) provides both the
      # daemon and the CLI. a brew copy shadows the nix CLI on PATH and
      # warns about a client/daemon version mismatch.
      # --- tap formulae -------------------------------------------------------
      "anomalyco/tap/opencode"
      # topaz + policy: not declared — see the note at the end of casks.
    ];

    # tokens as `brew bundle dump` reports them: Cursor installed as the
    # `cursor` cask is now `grok-build-app` upstream, `docker` is
    # `docker-desktop`.
    casks = [
      # --- terminals / editors ----------------------------------------------
      "iterm2"
      "visual-studio-code"
      "grok-build-app" # Cursor
      # agent CLIs + Xcode manager, as on mini: this box runs T3 agent threads
      # and simulator work (installed ahead of the first switch, 2026-12-03).
      # no `codex` cask: T3 Code runs its own managed Codex here. every brew
      # upgrade re-quarantines the cask, and the Gatekeeper prompt hangs T3's
      # headless launch (openai/codex#5787).
      "claude-code"
      # `agy` — T3 Code's Antigravity provider (Google AI Pro). the cask's
      # command wrapper pins AGY_CLI_DISABLE_AUTO_UPDATE, so brew owns the
      # version and `agy update` stays out of it.
      "antigravity-cli"
      "xcodes-app"
      # --- window management / ui utils --------------------------------------
      "nikitabobko/tap/aerospace"
      "rectangle"
      "alt-tab"
      "alfred"
      "caffeine"
      "hiddenbar"
      "homerow"
      "shortcat"
      "itsycal"
      "karabiner-elements"
      "numi"
      "shottr"
      # --- laptop / hardware --------------------------------------------------
      "aldente" # charge limit — matters on a laptop left plugged in 24/7
      "monitorcontrol" # external display brightness/volume
      "qmk-toolbox" # keyboard firmware flashing
      "handy" # speech to text
      # --- apps ---------------------------------------------------------------
      "asset-catalog-tinkerer"
      "beekeeper-studio"
      "docker-desktop"
      "dotnet-sdk"
      "git-credential-manager"
      "google-drive" # backup target (5TB plan)
      "mactex"
      "obsidian"
      "postman"
      "spotify"
      # --- tap casks (moved formula→cask upstream) -----------------------------
      # topaz + policy: NOT declared on personal. both are still installed
      # here as the OLD formulae (/opt/homebrew/bin/{topaz,policy}); plain
      # switches never remove them. upstream moved both to casks (mini/work
      # list them as casks), but:
      #   - the formula names no longer resolve ("No available formula"),
      #     which failed brew bundle twice on the first switch;
      #   - aserto-dev/tap's current topaz cask fails to load ("invalid
      #     'zap' stanza") — mini/work will hit this once their tap updates;
      #   - a cask install would collide with the formula's bin symlink.
      # to adopt the casks: `brew uninstall topaz policy`, then add
      # "aserto-dev/tap/topaz" (once fixed upstream) and "opcr-io/tap/policy".
    ];
  };

  # GUI apps installed OUTSIDE brew (in /Applications, not casks — don't
  # declare, don't delete): Android Studio, Anki, AppCleaner, BambuStudio,
  # ChatGPT, Claude, Copilot, Google Chrome, Hotspot Shield, MediaMate,
  # Microsoft Remote Desktop, MiKTeX Console, MongoDB Compass, OBS, Okta
  # Verify, Proxyman, Roblox, SF Symbols, Spark, Structured, TypeWhisper,
  # Vial, Xcode, plus Apple's iWork/iLife apps.
  #
  # custom services NOT nix-managed (~/Library/LaunchAgents), moved here from
  # mini 2026-12-17:
  #   find-your-aesthetic (aesthetic.jgoon.com), from ~/github/find-your-aesthetic
  #   with a hand-made .env: com.jgoon.fya.ml (starts Docker + the pgvector db,
  #   then fya-ml on :8008) and com.jgoon.fya.web (Nitro on :3000), wrappers in
  #   ~/.local/share/fya; tunnel com.jgoon.cloudflared.aesthetic (token file
  #   ~/.cloudflared/aesthetic.token, terraform envs/cloudflare); hourly
  #   crontab entry runs scripts/live/backup.sh into ~/fya-backups.
  #   (The t3code-custom-frontend dev server came too, then was stopped:
  #   com.jgoon.t3code-custom-frontend.plist.disabled.)
  #
  #   Hub personal search (Jish2/hub personal-search/, hub machine = this box
  #   since 2026-12-17), installed by its own scripts from the dedicated clone
  #   ~/.local/share/hub-personal-search: com.jgoon.personal-search-transfer
  #   (every 15 min, archives ~/.claude and ~/.codex sessions into
  #   ~/PersonalArchive), com.jgoon.personal-search-index (every 5 min, writes
  #   ~/.local/share/personal-search/index.db) and
  #   com.jgoon.personal-search-server (127.0.0.1:3738, key in the Keychain
  #   item hub-personal-search-key). mini and pc only send to it.
}
