# Fleet

One flake, six machines, one router. **nix + home-manager own all config
routing; yadm is retired once the port completes.** Per-machine differences are
module imports in the flake, not filename tricks.

| attr | machine | os | arch | nix role | hostname | user |
|---|---|---|---|---|---|---|
| `work` | MBP M4 Max | macOS 26 | aarch64-darwin | nix-darwin + HM | `HQ-KP2HJMHQ7R` | `jgoon` |
| `personal` | MBP M3 Pro (always-on house server, still a laptop) | macOS 15 | aarch64-darwin | nix-darwin + HM | `Joshuas-MacBook-Pro-4` | `jgoon` |
| `mini` | M1 Mac Mini (always on) | macOS 26.6 | aarch64-darwin | nix-darwin + HM, server profile | `Joshuas-Mac-mini` | `jgoon` |
| `pc` | desktop, dual-boots Windows (gaming) | NixOS 26.05 | x86_64-linux | NixOS + HM (folded in) | `pc` | `jgoon` |
| `devspace` | Coder VM (linux-vm-secure) | Ubuntu 24.04 | x86_64-linux | HM standalone | `jgoon-jgoon-box` | `coder` |
| `robox` | persistent Coder workspace (linux-onprem-secure-lr-testing) | Ubuntu 24.04 | x86_64-linux | HM standalone | dynamic IP; CODER_WORKSPACE_NAME=`jgoon-robox` | `coder` |

## Compute routing (which machine does what work)

| need | machine | why |
|---|---|---|
| heavy CPU-bound compute (5-min deadline, compiles, data crunch) | work (M4 Max) | ~2x single-thread, ~2.5x multi-thread vs pc's 3800X; ~546 GB/s mem bandwidth; delegation overhead would eat the gap |
| CUDA / NVIDIA GPU work, NVENC encode | pc (3800X, 16 GB, RTX 3070 Ti) | only CUDA box in the fleet |
| sustained overnight / long unattended jobs, GitHub runner | pc | desktop thermals; spares the laptop |
| light always-on services, iOS builds, simulators, BlueBubbles/Messages, mac-control | mini | headless, survives laptop sleep/network loss. Only an M1 with 8 GB: no model servers, embeddings, benchmarks or other memory-hungry jobs (see "mini's memory ceiling" below) |
| always-on services that need memory or a GPU-ish Mac (ML/embedding servers, databases, personal data search, find-your-aesthetic) | personal | 36 GB M3 Pro, always on at home; reachable at the console if it ever needs a hand |
| always-on personal services (e.g. a persistent agent) | personal (MBP M3 Pro) or mini | personal is a laptop but stays on at the apartment 24/7 — never assume it sleeps or travels; only `work` is the mobile laptop |
| Cloudflare Terraform (`~/github/terraform`, `envs/cloudflare`) | personal or mini | both have `~/.config/terraform-cloudflare/credentials.env` (mode 600), which `scripts/terraform-cloudflare` reads. The login Keychain is locked to agents and ssh, so never ask the user for these credentials; see that repo's `docs/cloudflare-r2-backend.md#credentials` |

Approx benchmarks (Geekbench 6): M4 Max ~4000 single / ~26k multi; 3800X ~1850 single / ~10k multi.

### mini's memory ceiling

mini kernel-panicked on 2026-12-17 (watchdog timeout after 50 days up): an
agent's sqlite-vec / embedding-model benchmark (5+ GB) on top of Docker
(Sure, find-your-aesthetic), the Hermes gateway and a Vite dev server ran it
out of memory and swap with the disk 97% full. With FileVault on it then sat
at the unlock screen, so tailnet, ssh and T3 were all down until someone
logged in at the console. Afterwards: Sure and Hermes stopped; Docker
Desktop no longer starts at login; find-your-aesthetic moved to personal;
the custom-frontend dev server stopped (build it locally); the dead
headscale tunnel retired. Agent threads still run on both mini and personal.
Idle, mini sits around 1.5-2.5 GB of app memory; one agent thread with a
preview browser and a dev server adds ~1.5 GB. Keep it that light.

Decisions:

- **No second router.** yadm alternates (`##o.Darwin,h.HOST`) become host
  modules; yadm's checkout-to-`~` becomes HM symlinks from the nix store.
- **`.zshrc` stays yadm-owned, permanently** (decided 2026-09-30, after the
  linux plugin work): it must remain a plain editable file because tools
  append to it (`pyenv init`, etc.) — installers can't append to a store
  symlink and won't learn a `.zshrc.local` escape hatch. Nix provides
  (packages ship via HM), dotfiles compose (`.zshrc` sources them). The
  plugin mechanism in `.zshrc` (NIX_PROFILES walk, guarded, in-tree) IS the
  end state for linux boxes — not a bridge to a `programs.zsh` port. See
  "Migration from yadm" for what that means for the waves.
- The repo lives in yadm's store (`~/.local/share/yadm/repo.git`), checked
  out over `~`. No second working copy: see "Layout" below.
- **`pc` is folded in**: its system config now lives in the flake
  (`nixosConfigurations.pc`, hosts/pc/configuration.nix) — the out-of-band
  `/etc/nixos` era ended with the fold. HM rides along as a NixOS module,
  so `sudo nixos-rebuild switch --flake ~/.config/nix#pc` does system+user
  in one shot, same shape as the macs. The box's `/etc/nixos` was emptied
  deliberately (2026-09-30): bare `sudo nixos-rebuild switch` now fails
  loudly instead of silently building the stale pre-fold config. Rollback
  is generations (`nixos-rebuild switch --rollback`); gen 10 is the last
  pre-fold generation.
- Flake attrs are stable role names (`work`, `personal`, ...), not hostnames.

## Private agent skills

Skills are consolidated in the private repo `github.com/Jish2/skills` and
loaded by `skills-sync`, which Home Manager installs from the flake's
`skills` input (`modules/home/skills-sync.nix`) and runs on every
`make here` activation. The loader clones the repo into `~/private-skills`,
refreshes pinned third-party sources (`third-party.yaml`: mattpocock,
pstack, cursor/plugins, ayghri/i-have-adhd, herdrdev/herdr) into
`~/.local/share/skills/third-party/`, and links the resolved skills into
every harness's discovery directory (`~/.agents/skills`,
`~/.tau/agent/skills`, `~/.cursor/skills`, `~/.codex/skills`,
`~/.claude/skills`).

Skills follow the agentskills.io spec (SKILL.md with name + description,
validatable with `npx skills-ref validate`). Routing is centralized in
the repo's `routing.yaml` — a complete manifest: own skills are
declared individually; third-party sources are declared as buckets
(one entry covers all their skills; individual entries override).
`machines` uses named groups like `fleet` (explicit role lists at
the top of the file) or explicit roles; `agents` expands to
pi/cursor/codex/claude; tau is covered via ~/.agents/skills and has
no separate target. A new machine role does not auto-inherit
anything until it is added to its group or an entry. All owned skills live
in `common/`; there are no per-machine directories. A local `common/`
copy with the same folder name shadows a vendored third-party skill, and
routing applies by name to both.

Run `skills-sync` for a manual sync, or `skills-sync --offline` to relink
from local checkouts without network. Existing entries in a discovery
directory that the loader does not own (rbx-skills org snapshots, other
managers, real directories) are left untouched and win over links.

Skill content stays outside the Nix store: the flake input pins only the
loader script, and the checkout lives in `~/private-skills`. The
`.gitignore` excludes all skill discovery directories and loader state.
The old `github.rbx.com/jgoon/skills` repo is superseded by `Jish2/skills`.

## Layering

- **nix-darwin** (macs): system packages, homebrew, `system.defaults`, fonts.
- **home-manager** (all 6): `~` files, shell config, user packages. On macs as a
  nix-darwin module (one command rebuilds system + user); on linux standalone.
- **hosts/\<attr\>/** = the routing. Each host composes shared modules plus its
  own overrides — this is what replaces yadm alternates.

## Layout

**One checkout, and it is live.** `~/` IS a yadm worktree, so `~/.config/nix`
is the real, live flake; `~/.config/nix/FLEET.md` and everything else resolve
there.

There used to be a second clone at `~/github/df` "for repo work". It was
removed (2026-11-19): it drifted 26 commits behind while holding one unpushed
commit, it silently accumulated a stale pre-move copy of the karabiner
generator, and a `git fetch` there rewrote `origin/main` to a 26-commit-old
position — which looks exactly like a force-pushed remote. There is nothing a
second checkout can do here that `yadm` cannot. Do not recreate it; if you
want a scratch copy, use `git clone` somewhere disposable and delete it.

`~/.config/karabiner` is the exception: `karabiner.json` is generated
(`fleet.karabiner`) and gitignored, so the only tracked thing there is
`scripts/`. Edit the generator, not the JSON.

Consequences worth internalising before editing anything under `.config/`:

- **`make here` builds from `~/.config/nix`** — the live worktree, which is
  the only copy. Anything you edit there is what ships.
- **Check before committing, not after.** `stat -f %i FILE1 FILE2` on macs,
  `stat -c %i` on linux (or `ls -i`, portable): same inode means one file,
  different inodes mean two independent copies that both need the change.
- `yadm status` / `yadm diff` / `yadm log` are the whole story; there is no
  second tree to reconcile against.

Flake lives at `.config/nix/` during the yadm transition (yadm already
delivers it to `~/.config/nix` on every machine, linux included). Flatten to
the repo root once yadm is retired; commands below assume that final shape.

```
.config/nix/
├── flake.nix
├── hosts/{work,personal,mini,pc,devspace,robox}/default.nix   # per-host routing
├── modules/
│   ├── darwin/common.nix        # system pkgs, defaults, activation scripts
│   └── home/{common,darwin,linux}.nix
├── vscode/
└── Makefile                     # make here | plan | doctor | skills-machine
```

## Tailnet (headscale)

One join mechanism everywhere: the **tailnet-join wizard**
(`~/.agents/skills/tailnet-join/`, shipped to every box by yadm). It
handles every variant — App Store app, standalone pkg, brew formula,
NixOS system CLI — mints a fresh 30d reusable pre-auth key over SSM
(never written to disk, never displayed), runs `tailscale up
--login-server https://headscale.jgoon.com --accept-dns=false`, and
verifies the node on the control plane. Join state persists on disk, so
it runs exactly once per box.

What nix still owns: the aws cli on every box (`tools.nix`) so the
wizard can mint locally; the tailscale daemon/CLI themselves are
bootstrapped however each host gets them (cask, App Store, brew, NixOS
system — the wizard probes all variants). pc (NixOS, folded into the flake
since the system-config fold) gets the same wizard; its config
deliberately does NOT adopt `services.tailscale.authKeyFile` —
that would be a second join mechanism.

Private facts (control-plane instance ID) live in
`~/.config/nix/secrets/` (gitignored); the repo is public. All joins use
`--accept-dns=false` (company VPN DNS conflict).

Facts about the tailnet, decided (do not re-derive):

- **Control plane is headscale** (`https://headscale.jgoon.com`, hosted on
  AWS — see the Terraform pointer below). MagicDNS suffix is
  `tailnet.jgoon.com` (custom), not `*.tailnet.ts.net`. Infra is
  Terraform-managed in `~/github/terraform` (`envs/dev/headscale.tf`):
  headscale 0.28 in Docker on an AWS t3.micro (us-west), Caddy ACME TLS in
  front, EIP, SQLite on a prevent_destroy EBS volume, embedded DERP
  (region `jgoon`).
- **`tailscale serve --https` / `tailscale cert` DO NOT WORK** on this
  tailnet: cert provisioning is a Tailscale SaaS endpoint headscale doesn't
  implement (verified 2026-10-07: `tailscale cert` → 500 "account does not
  support getting TLS certs"; `serve --https` → headscale 404). Plain
  `tailscale serve --http=<port> ...` works fine — mappings are local
  tailscaled state, persist across restarts, and are safe.
- Consequence: any tool that assumes Serve HTTPS or `*.tailnet.ts.net`
  names won't work here (e.g. `t3 pair --tailscale`). Plan around it —
  plain-HTTP serve mappings, or a self-cert reverse proxy, or T3 Connect.
- **devspace and robox are NOT on the tailnet, deliberately.** They are
  company-managed Coder workspaces reachable only via the Coder SSH proxy.
  Do not install/join tailscale there. `ssh robox` is the short Coder alias.
  Robox's hostname is an ephemeral IP: its stable identity is
  `CODER_WORKSPACE_NAME=jgoon-robox`, not `hostname`.

## Off-tailnet access (work → mini, pc)

The work laptop is leaving the tailnet (decided 2026-10-12): Falcon already
kills the nix tailscaled there, and the App Store client is being
uninstalled. It still needs ssh (and Screen Sharing) into mini and pc, so
mini publishes its sshd through a Cloudflare Tunnel behind Cloudflare
Access, and everything else is reached by jumping through mini — mini stays
on the tailnet.

```
work ──ssh──> ssh.jgoon.com ──(Access: Cloudflare login + Touch ID)──> tunnel ──> mini:22
                                                                         └── ProxyJump ──> pc / personal (tailnet IPs)
```

Where each piece lives:

| piece | where | declared? |
|---|---|---|
| tunnel `mini-ssh`, ingress `ssh.jgoon.com → ssh://localhost:22`, DNS CNAME, Access app (Hub's Cloudflare IdP + WebAuthn MFA, 24h session), connector token output | `~/github/terraform` → `envs/cloudflare/mini-ssh-tunnel.tf` (CNAME in `jgoon-com.tf`) | yes |
| connector on mini: LaunchDaemon `org.jgoon.cloudflared-ssh`, as the user, nix `cloudflared` | `modules/darwin/cloudflared-ssh.nix`, `fleet.cloudflaredSsh.enable` in hosts/mini | yes |
| work's ssh aliases: `mini` via `cloudflared access ssh` ProxyCommand, `pc`/`personal` via `ProxyJump mini`, `mini-vnc` | `modules/home/ssh-aliases.nix` (`offTailnet = [ "work" ]`) | yes |
| `cloudflared` client on work | brew formula in hosts/work | yes |
| `make doctor` checks (daemon, token file, process on mini; cloudflared on work) | `Makefile` | yes |

Why a LaunchDaemon with a token *file*: mini is headless with auto-login
off, so a LaunchAgent never starts after a reboot (same reason as
`fleet.herdr.daemon`), and the login Keychain the other tunnels read stays
locked until someone logs in. The nix package (not brew) because this is an
ssh lifeline — it must not depend on brew state.

Not declarable (one-time, by hand):

- **connector token** → `~/.cloudflared/mini-ssh.token` (0600) on mini, from
  `terraform output -raw mini_ssh_tunnel_token`. Secrets stay out of the
  public repo.
- **Access login on work** — interactive by design (browser + Touch ID),
  cached in `~/.cloudflared/` for the session duration.
- **`authorized_keys`** — work's `id_ed25519.pub` on mini and pc (keys stay
  imperative, see ssh-aliases.nix).
- **VNC password on mini** — Screen Sharing itself is declared
  (`fleet.remoteAccess`, modules/darwin/remote-access.nix); the password
  for non-Apple VNC viewers is a secret and stays hand-set.
- **leaving the tailnet** — uninstall the App Store Tailscale on work,
  delete the node in headscale, then drop `work` from `fleet.nix` (that last
  part is declarative; it removes `ssh work` from the other boxes).

Using it from work:

```sh
ssh mini                    # first time: browser opens for Cloudflare login + Touch ID, then key auth
ssh pc                      # same login, then jumps through mini
cloudflared access login https://ssh.jgoon.com   # optional: log in up front (e.g. before ssh -N)
mini-screen                 # Screen Sharing into mini: forward + open + teardown on Cmd-Q
ssh mini-vnc &              # (manual version) forwards mini's :5900 to localhost:5901, no shell
open vnc://localhost:5901   # Screen Sharing.app, mini's macOS login
```

`mini-screen` lives in `.config/zsh/functions/mini-screen.zsh` (yadm). It
forwards over plain `ssh mini`, so it works from any mac, through the
tunnel on work and over the tailnet elsewhere. It closes the forward when
Screen Sharing quits (Cmd-Q; closing the window leaves the app running) or
on Ctrl-C.

Security notes: Access is the outer gate — nothing reaches mini's sshd
without a Cloudflare account-member login plus WebAuthn. mini's sshd itself
is declared on but its config is stock (hard rule 3) and still offers
password auth; key auth is what the aliases use.

Rollout order (each step keeps a working path): terraform apply → token
file on mini → `make here` on mini (fleet-ssh-safety procedure) →
`make doctor` on mini → `yadm pull && make here` on work → test `ssh mini`,
`ssh pc` from work while Tailscale is still installed → only then uninstall
Tailscale on work.

## Mini MCP (cloud agents → mini)

Cloud agents (Meta Muse, the xAI Grok bot) get shell and file access to
mini through Desktop Commander, published at `mini-mcp.jgoon.com`. It has its
own tunnel so it can never take the ssh lifeline down with it.

```
agent ──https + service token──> Access (Service Auth) ──> tunnel mini-mcp ──> proxy 127.0.0.1:7801 ──stdio──> Desktop Commander
```

| piece | where | declared? |
|---|---|---|
| tunnel `mini-mcp`, ingress, DNS CNAME, Access app (service tokens only), one service token per agent, outputs | `~/github/terraform` → `envs/cloudflare/mini-mcp-tunnel.tf` (CNAME in `jgoon-com.tf`) | yes |
| Desktop Commander (npm release, nix-built) + `proxy.mjs`: re-verifies the Access JWT, exposes only an allowlist of tools (never `set_config_value`) | `modules/darwin/desktop-commander/`, `fleet.desktopCommander` in hosts/mini | yes |
| proxy: LaunchAgent `org.jgoon.mini-mcp` (needs jgoon logged in — Messages and Reminders are per-session) | same module | yes |
| connector: LaunchDaemon `org.jgoon.cloudflared-mcp`, as the user, nix `cloudflared` | same module | yes |
| `make doctor` checks (daemon, token file, connector, proxy health) | `Makefile` | yes |

Not declarable (one-time, by hand):

- **connector token** → `~/.cloudflared/mini-mcp.token` (0600), from
  `terraform output -raw mini_mcp_tunnel_token`.
- **agent credentials** → `terraform output -json mini_mcp_service_tokens`,
  pasted into each agent's secret store. Agents send
  `CF-Access-Client-Id`/`CF-Access-Client-Secret`, or both as JSON in
  `Authorization`. Tokens expire after a year; rotate in terraform.
- **TCC grants** for the nix `node` the proxy runs: Reminders, Automation →
  Messages, Full Disk Access (imsg reads `chat.db`). Granted in a GUI
  session (Screen Sharing). A nodejs bump changes node's store path, so
  re-grant after a flake update if remindctl/imsg start failing.

## Apply

### Hard rules (SSH-critical — breaking one on mini = physical visit)

Authoritative copy: `.agents/skills/fleet-ssh-safety/SKILL.md` (agent-facing)
— this is the human summary:

1. Switch with `make here` only. No per-host switch targets exist.
2. mini's tailscaled is the nix daemon (`org.jgoon.tailscaled`); never brew
   services tailscale. work never gets the nix daemon (Falcon kills it): App
   Store variant until it leaves the tailnet, then ssh.jgoon.com (see
   "Off-tailnet access") — mini's `org.jgoon.cloudflared-ssh` daemon is that
   path, treat it like tailscaled. Joins wizard-only; no auth keys in the
   repo.
3. Remote Login and mini's Screen Sharing are declared on, one-way
   (`fleet.remoteAccess`): nothing may switch them off. Never edit
   `/etc/ssh/sshd_config`, never add sshd settings without a lifeline.
4. After any switch on a remote box, verify a fresh ssh session before
   closing the lifeline (broken `/etc/zsh*` kills new sessions only).
5. Removals only via `make here-zap` after a clean `make plan`; plain
   switches only ever add.

`make doctor` verifies all of these mechanically, sudo-free, over plain
ssh.

### Commands

```sh
make here        # switch THIS machine (host inferred from hostname) — the only way to switch
make here-zap    # same, plus one self-cleaning brew activation; check `make plan` first
make plan        # dry-run: build + brew drift report, changes nothing
make doctor      # verify SSH-critical invariants (see hard rules above)
```

There are no per-host switch targets (`make work` etc. were removed): they
applied a named host's config to whatever machine ran the command — the
classic lockout was `make work` while SSH'd into mini. `make here` maps this
machine's LocalHostName to its flake attr, so cross-applying is impossible.
New hosts get wired in by adding to the host map in the Makefile.

### Switching a remote machine (mini) — the protocol

The authoritative, agent-executable procedure is the **fleet-ssh-safety
skill** (`~/.agents/skills/fleet-ssh-safety/`) — read-only steps over ssh,
the switch itself in a pane on mini's herdr server (`herdr --machine mini
pane ...`), the sudo password as the human gate, fresh-connection verify
before closing the lifeline. Do not improvise a substitute (tmux, nohup,
`ssh -t`). Shape:

- plan (`make plan`) → pane on mini's herdr server → lifeline (an open
  ssh session, or a live T3 Connect session while jgoon is logged in) with
  the rollback line staged → `sudo make here` in the pane → user
  types the sudo password once (Touch-ID can't fire remotely) → watch to
  completion (`EXIT_CODE=`) → fresh `ssh mini 'echo ok'` → `make doctor`.

`herdr --remote mini` is the human's way to attach to that pane; the
machine API (`herdr --machine mini ...`) is the agent's way to drive it.

## Bootstrap (post-yadm)

**mac:** install nix → `yadm pull` (delivers `~/.config/nix`) → rename the
nix installer's snippets aside so nix-darwin's /etc guard passes
(`sudo mv /etc/zshrc /etc/zshrc.before-nix-darwin`, same for `/etc/bashrc`)
→ `make here`. the Makefile fallback uses the daemon-profile nix path, so
the switch still works after the rename drops nix from new shells.

**pc:** NixOS is installed from the ISO as usual, then `yadm pull`
delivers the flake and `make here` applies it (hostmap infers `pc`). The
system half goes through `nixos-rebuild switch --flake ~/.config/nix#pc`
(sudo) — HM rides along in the same rebuild.

**devspace:** the workspace's $HOME is a persistent EBS volume, but every
workspace stop recreates the EC2 instance from the AMI (root disk — /nix
store, dpkg installs like yadm — is ephemeral). The coder-dotfiles path
is the bootstrap entrypoint: the repo carries a root `install.sh`, the
script `coder dotfiles` runs instead of symlinking dotfiles into `$HOME`
(coder.com/docs/user-guides/workspace-dotfiles). On the box:
`coder dotfiles --yes -b main https://github.com/Jish2/df.git` — it
runs install.sh, which yadm-clones the fleet repo if the volume is
fresh, then hands off to `.config/nix/scripts/devspace-apply.sh`
apply-if-missing: applies the HM generation if the rebuild killed it,
re-asserts the zsh login shell, and arms
devspace-nix-apply.timer (systemd user timer, checks every couple of
minutes, no-op when the generation is healthy). The manual `yadm pull`
+ devspace-apply.sh sequence remains the fallback if `coder dotfiles`
isn't usable (e.g. template constraints). The root `install.sh` is a
no-op on every other host (hostname guard), so `coder dotfiles` on a
mac is harmless.

The herdr server runs as the `herdr-server` systemd user service
(`systemd.user.services.herdr-server` in hosts/devspace): waits for the
home-volume mount with the same st_dev guard, restarts on failure. The
binary is herdr's self-updating `~/.local/bin/herdr` (on the home
volume), not a nix store path — `herdr update` works and the unit
follows it. NOTE: because the linger user manager starts ~70s before
home-coder.mount (facts above), the unit dir is not visible at boot —
the server comes back when the re-apply guard chain runs HM activation
on first login, not at boot.

## Herdr server as a fleet-wide service

herdr is the fleet multiplexer — the only surface an agent can drive and
the human can attach to. Every box now declares its server in nix
(`fleet.herdr` module on darwin, `systemd.user.services.herdr-server` on
linux), so a rebooted or rebuilt box comes back with the server already
running instead of sitting dead until someone notices:

- **mini** — LaunchDaemon (`fleet.herdr.daemon = true`): runs from boot
  WITHOUT login, as the user (the box is headless with auto-login off;
  a LaunchAgent would never fire after a reboot).
- **work / personal** — LaunchAgent: starts at login, alive while logged
  in. Daily laptops; that is the right lifecycle.
- **pc** — systemd user service + `linger = true` on the user (set in
  hosts/pc/configuration.nix): user manager runs from boot (pc has no
  separate home mount, so units load normally). The herdr **binary is
  flake-managed** (`inputs.herdr` in hosts/pc — pinned release tag, CLI
  and server from one closure); `~/.local/bin/herdr` stays first in the
  wrapper's resolution order as the self-update escape hatch.
- **devspace** — HM user service (see the devspace paragraphs above):
  returns via the re-apply guard chain on first login after a rebuild;
  the boot-time unit dir is not visible before the home mount.

All of them resolve the herdr binary at start (`~/.local/bin/herdr`,
nix profile, brew formula — whichever the box has) instead of pinning a
nix store path: `herdr update` / `brew upgrade` keep working, and the
service follows the upgraded binary. KeepAlive/Restart covers crashes;
`herdr server stop` (clean exit) is not fought by the supervisor.

Two rebuild-recovery facts, both measured live:
- the linger user manager reaches default.target ~70s BEFORE
  home-coder.mount lands, so $HOME/.config/systemd/user units never load
  at boot (the template's own services dodge this by being explicitly
  started by the Coder startup script). The `.zshrc.local##o.Linux,h.jgoon-jgoon-box`
  alternate re-arms the timer+service on the first interactive zsh after
  a rebuild.
- the yadm binary is dpkg-installed on the (ephemeral) root disk — it
dies on every rebuild. tools.nix ships yadm in the HM profile, so the
re-apply restores it. Same for the login shell: the AMI ships /bin/bash
and chsh resets on rebuild — the re-apply re-asserts /usr/bin/zsh
(passwordless sudo is AMI-baked). Later config updates:
`yadm pull && make here` on the box (the hostmap maps
jgoon-jgoon-box → devspace).

### Robox setup and recovery

Coder's `robox` alias supplies the workspace name to the bootstrap. After
cloning `Jish2/df`, install.sh hands off to `robox-apply.sh`. This preserves a
deliberately selected feature branch during provisioning; a run from main
returns the existing yadm worktree to main when there are no conflicts.

The private `Jish2/skills` flake input needs public-GitHub authentication on
persistent `$HOME`, outside the yadm source and Home Manager injection:

```sh
ssh robox 'gh auth login --hostname github.com'
ssh robox 'FLEET_ROLE=jgoon-robox ~/.config/nix/scripts/robox-apply.sh'
# Arms recovery and conditionally applies HM if its target or Nix is missing.
# Also creates 0600 user-side Nix auth config if gh is already authenticated.
# No credential is shown or written to repository/daemon configuration.'
```

`robox-apply.sh` validates that the file is user-owned mode 600 and supplies it
via `NIX_CONFIG` to the user-side Nix build and the embedded activation script. The daemon
receives only Coder's existing root-owned proxy configuration, not a personal
token. Missing or invalid permissions fail before system files are modified;
a failed build or activation leaves a visible failed oneshot for the timer to
retry. Nix or Home Manager missing after a root-disk rebuild triggers repair;
a healthy generation is left in place. `.profile` installs login bootstrap
separately so existing Coder files are backed up before a generation is linked.

Reapply with `make here`, inspect readiness with `robox-apply.sh status`, and
read service logs with `journalctl --user -u robox-nix-apply.service`. Home
Manager's first provisioning backup is `.profile.hm-bak`. Herdr comes from the
same pinned upstream package as pc; there is no duplicate hand-installed binary
or Robox-only linker fork. T3's launcher and server update outside Nix via the
T3-installed package, but still use SSH only.

### AWS SSO on robox (no browser)

robox has no browser, so `aws sso login` needs `--use-device-code`, which only
exists in **aws-cli v2** — nixpkgs' `awscli` attr is v1, which is why
`modules/tools.nix` maps linux to `awscli2` (brew's `awscli` is already v2, so
the macs are unaffected).

Retries are usually unnecessary: **copy `~/.aws/config` and the SSO cache across
instead of logging in.** The cache's refresh token is portable and survives
being moved to another host, so a copied `~/.aws/sso/cache/*.json` gives working
credentials with no device-code round trip at all:

```sh
scp ~/.aws/config robox:.aws/config
scp ~/.aws/sso/cache/*.json robox:.aws/sso/cache/
chmod 600 ~/.aws/config ~/.aws/sso/cache/*.json   # on robox
```

**`config` is the durable half; the token is only a convenience.** `~/.aws/config`
is deliberately *not* in yadm or nix — `Jish2/df` is a **public** repo, so account
IDs and role names must not be committed to it. That means config is copied by
hand per machine (or per rebuild), and the copied token is disposable: when it
expires, just log in on that box. Nothing needs re-copying.

Only fall back to a device code when the refresh token cannot be reused
(registration expired, or the session was revoked):

```sh
ssh robox 'aws sso login --use-device-code'
```

Good health signal: a bare login should print an
`https://us-east-1.signin.aws/platform/authorize?…` URL and an `XXXX-XXXX` code
and **wait**. If instead it fails with `Missing the following required SSO
configuration values: sso_start_url, sso_region`, config is missing or has no
`[default]` — that is a config problem, not a network one.

**Codes expire in about 10 minutes**, and an unapproved one fails as
`invalid_grant` / `Invalid device code provided`, so mint and approve in one
sitting. Run it writing to a file with `< /dev/null` (a small `/tmp` script that
sources `/etc/profile.d/sandboxlet-proxy.sh` and execs the profile `aws`),
because a plain backgrounded login over ssh dies with the session.

The SSO hosts a fresh login needs are all reachable from robox:
`us-east-1.signin.aws` (302), `oidc.us-east-1.amazonaws.com` (403 = alive),
`sso.us-east-1.amazonaws.com` (404 = alive). `platform.sso.us-east-1.amazonaws.com`
does not resolve, which is fine — the device-code path does not use it.

Two config details that bite:

- **`--sso-session` is required**, or the command falls back to `[default]`.
  Without a `[default]` section it fails with `Missing the following required
  SSO configuration values: sso_start_url, sso_region`. robox's config carries
  a `[default]` pointing at dev ReadOnly for that reason.
- `~/.aws/config` holds **two** sessions: `rbx` (ssodev/ssostg/ssoprod,
  ssoprod-readonly, dev-ro/stg-ro/prod-ro) and `jgoon` (dev-admin/prod-admin,
  a separate portal at `d-9067ccf16e.awsapps.com`). They cache independently.

ROS guidance still says pass an explicit `--profile` per command; the `[default]`
exists only so a bare `aws sso login` is not an error.

### AWS is not egress-blocked on robox (but it is socket-blocked)

Worth knowing before anyone "fixes" a suspected network block:

| Path | Result |
|---|---|
| `sts.us-east-1.amazonaws.com:443` direct TCP | **blocked** (every AWS host) |
| same host via `169.254.0.1:13128` | works |
| `aws sts get-caller-identity` with proxy unset | hangs |
| same with proxy set | works |

The proxy is not an AWS allowlist — it is general 443 passthrough
(`example.com`, `github.com`, `pypi.org` all 200). AWS is simply reachable
through it. TLS is genuine passthrough, not MITM (`issuer: C=US; O=Amazon;
CN=Amazon RSA 2048 M04`, `SSL certificate verify ok`).

**Coder injects `https_proxy` into a plain SSH session**, so unlike the
`/etc/profile.d/sandboxlet-proxy.sh` dance, AWS needs no manual setup —
`aws` works in a bare `ssh robox '…'`. Verified end-to-end with real calls:
`s3 ls --profile prod-ro`, `eks list-clusters --profile dev-ro`
(`eks-20240925-dev`), `iam list-account-aliases` (`rbx-operations`),
`cloudwatch list-metrics` (353), and `ec2 describe-regions` in
us-west-2/eu-west-1/ap-southeast-1 — **no region gating**.

If AWS fails, check the proxy first: `echo $https_proxy`. Missing proxy
env breaks *all* egress, not just AWS.

Internal-name failures are usually **DNS, not egress**: `vault.ros.rbx.com`
does not resolve on robox at all, while `argocd.ros.rbx.com` resolves to
`10.110.27.40` and returns 200.

## T3 Code server (mini, pc; robox over SSH)

**Robox is SSH-only: never enable T3 Connect, its cloudflared relay, LAN
pairing, or a non-loopback listener.** T3 Code desktop → Settings →
Environments → Add environment → SSH → `robox` creates the authenticated
loopback tunnel and manages/reuses the remote server. Its T3 home lives on
persistent `/home/coder`; the T3 CLI/runtime update is a one-time bootstrap,
not a Nix-pinned package or Nix-owned service. `t3 service status` should show
T3 Connect off and origin `http://127.0.0.1:3773`.

Note this intentionally differs from mini/pc below: those boxes use T3's own
Connect service.

## T3 Code server (mini, pc)

Decided 2026-10-12: T3 runs as **T3's own background service**
(`t3 service install`), and other devices reach it through **T3 Connect**.
Nix provides the prerequisites only. This is the supported upstream setup
(T3 ships no Nix module or flake and hasn't taken one on), and the only
one where every update path works: the update button in any client,
`t3 update` on the box, and Connect keeping its tunnel up across the
update restart. Unlike herdr, the unit is deliberately NOT declared in nix:
T3 rewrites it on every update, so a nix-owned copy would fight it.

| piece | where | declared? |
|---|---|---|
| user manager from boot (`linger = true`) | hosts/pc/configuration.nix | yes |
| nix-ld for the self-contained `t3` binary | hosts/pc/configuration.nix | yes |
| `cloudflared` for the Connect tunnel (mini: brew; pc: T3 downloads its own) | hosts/mini brews | yes |
| service unit: `com.t3tools.t3code.service` (mini, LaunchAgent) / `t3code.service` (pc, systemd user) | written by `t3 service install` | no, by design |
| T3 runtime + `t3` launcher | `~/.t3/runtime`, `~/.local/bin/t3`, from the install script | no |
| Connect link (cloud sign-in) | `~/.t3`, from `t3 connect` | no: per machine |

New machine (or rebuilt box), once, as the user:

```sh
curl -fsSL https://t3.codes/install.sh | T3CODE_CHANNEL=nightly sh   # nightly matches the t3-code@nightly casks
t3 connect                   # sign in, link, and accept the background service offer
```

Over ssh, `t3 connect` prints a sign-in link and takes the code back, so no
port forwarding is needed. On mini, run it from a logged-in session
(`mini-screen`): over ssh with nobody at the console, the service installs
but doesn't start until the next login.

The Connect link is a per-machine identity plus a cloud credential: never
copy `~/.t3` between machines to skip it. Updating is the client's update
button, or `t3 update` on the box. `t3 service status` shows the state and
the log path.

Rules:

- **One server per `~/.t3`.** The service owns `:3773`. Don't also run a
  hand-started `t3 serve` against the same home: both would write to the
  same database.
- **mini runs T3 only while jgoon is logged in.** T3's macOS service is a
  LaunchAgent, and mini has auto-login off: after a reboot T3 stays down
  until someone logs in (`mini-screen`). That's no worse than the old
  hand-rolled `com.jgoon.t3code` agent. T3 has no supported daemon mode,
  so `fleet.herdr.daemon`'s approach doesn't carry over.
- **Remote clients connect through T3 Connect only, tailnet peers
  included.** The service binds `127.0.0.1:3773` (T3's default with no
  `--host`), so `http://100.64.0.3:3773` no longer answers. Add a box by
  signing in to T3 Connect, not by IP. Don't add `T3CODE_HOST` to the
  service plist/unit: T3 rewrites that file on every update.

Replaced on mini: the hand-rolled `com.jgoon.t3code` (`t3 serve` pinned to
one version, tailnet IP only) and `com.jgoon.cloudflared.t3code` (the
`t3code.jgoon.com` tunnel). Delete that tunnel and its DNS record in
Cloudflare once Connect works.

## Auto-compact (mini, personal)

Reopening a T3 thread after its 1-hour prompt cache expires re-bills its
whole context. On mini and personal, `fleet.autoCompact`
(modules/darwin/auto-compact) runs a LaunchAgent, `org.jgoon.auto-compact`,
every 5 minutes. When a T3 Claude thread has been idle 50–57 minutes with
at least 120k tokens of context, it sends the thread `/compact` with
`t3 thread send` while its cache is still warm, so the next message
re-bills a summary instead of the whole history. The watcher itself makes
no model calls.

It's a LaunchAgent for the same reason T3 is: both only run while jgoon is
logged in.

No setup beyond the switch. Check it with
`/usr/bin/python3 -I ~/.config/nix/modules/darwin/auto-compact/auto_compact.py --dry-run -v`,
which lists what it would do right now. The log is
`~/Library/Logs/auto-compact.log`.

Behaviour:

- Only sessions T3 started count (`entrypoint` `sdk-ts`, or `t3-code` from
  T3 0.1.7 on, in Claude Code's session logs); CLI sessions are skipped.
- Before sending, `t3 thread show --json` must say the thread isn't busy,
  settled, archived, snoozed, waiting on a pending request, or a subagent,
  and still runs on the provider that owns the session.
- If T3's storage cleanup removed the thread's worktree (for example after its
  PR merged), T3 refuses a CLI-sent `/compact` on the missing checkout. The
  watcher recreates the worktree with `git worktree add` and writes T3's
  pending-setup marker before sending, so no model turn is spent recreating it.
- It uses the `t3` CLI of the running server's version
  (`~/.t3/runtime/versions/<serverVersion>/t3`, from
  `~/.t3/userdata/server-runtime.json`), not `t3` on PATH, which can lag.
- It waits up to 10 minutes for each compact. Each idle stretch is
  compacted at most once (ledger: `~/.local/state/auto-compact/ledger.json`),
  and a thread whose last prompt was already `/compact` is skipped.
  Otherwise the compact would restart the idle clock and, with its old
  context still logged, fire again.
- Mapping a session to its thread reads T3's private state DB
  (`~/.t3/userdata/statev2.sqlite`, read-only), because the CLI doesn't
  show session ids. If a T3 update changes the schema, runs log "no T3
  thread found" and send nothing.

Tune with `fleet.autoCompact.{idleMin,idleMax,minTokens}`; turn it off with
`enable = false`.

This replaced a webhook relay (a signed POST to a T3 scheduled task whose
Haiku agent queued the `/compact`). The relay cost a model run per compact,
kept a long-running thread in T3, and kept picking its own thread as idle.

## pc Secure Boot + TPM disk unlock

Decided 2026-10-12: pc's LUKS volumes unlock from the TPM (PCR 7) so the box
survives an unattended reboot, and **Secure Boot is on with this box's own
keys (lanzaboote)**. The PCR 7 binding is only worth anything with Secure
Boot on. Without it, a USB stick boots, PCR 7 is unchanged, and the TPM
hands over the disk key. The passphrase slot stays as the fallback. An
**unexpected passphrase prompt at boot means the boot chain changed**:
treat it as possible tampering before typing the passphrase.

| piece | where | declared? |
|---|---|---|
| lanzaboote (signs boot stubs on every rebuild) | flake input + hosts/pc/configuration.nix | yes |
| `tpm2-device=auto` in crypttab, boot-menu editor off | hosts/pc/configuration.nix | yes |
| Secure Boot keys | `/var/lib/sbctl` (root-only, encrypted root) | no: per machine, never copy |
| keys enrolled in firmware, BIOS admin password, USB boot off | BIOS | no |
| TPM-sealed LUKS key (both volumes) | LUKS2 header token | no |

One-time setup (pc: ASRock B450M Pro4, AMI BIOS). Windows is unaffected: it
lives on its own disk and ESP, has no BitLocker, boots UEFI (not CSM), and its
Microsoft-signed bootloader stays trusted.

1. **At the pc, right before step 2:** `make here`. The first switch
   generates the keys (`generate-sb-keys.service`), stages them on the ESP,
   and signs the boot stubs (`prepare-sb-auto-enroll.service`). From here
   on, the next boot enrolls the keys if the firmware is in Setup Mode, and
   pc's firmware ships in Setup Mode with no keys. So don't reboot remotely
   between steps 1 and 2: that boot would enroll the keys without the dbx and
   end at a passphrase prompt.
2. BIOS (Del/F2): Security → **Supervisor Password**; Boot → **CSM
   Disabled**; drop USB/network boot from the boot order; Security → Secure
   Boot → **Secure Boot Mode: Custom** → Key Management → **Install default
   Secure Boot keys** (this restores the dbx revocation list), then
   **Platform Key (PK) → Delete** (this enters Setup Mode). **Not** "Clear
   Secure Boot keys". Set **Secure Boot: Enabled** and save with F10.
3. systemd-boot enrolls the keys on its own (a short countdown) and resets.
   NixOS then asks for the disk passphrase once, because PCR 7 changed.
   `bootctl status` must show `Secure Boot: enabled (user)`.
4. Re-seal the disk key to the new PCR 7, for each volume:
   `sudo systemd-cryptenroll --wipe-slot=tpm2 --tpm2-device=auto --tpm2-pcrs=7 /dev/disk/by-uuid/<uuid>`
   (`e3b3da45-…` root, `5fa656db-…` swap).
5. Test: a reboot unlocks without the passphrase, and Windows still boots
   from the BIOS boot menu (F11).

A BIOS update or Secure Boot change can reset PCR 7. Then the passphrase
prompt appears; re-run step 4 once you're sure the change was yours.

Status 2026-10-12: done. Secure Boot is `enabled (user)` with own + Microsoft
keys, both volumes are TPM-sealed to PCR 7, and an unattended reboot unlocked
in about 1s. **The dbx is still empty**: "Install default Secure Boot keys" left
none behind. Fill it from Microsoft's list via fwupd (`fwupdmgr update`, needs
`services.fwupd.enable`). That changes PCR 7, so it's one passphrase boot plus
a re-run of step 4: do it together with measured boot below.

Known remaining gap (left open for now): with Microsoft keys trusted, a
skilled attacker may be able to plant a boot entry on the unencrypted ESP
that chains a Microsoft-signed loader without changing PCR 7. The fix is
lanzaboote's measured boot (`boot.lanzaboote.measuredBoot`, systemd-pcrlock over PCRs
0/4/7). It's still experimental upstream, so it's a follow-up once this is
stable.

## T3 thread sidecar as a fleet-wide service

`t3s` (from private-skills `common/t3-history`) indexes each machine's
T3 Code store into a small FTS5 sidecar (`~/.local/share/t3s/index.db`);
`t3s sync` pulls other boxes' sidecars over ssh, so one search sees the
whole fleet's T3 threads. Every box keeps its LOCAL sidecar fresh via
nix so any other box can pull on demand — sync is deliberately
on-demand (run by the agent/user at search time), not a second timer:

- **macs (work / mini / personal)** — `fleet.t3s.enable = true` in each
  host: LaunchAgent `org.jgoon.t3s-index` runs `t3s index` every
  30 minutes (RunAtLoad; Nice 10).
- **linux (pc / devspace)** — `modules/home/t3s.nix` (imported by the
  flake for both HM paths): systemd user service + timer, same cadence.
- The `t3s` binary itself ships via private-skills
  (`common/t3-history/bin/t3s`, delivered by skills-sync to every
  harness dir); the nix wrappers resolve it at start, like herdr —
  nix owns the lifecycle, not the version.

Machine groups (work = laptop + devspace, personal = mini + pc + the
personal laptop) default in the script and can be overridden per
machine at `~/.config/t3s/groups.toml`.

## Scheduled Google Drive syncs and backups (`fleet.gdriveSync`)

`fleet.gdriveSync` (`modules/home/gdrive-sync/`, darwin bridge in
`modules/darwin/fleet-gdrive-sync.nix`) provides a single per-host opt-in
interface for syncing or backing up local paths to Google Drive via
`rclone` and (optionally) encrypted `restic` snapshots. Disabled by
default so hosts without jobs never install `rclone`/`restic` or timers.

Two job types:

- **`type = "rclone"` (default)** — plain file (`copyto`) or directory
  (`copy` / `sync`) upload on a schedule, with optional `beforeSync` hook
  and `exclude` list. Example (`hosts/work/default.nix`):
  ```nix
  fleet.gdriveSync = {
    enable = true;
    jobs.hex-vocabulary = {
      source = "$HOME/.local/share/hex/vocabulary.json";
      destination = "hex-vocabulary/vocabulary.json";
      intervalHours = 1;
      beforeSync = "hex-vocab-sync snapshot";
    };
  };
  ```
- **`type = "restic"`** — encrypted, deduplicated, versioned snapshots to
  `rclone:<remote>:<destination>/<host>` (`perHost = true` by default),
  weekly retention prune + 5% integrity check, locking, and optional
  SQLite hot snapshots (`sqlite` / `optionalSqlite` via `sqlite3 .backup`
  + `PRAGMA quick_check` on backup and `PRAGMA integrity_check` on
  restore). Shared job definitions live under
  `modules/home/gdrive-sync/jobs/` (e.g. `jobs/t3-backup.nix`, enabled on
  `personal`, `mini`, and `pc`). Minimal new encrypted job:
  ```nix
  fleet.gdriveSync.jobs.notes = {
    type = "restic";
    source = "~/notes";
    destination = "backups/notes";
  };
  ```

Secrets stay strictly local (`chmod 600`, never in this repo):
- `~/.config/rclone/rclone.conf` — Google Drive remote (`gdrive:` by default)
- `~/.config/gdrive-sync/restic-password` — default passphrase for new
  `restic` jobs (or per-job `passwordFile`; `t3-backup` keeps
  `~/.config/t3-backup/restic-password`)
- optional `healthcheckFile` for a dead-man's-switch ping URL

One-time setup for a new `restic` job after `make here`:
`gdrive-sync <job> setup-guide` (then `gdrive-sync <job> init && gdrive-sync run <job>`).
Day-to-day CLI: `gdrive-sync list`, `gdrive-sync status [job]`,
`gdrive-sync run <job>`, `gdrive-sync <job> restore <dir>`, plus any
job's `commandName` alias (e.g. `t3-backup`). Each job gets its own
LaunchAgent (`org.jgoon.gdrive-sync-<job>`, logs in
`~/Library/Logs/gdrive-sync-<job>.log`) on macOS or systemd user timer
(`gdrive-sync-<job>.timer`, `Persistent=true`) on Linux.

## If onboarding hurt: rollback

- packages: cleanup defaults to `"none"` — nothing was ever uninstalled,
  nothing to restore. `make plan` shows drift going forward.
- system: `darwin-rebuild --list-generations`, then
  `$(darwin-rebuild --list-generations | grep <prev> | awk '{print $NF}')/activate`
  to roll back one generation. nix-darwin generations are additive-safe.
- nix itself: the official uninstaller removes /nix + /etc edits; brew
  remains your package manager again.
- defaults: the 617 imported keys re-assert each rebuild — delete a key from
  hand-curated keys in modules/darwin/common.nix — change or delete them
  there. macs never inherit a bulk snapshot (see below).

## Per-mac onboarding (work: done · mini: import verified, first switch pending)

1. `brew bundle dump` → reconcile into `hosts/<name>/default.nix`.
   Removal is opt-in: cleanup defaults to `"none"` fleet-wide, so a rebuild
   only ever ADDS. Review with `make plan HOST=<name>` on the host (builds
   without activating + reports brew/cask drift); when the 'would be REMOVED'
   list is empty the host is zap-ready — `make <host>-zap` (or `make
   here-zap`) runs one explicit self-cleaning switch, and plain switches
   never remove anything.
2. defaults: the mac inherits the hand-curated set in
   `modules/darwin/common.nix`. To hunt for more: `scripts/fetch-baseline.sh`
   once, then `scripts/export-defaults.py --baseline baseline/tahoe
   /tmp/current.nix` writes a gitignored report of this machine's
   non-factory keys — hand-pick lines into modules, never import the file.
3. HM `.bak`-backs-up any dotfile it replaces on first switch.

## Migration from yadm

yadm stays live until the last file moves. Port in waves:

1. Stand up the flake + module split on `work`; HM manages nothing yet.
2. Move files wave by wave — git/tmux → nvim → the rest. Each landing:
   delete from the yadm repo, wire as `home.file`/`programs.*` (HM
   auto-backs-up and replaces the real file with a store symlink).
   `.zshrc` is NOT in the waves: it stays yadm-owned permanently (see
   Decisions) — `programs.zsh.enable` would take over the whole file and
   break the installer-append workflow.
3. GUI-mutated files (iterm2 plist, zen mods) can't be read-only store
   symlinks — keep imperative or copy-on-activation; decide per file.
   `karabiner.json` already went this way: it is generated from
   `modules/darwin/karabiner/karabiner-config.ts` and refreshed at activation
   (`fleet.karabiner`), so it is no longer tracked at all.
4. Empty yadm repo → delete it and the README's install steps.

## Open questions

- [x] devspace arch and home persistence → x86_64, persistent $HOME volume,
      ephemeral root (AMI-baked nix) — re-apply unit landed 2026-09-30
- [x] hostnames + users for personal → Joshuas-MacBook-Pro-4/jgoon (devspace: jgoon-jgoon-box/coder)
- [x] what services does mini run → tailscaled (system daemon, NOT brew
  services — ssh depends on it), postgresql@14 (brew service), plus a fleet
  of hand-rolled launchagents: cloudflared tunnels, BlueBubbles, headscale,
  hub-mac-control, agent-device proxy, t3code, openpoker sim… none
  nix-managed yet (see the comment block in hosts/mini/default.nix); no
  plex/homebridge
- [ ] which work-only tools live only on `work` vs all macs — deferred
  until `personal` onboards; then curate the every-machine set from three
  imports (mini keeps its pure status-quo import per the 2026-09-23
  decision; its overlap with work is the seed of a shared devtools set)
- [ ] secrets strategy (currently out of band; sops-nix later if desired)
