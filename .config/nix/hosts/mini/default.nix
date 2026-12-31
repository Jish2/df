# mini — M1 Mac Mini, always on (aarch64-darwin), server-ish profile
# package lists imported 2026-09-21 from a live pass over the machine
# (`brew tap` / `brew leaves` / `brew list --cask`), so they describe the
# status quo, including its quirks — triage comes later, with `make plan
# HOST=mini` on the machine; cleanup stays "none" until the 'would be
# REMOVED' list is empty.
{ pkgs, ... }:
{
  fleet.tailscaled.enable = true;

  # sshd at ssh.jgoon.com via Cloudflare Tunnel + Access, for boxes off the
  # tailnet (work). connector token is a hand-installed file — see the module.
  fleet.cloudflaredSsh.enable = true;

  # Remote Login + Screen Sharing kept on (one-way; see the module). ssh is
  # limited to Administrators + agent, as found on the machine.
  fleet.remoteAccess = {
    enable = true;
    sshAllowUsers = [ "agent" ];
  };

  # headless always-on box, auto-login off: run herdr from boot without a
  # login session (LaunchDaemon as the user), not a LaunchAgent.
  fleet.herdr = {
    enable = true;
    daemon = true;
  };

  # idle T3 Claude threads get /compact before their prompt cache
  # expires (FLEET.md "Auto-compact").
  fleet.autoCompact.enable = true;

  # mediaanalysisd leaks ~1.5 GB/hour here when it gets stuck (see the module).
  fleet.mediaCachePrune.enable = true;

  # Drop generations older than 30 days. Without this every switch is kept
  # forever and garbage collection frees almost nothing.
  nix.gc = {
    automatic = true;
    interval = {
      Weekday = 0;
      Hour = 4;
      Minute = 0;
    };
    options = "--delete-older-than 30d";
  };

  # Hub mac-control service + its Cloudflare tunnel (LaunchAgents
  # com.jgoon.hub-mac-control{,-tunnel}). Runs from a hand-made clone with
  # a hand-installed .env and Keychain items — see the module.
  fleet.hubMacControl.enable = true;

  # Scheduled Google Drive backups/syncs (generic fleet.gdriveSync module).
  # T3 Code chat state uses the shared restic+SQLite job definition.
  fleet.gdriveSync = {
    enable = true;
    jobs.t3-backup = import ../../modules/home/gdrive-sync/jobs/t3-backup.nix;
  };

  # Karabiner-Elements config generated from karabiner-config.ts.
  fleet.karabiner.enable = true;

  # Desktop Commander MCP for cloud agents at mini-mcp.jgoon.com (Access
  # service tokens per agent; see the module). The audience is the terraform
  # output mini_mcp_access_audience — public, it's in every Access JWT.
  fleet.desktopCommander = {
    enable = true;
    accessAudience = "ab7f06e2f7b5d9e5c66462e595f3f4198e6bb42e5dba72f3b2bbc1fed2dc3fee";
  };

  # Healthchecks.io emails when one of these stops working (see the module
  # for the keys it needs).
  fleet.serviceChecks = {
    enable = true;
    host = "mini";
    checks = {
      mac-control = {
        kind = "http";
        url = "http://127.0.0.1:3737/";
      };
      mac-control-tunnel = {
        kind = "tunnel";
        label = "com.jgoon.hub-mac-control-tunnel";
      };
      t3code = {
        kind = "http";
        url = "http://127.0.0.1:3773/";
      };
      mcp = {
        kind = "http";
        url = "http://127.0.0.1:7801/healthz";
      };
      imsg = {
        kind = "command";
        argv = [
          "/opt/homebrew/bin/imsg"
          "chats"
          "--limit"
          "1"
        ];
      };
      disk.kind = "disk";
    };
  };

  networking.hostName = "Joshuas-Mac-mini";
  networking.localHostName = "Joshuas-Mac-mini";
  networking.computerName = "Joshua’s Mac mini"; # (curly apostrophe, as shipped)

  # always-on server power settings (nix-darwin has no pmset module):
  # never sleeps, wakes for network, restarts after power loss.
  # displaysleep 10, not 0 (changed 2026-12-17, same as personal): the 0
  # was copied from the machine's hand-set state with no recorded reason,
  # and nothing here needs the panel on (mac-control never touches the
  # screen, BlueBubbles needs the Mac awake and logged in, not the display,
  # Screen Sharing wakes it). With 0 the GPU redrew the lock screen around
  # the clock: WindowServer + loginwindow ≈ 45% of a core at idle.
  # (postActivation, not a custom attr: nix-darwin only runs its fixed
  # activation script list — system.activationScripts.<name> entries are
  # silently never executed)
  system.activationScripts.postActivation.text = ''
    pmset -a sleep 0 displaysleep 10 disksleep 0 standby 0 powernap 1 womp 1 autorestart 1
  '';

  # extra nix-side CLI tools beyond modules/darwin/common.nix
  environment.systemPackages = with pkgs; [
    htop # keep an eye on the load averages this box racks up
  ];

  homebrew = {
    taps = [
      "aserto-dev/tap"
      "derailed/k9s"
      "hashicorp/tap"
      "hidetatz/tap"
      "laishulu/homebrew"
      "nikolaeu/numi"
      "opcr-io/tap"
      "oven-sh/bun"
      "steipete/tap"
      "teamookla/speedtest"
      "xcodesorg/made"
    ];

    brews = [
      # --- k8s / infra -------------------------------------------------------
      "argocd"
      "helm"
      "krew"
      "cloudflared" # several tunnels run as com.jgoon.cloudflared.* launchagents
      "grpcurl"
      # --- languages / toolchains -------------------------------------------
      "go"
      "php"
      "pyenv"
      "pnpm"
      "rustup"
      "swift" # non-xcode swift toolchain — verify it's still wanted
      "swiftformat"
      "uv"
      "volta"
      "xcbeautify"
      "xcode-build-server"
      "cocoapods"
      "zig@0.15"
      # --- cli ---------------------------------------------------------------
      "act"
      "ffmpeg"
      "fzf"
      "gh"
      "git"
      "git-delta"
      "git-lfs"
      "just"
      "lazygit"
      "markdownlint-cli"
      "mas"
      "neovim"
      "pandoc"
      "pure"
      "ripgrep"
      "tmux"
      "wget"
      "yadm"
      "yarn"
      "yq"
      "zoxide"
      "zsh-autosuggestions"
      "zsh-syntax-highlighting"
      # --- home-infra / mini-specific ----------------------------------------
      "gcalcli"
      "steipete/tap/imsg" # pairs with the BlueBubbles install
      "steipete/tap/remindctl" # Apple Reminders CLI, used over mini-mcp
      # --- services ----------------------------------------------------------
      # installed but stopped since 2026-12-23: nothing uses it. Data stays in
      # /opt/homebrew/var/postgresql@14; `brew services start` brings it back.
      "postgresql@14"
      # tailscaled is the NIX launchd daemon (fleet.tailscaled.enable =
      # true above; LaunchDaemon org.jgoon.tailscaled) — ssh access to this
      # box depends on it. the brew formula is the CLI only: never let brew
      # services start/stop a second, conflicting daemon, and never uninstall
      # it (a zap that removes it loses the CLI too).
      "tailscale"
      # --- tap formulae -------------------------------------------------------
      # topaz and policy moved formula→cask upstream (GoReleaser casks, the
      # old formulae were deleted from their taps) — declared in casks
      # below, same as work
    ];

    casks = [
      # --- terminals / editors ----------------------------------------------
      "iterm2"
      "cursor"
      "visual-studio-code"
      "codex"
      "claude-code" # CLI; mini+pc only — brew cask floats current
      # `agy` — T3 Code's Antigravity provider (Google AI Pro), same as
      # personal: brew owns the version, the wrapper disables `agy update`.
      "antigravity-cli"
      # vercel moved from brews to casks: homebrew removed the core formula
      # (formulae.brew.sh/api/formula/vercel.json is 404) and it's cask-only now
      "vercel"
      # GUI client of T3's own background service (com.t3tools.t3code.service
      # on :3773 — FLEET.md "T3 Code server"). Leave Local environment off in
      # Nightly so it does not spawn a second server on :3774. The service is
      # the source of truth; Limits/Keychain is not a reason to run a
      # GUI-owned server.
      "t3-code@nightly"
      "xcodes-app"
      # --- window management / ui utils --------------------------------------
      "rectangle"
      "alt-tab"
      "alfred"
      # caffeine: installed but NOT a login item since 2026-12-17. It only
      # held the display awake (see the pmset comment above).
      "caffeine"
      "hiddenbar"
      "homerow"
      "itsycal"
      "karabiner-elements"
      "numi"
      "shottr"
      # --- apps ---------------------------------------------------------------
      "aldente"
      "asset-catalog-tinkerer"
      "beekeeper-studio"
      # docker-desktop: NOT started at login since 2026-12-17 (nothing runs on
      # it here any more). Docker's AutoStart is false, its login item is gone
      # and com.jgoon.docker.plist is renamed .plist.disabled; agents that need
      # it run `open -a Docker` themselves.
      "docker-desktop"
      "dotnet-sdk"
      "figma"
      "git-credential-manager"
      "google-drive" # backup target (5TB plan)
      "obsidian"
      "postman"
      "session-manager-plugin"
      "spotify"
      # --- tap casks (moved formula→cask upstream) -----------------------------
      # topaz & policy: DROPPED — both casks (aserto-dev/tap/topaz and
      # opcr-io/tap/policy) have invalid upstream `zap` stanzas (wrong number
      # of arguments), so every `brew bundle` that parses them fails and
      # aborts before HM activation. Restore once fixed upstream; plain
      # `make here` never removes already-installed binaries.
      # "aserto-dev/tap/topaz"
      # "opcr-io/tap/policy"
    ];
  };

  # GUI apps installed OUTSIDE brew (don't declare, don't delete):
  #   BlueBubbles.app — iMessage relay, self-updates
  #   Hermes.app      — ai.hermes.gateway launchagent, stopped 2026-12-17
  #                     (.plist.disabled; rename back + bootstrap to revive)
  #   CuaDriver.app   — c/ua computer-use driver
  #   Xcode-16.2.0.app / Xcode-26.6.0.app — versioned, via Xcodes
  #
  # custom services NOT nix-managed yet (~/Library/LaunchAgents); porting any
  # of these into nix (Home Manager launchd.agents for user agents) is a
  # deliberate per-service job:
  #   com.jgoon.cloudflared.{agent-device,webhooks*}  tunnels
  #     (the ssh tunnel is the exception: nix daemon org.jgoon.cloudflared-ssh)
  #   (com.jgoon.hub-mac-control{,-tunnel} are nix-managed now:
  #    fleet.hubMacControl, modules/darwin/hub-mac-control.nix)
  #   com.jgoon.agent-device.{proxy,proxy-watchdog}
  #   com.jgoon.openpoker-test-sim
  #   com.jgoon.tmux
  #   com.bluebubbles.server
  #
  # retired 2026-12-17 (after mini's watchdog panic from memory exhaustion):
  #   Sure (~/docker-apps/sure): compose down, volumes kept;
  #     com.jgoon.cloudflared.sure is .plist.disabled
  #   headscale: moved to AWS long ago; its cloudflared connector and files
  #     are in ~/.cloudflared/retired-20261217 (the tunnel object is still in
  #     the Cloudflare account, unrouted)
  #   find-your-aesthetic and the t3code-custom-frontend dev server moved to
  #     personal (see hosts/personal); mini's plists are .plist.disabled, its
  #     old checkouts, DB volumes and ~/fya-backups stay as a fallback
  #
  # NOT nix-managed by design: com.t3tools.t3code.service (T3 Code). T3
  # writes and rewrites that plist itself on every update — see FLEET.md
  # "T3 Code server".
  #
  # import verified on the machine (`make plan HOST=mini`, 2026-09-23):
  # 49 brews + 25 casks declared = installed. first-switch deltas accepted:
  # the shared tools.nix manifest installs (btop, eza, fd, mosh, sqlfluff,
  # watch), topaz/policy arrive as casks (upstream deleted the formulae —
  # the stale formula copies stay until an explicit cleanup), and the
  # hand-curated defaults apply per fleet policy.
  #
  # self-cleaning stays opt-in per switch: `make here-zap` runs this host
  # with cleanup = "zap" for one activation — plain `make here` never
  # removes anything.
  #
  # post-switch triage mirrors work: pure + zsh-autosuggestions/
  # zsh-syntax-highlighting are declared as brews (status quo) while
  # nix-darwin also provides them via /etc wiring — drop the brew copies
  # once the nix versions are confirmed, and uninstall the stale
  # topaz/policy formulae.
}
