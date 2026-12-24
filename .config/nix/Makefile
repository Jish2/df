FLAKE ?= $(HOME)/.config/nix

# fallback `nix run` covers first bootstraps where darwin-rebuild isn't on
# PATH yet. NIX resolves robustly: a first bootstrap can run right after
# /etc/zshrc was renamed aside for nix-darwin's /etc guard (the nix
# installer's PATH snippet lives in that file), which drops nix from new
# shells — so fall back to the multi-user daemon profile's absolute path.
NIX := $(shell command -v nix 2>/dev/null || echo /nix/var/nix/profiles/default/bin/nix)

# hostmap: this machine's name -> its flake attr. add hosts here as they
# land. this is the ONLY place
# host identity is mapped: `make here` dispatches from it, so a machine
# can only ever build its own config.
# Coder's stable workspace name identifies this persistent Linux host.
MACHINE := $(shell if [ "$$CODER_WORKSPACE_NAME" = jgoon-robox ]; then echo robox; else scutil --get LocalHostName 2>/dev/null || hostname -s; fi)
ifeq ($(MACHINE),HQ-KP2HJMHQ7R)
  INFERRED := work
else ifeq ($(MACHINE),Joshuas-Mac-mini)
  INFERRED := mini
else ifeq ($(MACHINE),Joshuas-MacBook-Pro-4)
  INFERRED := personal
else ifeq ($(MACHINE),pc)
  INFERRED := pc
else ifeq ($(MACHINE),jgoon-jgoon-box)
  INFERRED := devspace
else ifeq ($(MACHINE),devspace)
  INFERRED := devspace
else ifeq ($(MACHINE),robox)
  INFERRED := robox
else
  INFERRED := unknown
endif

# linux hosts split two ways: NIXOS_HOSTS rebuild system+user via
# nixos-rebuild (HM rides along as a NixOS module); LINUX_HOSTS (non-NixOS
# linux) get standalone home-manager only
NIXOS_HOSTS = pc
LINUX_HOSTS = devspace robox

HOST ?= $(INFERRED)
NIXFLAGS = --extra-experimental-features 'nix-command flakes'

.PHONY: plan here here-zap doctor extensions skills-machine fmt fmt-check

# dry-run: builds the darwin generation WITHOUT activating, then reports
# homebrew drift both directions. nothing changes on the machine.
# iterate until 'would be REMOVED' is empty before running here-zap.
plan:
	@if [ "$(INFERRED)" = robox ]; then \
	  $(FLAKE)/scripts/robox-apply.sh build; exit $$?; \
	fi
	@if echo ' $(LINUX_HOSTS) ' | grep -q ' $(HOST) '; then \
	  $(NIX) build $(NIXFLAGS) --no-link $(FLAKE)#homeConfigurations.$(HOST).activationPackage; \
	  echo "build ok (eval+build only, nothing activated)"; exit 0; \
	fi
	@darwin-rebuild build --flake $(FLAKE)#$(HOST) || \
	  $(NIX) run $(NIXFLAGS) nix-darwin -- build --flake $(FLAKE)#$(HOST)
	@echo "build ok (eval+build only, nothing activated)"
	@nix eval --extra-experimental-features 'nix-command flakes' --json --apply 'x: map (b: if builtins.isAttrs b then b.name else b) x' \
	  '$(FLAKE)#darwinConfigurations.$(HOST).config.homebrew.brews' | jq -r '.[]' | sed 's|.*/||' | sort -u > /tmp/plan-decl-brews
	@nix eval --extra-experimental-features 'nix-command flakes' --json --apply 'x: map (b: if builtins.isAttrs b then b.name else b) x' \
	  '$(FLAKE)#darwinConfigurations.$(HOST).config.homebrew.casks' | jq -r '.[]' | sed 's|.*/||' | sort -u > /tmp/plan-decl-casks
	@brew list --formula | sed 's|.*/||' | sort -u > /tmp/plan-inst-brews
	@brew leaves | sed 's|.*/||' | sort -u > /tmp/plan-inst-leaves
	@brew list --cask | sed 's|.*/||' | sort -u > /tmp/plan-inst-casks
	@# install side uses `brew list` (the same check `brew bundle` makes — a
	@# formula present as a dependency is not "missing"); the remove side uses
	@# leaves, because zap only takes top-level formulae. modern brew's `leaves`
	@# also lists casks, so strip the cask set out of it first.
	@comm -23 /tmp/plan-inst-leaves /tmp/plan-inst-casks > /tmp/plan-inst-leaf-brews
	@echo; echo '== will be INSTALLED (declared, missing) =='
	@comm -23 /tmp/plan-decl-brews /tmp/plan-inst-brews; comm -23 /tmp/plan-decl-casks /tmp/plan-inst-casks
	@echo '== would be REMOVED by zap (installed, undeclared) =='
	@comm -13 /tmp/plan-decl-brews /tmp/plan-inst-leaf-brews; comm -13 /tmp/plan-decl-casks /tmp/plan-inst-casks
	@echo '== ok: present and declared =='
	@comm -12 /tmp/plan-decl-brews /tmp/plan-inst-brews | wc -l | tr -d ' '; comm -12 /tmp/plan-decl-casks /tmp/plan-inst-casks | wc -l | tr -d ' '

# The formatter package is pinned by the shared flake.lock (currently
# nixfmt 1.5.0), so work, personal, mini, pc, and Coder all get the same
# version and style rather than their independently installed system nixfmt.
# Restrict to Nix files. nix fmt is a general formatter for JSON/etc., so
# listing them avoids touching generated artifacts. This repo is a flake
# inside a yadm worktree, not a plain git checkout: use the manifest, not
# git ls-files (the latter does not work here).
NIX_FILES := $(shell find . -type f -name '*.nix' -not -path './secrets/*' \
	-not -path './baseline/*' -not -path './result/*')

fmt:
	@$(NIX) fmt $(NIXFLAGS) -- $(NIX_FILES)
	@echo "Nix formatting complete (flake.lock-pinned nixfmt)"

fmt-check:
	@$(NIX) fmt $(NIXFLAGS) -- --check $(NIX_FILES)

# Expose the existing host map to standalone tools without applying a config.
skills-machine:
	@printf '%s\n' '$(INFERRED)'

# switch THIS machine to its own config, inferred from its hostname.
#
# there are deliberately no per-host switch targets (`make work` etc.):
# they applied a named host's config to whatever machine ran the command —
# `make work` while ssh'd into mini rewires mini with work's hostname,
# brew lists, and defaults. `make here` reads this machine's actual
# LocalHostName, so cross-applying is impossible by construction.
here:
	@if [ "$(INFERRED)" = unknown ]; then \
	  echo "machine '$(MACHINE)' has no flake attr mapped — add it to the host map in this Makefile"; exit 1; \
	fi
	@if echo ' $(NIXOS_HOSTS) ' | grep -q ' $(INFERRED) '; then \
	  sudo nixos-rebuild switch --flake $(FLAKE)#$(INFERRED) || sudo $(NIX) run $(NIXFLAGS) nixos-rebuild -- switch --flake $(FLAKE)#$(INFERRED); \
	elif [ "$(INFERRED)" = robox ]; then \
	  $(FLAKE)/scripts/robox-apply.sh apply; \
	elif echo ' $(LINUX_HOSTS) ' | grep -q ' $(INFERRED) '; then \
	  home-manager switch -b bak --flake $(FLAKE)#$(INFERRED) || $(NIX) run $(NIXFLAGS) home-manager -- switch -b bak --flake $(FLAKE)#$(INFERRED); \
	else \
	  sudo darwin-rebuild switch --flake $(FLAKE)#$(INFERRED) || sudo $(NIX) run $(NIXFLAGS) nix-darwin -- switch --flake $(FLAKE)#$(INFERRED); \
	fi
	@# private skills: sync after every successful switch (see modules/home/skills-sync.nix).
	@# skills-sync-run prefers ~/private-skills/loader/skills-sync over the store
	@# copy, so a loader fix in the repo takes effect without a flake bump.
	@# --optional: a missing checkout or network warns but never fails the rebuild.
	@$(HOME)/.local/bin/skills-sync-run --optional || true

# one explicit self-cleaning switch: same host config, but homebrew
# cleanup = "zap" for this activation only (the -zap flake attr). run
# `make plan` first — if anything ssh depends on (tailscale, cloudflared)
# shows under 'would be REMOVED', declare it in the host module BEFORE
# zapping, or the network path to this machine goes with it. see the
# fleet-ssh-safety skill / FLEET.md.
here-zap:
	@if [ "$(INFERRED)" = unknown ]; then \
	  echo "machine '$(MACHINE)' has no flake attr mapped — add it to the host map in this Makefile"; exit 1; \
	fi
	@if echo ' $(NIXOS_HOSTS) $(LINUX_HOSTS) ' | grep -q ' $(INFERRED) '; then \
	  echo "linux hosts have no zap variant (no brew)"; exit 1; \
	fi
	sudo darwin-rebuild switch --flake $(FLAKE)#$(INFERRED)-zap || sudo $(NIX) run $(NIXFLAGS) nix-darwin -- switch --flake $(FLAKE)#$(INFERRED)-zap

# verify the SSH-critical invariants. run before and after any switch,
# and from a fresh ssh session after switching a remote machine. zero
# sudo by design — it has to run over plain ssh without a TTY.
#
# what's load-bearing per machine:
#   mini — the always-on remote box: the nix launchd daemon
#          (org.jgoon.tailscaled, from fleet.tailscaled.enable in
#          hosts/mini) + sshd + shell init files, plus the
#          cloudflared-ssh connector daemon (ssh.jgoon.com) — the only
#          path into the fleet for boxes off the tailnet.
#   work — leaving the tailnet (Falcon); reaches mini through
#          ssh.jgoon.com, so brew cloudflared is load-bearing there.
doctor:
	@echo "== hostname =="
	@echo "attr: $(INFERRED)   LocalHostName: $(MACHINE)"
	@if [ "$(INFERRED)" = unknown ]; then \
	  echo "!! no flake attr mapped for this machine — add it to the host map (or you're on an unmapped box)"; \
	fi
	@echo "== tailscaled (the network path to remote machines) =="
	@if [ "$(INFERRED)" = mini ]; then \
	  if pgrep -x tailscaled >/dev/null 2>&1; then \
	    echo "ok: tailscaled is running"; \
	  else \
	    echo "!! tailscaled is not running — mini is unreachable over the network"; \
	  fi; \
	  if [ -f /Library/LaunchDaemons/org.jgoon.tailscaled.plist ]; then \
	    echo "ok: nix-managed tailscaled daemon plist present (org.jgoon.tailscaled)"; \
	  else \
	    echo "!! /Library/LaunchDaemons/org.jgoon.tailscaled.plist missing — the nix daemon hasn't landed yet; mini is on the legacy /Library/LaunchDaemons/com.tailscale.tailscaled.plist until the next `make here`"; \
	  fi; \
	  if grep -q 'fleet.tailscaled.enable = true' $(FLAKE)/hosts/mini/default.nix; then \
	    echo "ok: fleet.tailscaled.enable = true in hosts/mini/default.nix"; \
	  else \
	    echo "!! fleet.tailscaled.enable is not true in hosts/mini — the daemon (and mini's network path) is undeclared"; \
	  fi; \
	  if test -S /var/run/tailscaled.socket; then \
	    echo "ok: tailscaled socket present"; \
	  else \
	    echo "!! /var/run/tailscaled.socket missing — tailscale CLI can't reach the daemon"; \
	  fi; \
	else \
	  echo "n/a on this host: the nix tailscaled daemon runs on mini only (work uses the App Store variant — Falcon kills the nix one)"; \
	fi
	@echo "== cloudflared ssh tunnel (ssh.jgoon.com — the off-tailnet path to mini) =="
	@if [ "$(INFERRED)" = mini ]; then \
	  if [ -f /Library/LaunchDaemons/org.jgoon.cloudflared-ssh.plist ]; then \
	    echo "ok: nix-managed connector daemon plist present (org.jgoon.cloudflared-ssh)"; \
	  else \
	    echo "!! /Library/LaunchDaemons/org.jgoon.cloudflared-ssh.plist missing — run make here"; \
	  fi; \
	  if [ -f ~/.cloudflared/mini-ssh.token ]; then \
	    echo "ok: connector token file present"; \
	  else \
	    echo "!! ~/.cloudflared/mini-ssh.token missing — install it from terraform output (modules/darwin/cloudflared-ssh.nix)"; \
	  fi; \
	  if pgrep -f 'token-file .*mini-ssh.token' >/dev/null 2>&1; then \
	    echo "ok: connector is running"; \
	  else \
	    echo "!! connector not running — work can't reach mini (log: ~/Library/Logs/cloudflared-ssh.err.log)"; \
	  fi; \
	elif [ "$(INFERRED)" = work ]; then \
	  if [ -x /opt/homebrew/bin/cloudflared ]; then \
	    echo "ok: cloudflared present (ProxyCommand for ssh mini)"; \
	  else \
	    echo "!! /opt/homebrew/bin/cloudflared missing — ssh mini / pc can't connect"; \
	  fi; \
	else \
	  echo "n/a on this host: tailnet peers reach mini directly"; \
	fi
	@echo "== mini MCP (mini-mcp.jgoon.com — Desktop Commander for cloud agents) =="
	@if [ "$(INFERRED)" = mini ] && grep -q 'desktopCommander' $(FLAKE)/hosts/mini/default.nix; then \
	  if [ -f /Library/LaunchDaemons/org.jgoon.cloudflared-mcp.plist ]; then \
	    echo "ok: connector daemon plist present (org.jgoon.cloudflared-mcp)"; \
	  else \
	    echo "!! /Library/LaunchDaemons/org.jgoon.cloudflared-mcp.plist missing — run make here"; \
	  fi; \
	  if [ -f ~/.cloudflared/mini-mcp.token ]; then \
	    echo "ok: connector token file present"; \
	  else \
	    echo "!! ~/.cloudflared/mini-mcp.token missing — install it from terraform output (modules/darwin/desktop-commander)"; \
	  fi; \
	  if pgrep -f 'token-file .*mini-mcp.token' >/dev/null 2>&1; then \
	    echo "ok: connector is running"; \
	  else \
	    echo "!! connector not running (log: ~/Library/Logs/cloudflared-mcp.err.log)"; \
	  fi; \
	  if curl -sf --max-time 3 http://127.0.0.1:7801/healthz >/dev/null 2>&1; then \
	    echo "ok: proxy answering on 127.0.0.1:7801"; \
	  else \
	    echo "!! proxy not answering on :7801 — a LaunchAgent, so it needs jgoon logged in (log: ~/Library/Logs/mini-mcp.log)"; \
	  fi; \
	else \
	  echo "n/a on this host"; \
	fi
	@echo "== sshd (Remote Login) =="
	@if nc -z 127.0.0.1 22 2>/dev/null; then \
	  echo "ok: listening on :22"; \
	else \
	  echo "!! nothing listening on :22 — Remote Login is off (only load-bearing on machines reached over ssh, e.g. mini)"; \
	fi
	@echo "== Screen Sharing =="
	@if [ "$(INFERRED)" = mini ]; then \
	  if nc -z 127.0.0.1 5900 2>/dev/null; then \
	    echo "ok: listening on :5900"; \
	  else \
	    echo "!! nothing listening on :5900 — Screen Sharing is off (mini-screen / ssh mini-vnc can't connect)"; \
	  fi; \
	else \
	  echo "n/a on this host: only mini's Screen Sharing is declared (fleet.remoteAccess)"; \
	fi
	@echo "== shell init files (every new ssh session parses these) =="
	@for f in /etc/zshenv /etc/zshrc /etc/zprofile; do \
	  if [ -f $$f ]; then \
	    if zsh -n $$f 2>/dev/null; then echo "ok: $$f parses"; else echo "!! $$f has a syntax error — every new ssh session dies"; fi; \
	  fi; \
	done
	@echo "== ssh config (fleet aliases) =="
	@if [ -f ~/.ssh/hosts-generated.conf ]; then \
	  hosts=$$(grep -c '^Host ' ~/.ssh/hosts-generated.conf 2>/dev/null); \
	  if [ "$$hosts" -gt 0 ]; then \
	    echo "ok: fleet ssh aliases present ($$hosts peers, self excluded)"; \
	  else \
	    echo "!! ~/.ssh/hosts-generated.conf exists but has no Host blocks — run make here to regenerate"; \
	  fi; \
	else \
	  echo "note: no ~/.ssh/hosts-generated.conf yet (run make here to generate)"; \
	fi
	@echo "== disk =="
	@df -h / | tail -1 | awk '{print "root: " $$5 " used, " $$4 " available"}'
	@free=$$(df -k / | tail -1 | awk '{print $$4}'); \
	if [ "$$free" -lt 10485760 ]; then \
	  echo "!! under 10GB free on / — a switch can fill the disk and abort mid-activation"; \
	else \
	  echo "ok: over 10GB free on /"; \
	fi
	@echo "== system sleep timer (drift check for fleet.keepAwake) =="
	@# Declared per host via fleet.keepAwake.batterySleepMinutes (battery only).
	@# pmset has no nix module, so the value is set by an activation script and
	@# an imperative `pmset` afterwards sticks silently. This is the watchman.
	@if [ "$(INFERRED)" = work ]; then \
	  batt=$$(pmset -g custom 2>/dev/null | awk '/^Battery Power:/{f=1} /^AC Power:/{f=0} f&&/^ *sleep /{print $$2}'); \
	  ac=$$(pmset -g custom 2>/dev/null | awk '/^AC Power:/{f=1} f&&/^ *sleep /{print $$2}'); \
	  want=$$(grep -oE 'batterySleepMinutes *= *[0-9]+' $(FLAKE)/hosts/work/default.nix 2>/dev/null | grep -oE '[0-9]+$$'); \
	  if [ -z "$$batt" ]; then \
	    echo "!! could not read the battery sleep timer"; \
	  elif [ -z "$$want" ]; then \
	    echo "!! fleet.keepAwake.batterySleepMinutes is not declared in hosts/work — drift-settable again"; \
	  elif [ "$$batt" = "$$want" ]; then \
	    echo "ok: battery sleep $$batt min (declared $$want)"; \
	  else \
	    echo "!! battery sleep is $$batt min but $$want is declared — drifted; run make here to re-assert"; \
	  fi; \
	  if [ "$$ac" = "0" ]; then \
	    echo "ok: AC sleep 0 (intentional — the docked keep-awake profile)"; \
	  else \
	    echo "!! AC sleep is $$ac min, expected 0 — a `pmset -a sleep N` probably overwrote the docked profile"; \
	  fi; \
	  if grep -qE 'quietBatterySleep *= *true' $(FLAKE)/hosts/work/default.nix 2>/dev/null; then \
	    for key in powernap tcpkeepalive ttyskeepawake; do \
	      val=$$(pmset -g custom 2>/dev/null | awk -v k="$$key" '/^Battery Power:/{f=1} /^AC Power:/{f=0} f&&$$1==k{print $$2}'); \
	      if [ "$$val" = "0" ]; then \
	        echo "ok: battery $$key 0 (declared quietBatterySleep)"; \
	      else \
	        echo "!! battery $$key is $${val:-unknown} but quietBatterySleep expects 0 — drifted; run make here to re-assert"; \
	      fi; \
	    done; \
	  fi; \
	else \
	  echo "n/a on this host (mini is sleep 0 by design; see hosts/mini)"; \
	fi
	@echo "== skills loader (the tool that links skills into each harness) =="
	@# Two delivery paths with different clocks. Skill CONTENT is pulled at
	@# runtime from ~/private-skills origin/main, so a push lands immediately.
	@# The loader TOOL used to be only a flake input pinned in flake.lock, so it
	@# moved on `nix flake update skills` alone — and nothing prompted for that.
	@# It drifted 46 commits, pinning a loader that refreshed third-party pins
	@# only when the cache was missing (fixed upstream in skills c34d196); the
	@# symptom looked like a network timeout.
	@#
	@# modules/home/skills-sync.nix now installs ~/.local/bin/skills-sync-run,
	@# which prefers the repo loader and falls back to the store copy. So the
	@# invariant that matters is WHICH LOADER RUNS, not the pin age: a stale pin
	@# is harmless while the repo copy is what executes. The pin only warns when
	@# the store copy is genuinely in use, i.e. a machine with no clone yet.
	@if [ ! -x "$(HOME)/.local/bin/skills-sync-run" ]; then \
	  echo "!! ~/.local/bin/skills-sync-run is missing — loader shim not installed; run make here"; \
	elif [ ! -x "$(HOME)/.local/bin/skills-sync" ]; then \
	  echo "!! ~/.local/bin/skills-sync is missing — no skills will link"; \
	else \
	  repo="$(HOME)/private-skills"; \
	  pinned=$$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["nodes"]["skills"]["locked"]["rev"])' $(FLAKE)/flake.lock 2>/dev/null); \
	  origin=$$(git -C "$$repo" ls-remote origin main 2>/dev/null | awk '{print $$1}'); \
	  if [ -x "$$repo/loader/skills-sync" ]; then \
	    rev=$$(git -C "$$repo" log -1 --format=%h -- loader/skills-sync 2>/dev/null); \
	    echo "ok: running the repo loader (loader commit $${rev:-unknown}) — the flake pin is only a bootstrap fallback"; \
	    if [ -n "$$pinned" ] && [ -n "$$origin" ] && [ "$$pinned" != "$$origin" ]; then \
	      echo "note: flake.lock pins $${pinned%????????????} but origin is $${origin%????????????} — harmless while the repo loader runs; bump it when convenient"; \
	    fi; \
	  else \
	    echo "n/a no $$repo clone — the Nix-store loader executes, so the flake pin is load-bearing here"; \
	    if [ -z "$$pinned" ]; then \
	      echo "!! flake.lock has no skills input rev"; \
	    elif [ -z "$$origin" ]; then \
	      echo "n/a could not reach origin (offline?) — pinned $${pinned%????????????}"; \
	    elif [ "$$pinned" = "$$origin" ]; then \
	      echo "ok: store loader matches origin/main ($${pinned%????????????})"; \
	    else \
	      behind=$$(git -C "$$repo" rev-list --count "$$pinned..$$origin" 2>/dev/null); \
	      echo "!! store loader is $${behind:-N} commits behind origin/main ($${pinned%????????????} -> $${origin%????????????}) — run: cd $(FLAKE) && nix flake update skills && make here"; \
	    fi; \
	  fi; \
	fi
	@echo "== doctor done =="

# not wired into the mac targets for now; run manually if wanted
extensions:
	@sh vscode/install-extensions.sh
