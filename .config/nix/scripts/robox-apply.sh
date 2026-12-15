#!/usr/bin/env bash
# Robox has a persistent Coder home but an ephemeral root and /nix. Rebuilds
# also change its hostname; only CODER_WORKSPACE_NAME identifies the role.
# T3 is desktop-managed SSH only: no Connect/cloudflared/LAN remote access.
set -euo pipefail

[ "${FLEET_ROLE:-${CODER_WORKSPACE_NAME:-}}" = jgoon-robox ] || {
  echo "robox-apply: must run in Coder workspace jgoon-robox" >&2; exit 1
}
FLAKE="$HOME/.config/nix"
UNIT_DIR="$HOME/.config/systemd/user"
USERCTL=/usr/bin/systemctl
NIX=/nix/var/nix/profiles/default/bin/nix
NIXFLAGS=(--extra-experimental-features 'nix-command flakes')
HM_LINK="$HOME/.local/state/nix/profiles/home-manager"
NIX_CREDENTIALS="$HOME/.local/state/robox/github-token.conf"

configure_private_input() {
  # Flake inputs fetch as this user, not the system daemon. Nix resolves
  # included config files client-side; keep this file outside flake source.
  local token dir
  if [ ! -f "$NIX_CREDENTIALS" ] && command -v gh >/dev/null 2>&1; then
    token="$(gh auth token --hostname github.com)" || exit 1
    [ -n "$token" ] || exit 1
    install -d -m 700 "$(dirname "$NIX_CREDENTIALS")" || exit 1
    (umask 077; printf 'access-tokens = github.com = %s\n' "$token" > "$NIX_CREDENTIALS") || exit 1
    chmod 600 "$NIX_CREDENTIALS" || { rm -f "$NIX_CREDENTIALS"; exit 1; }
  fi
  [ -f "$NIX_CREDENTIALS" ] || {
    echo "robox-apply: authenticate gh on github.com to fetch private skills" >&2
    exit 1
  }
  dir="$(dirname "$NIX_CREDENTIALS")"
  [ "$(stat -c '%U:%a' "$dir")" = "$(id -un):700" ] &&
    [ "$(stat -c '%U:%a' "$NIX_CREDENTIALS")" = "$(id -un):600" ] || {
      echo "robox-apply: private auth directory/file must be 700/600" >&2
      exit 1
    }
  export NIX_CONFIG="include $NIX_CREDENTIALS"
}

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=$XDG_RUNTIME_DIR/bus}"
export PATH="$HOME/.local/bin:/nix/var/nix/profiles/default/bin:$HOME/.local/state/nix/profiles/profile/bin:$HOME/.nix-profile/bin:$PATH"

home_mounted() { [ "$(stat -c %d "$HOME")" != "$(stat -c %d /)" ]; }
# The symlink lives on the home disk, but its activation target is on /nix.
hm_missing() { [ ! -e "$HM_LINK/activate" ]; }
nix_missing() { [ ! -x "$NIX" ]; }

fix_login_shell() {
  local target audit
  target="$(getent passwd coder | cut -d: -f7)"
  if ! audit="$(sudo -n dpkg --audit)"; then exit 1; fi
  # Finish a previously interrupted dpkg transaction even when /usr/bin/zsh
  # is already executable. Otherwise an untouched healthy shell is a no-op.
  if [ -z "$audit" ] && [ "$target" = /usr/bin/zsh ] && [ -x /usr/bin/zsh ]; then return 0; fi
  # A login shell must not be a /nix path, or it disappears upon rebuild.
  if [ -n "$audit" ] || ! [ -x /usr/bin/zsh ]; then
    sudo -n bash -c 'set -a; . /etc/profile.d/sandboxlet-proxy.sh; set +a; export DEBIAN_FRONTEND=noninteractive; dpkg --force-confold --configure -a </dev/null; if ! [ -x /usr/bin/zsh ]; then apt-get update -qq; apt-get install -y zsh; fi' || exit 1
  fi
  if [ -x /usr/bin/zsh ]; then sudo -n chsh -s /usr/bin/zsh coder
  elif [ -n "$target" ] && [ -e "$target" ]; then return 0
  else echo "robox-apply: usable login shell is missing" >&2; exit 1; fi
}

bootstrap_nix() {
  ! nix_missing && return 0
  echo "robox-apply: /nix is missing; installing Determinate Nix"
  # Bootstrap runs from a plain systemd session, not Coder's profile shell.
  # Export the existing proxy setup to curl and the Nix installer too.
  if [ -r /etc/profile.d/sandboxlet-proxy.sh ]; then
    set -a
    # shellcheck disable=SC1091
    . /etc/profile.d/sandboxlet-proxy.sh
    set +a
  fi
  curl -fsSL https://install.determinate.systems/nix -o /tmp/robox-install-nix
  sh /tmp/robox-install-nix install linux --no-confirm --determinate
  [ -x "$NIX" ] || { echo "robox-apply: Nix install failed" >&2; exit 1; }
}

configure_nix_network() {
  # Coder owns proxy configuration. Do not write session credentials into the
  # daemon unit or a new root-readable private GitHub file.
  if [ -r /etc/profile.d/sandboxlet-proxy.sh ]; then
    sudo -n bash -c 'set -a; . /etc/profile.d/sandboxlet-proxy.sh; set +a; systemctl import-environment HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy; systemctl restart nix-daemon'
  fi
}

build_generation() {
  local gen
  gen="$("$NIX" "${NIXFLAGS[@]}" build --no-link --print-out-paths \
    "$FLAKE#homeConfigurations.robox.activationPackage")"
  [ -n "$gen" ] && [ -x "$gen/activate" ] || {
    echo "robox-apply: Nix did not produce an activation executable" >&2; exit 1
  }
  printf '%s\n' "$gen"
}

apply() {
  home_mounted || { echo "robox-apply: home volume not mounted; timer retries" >&2; return 0; }
  configure_private_input || exit 1
  bootstrap_nix || exit 1
  configure_nix_network || exit 1
  local gen
  if ! gen="$(build_generation)"; then
    echo "robox-apply: build failed; timer retries available" >&2; exit 1
  fi
  fix_login_shell || exit 1
  HOME_MANAGER_BACKUP_EXT=hm-bak "$gen/activate" || {
    echo "robox-apply: activation failed; timer retries available" >&2; exit 1
  }
  if hm_missing; then
    echo "robox-apply: activation returned without a valid generation" >&2; exit 1
  fi
  echo "robox-apply: HM generation activated"
}

apply_if_missing() {
  home_mounted || return 0
  if nix_missing || hm_missing; then apply
  else fix_login_shell && echo "robox-apply: Nix and HM are healthy"; fi
}

install_units() {
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/robox-nix-apply.service" <<EOF
[Unit]
Description=robox: repair Nix and Home Manager after workspace rebuild
RequiresMountsFor=$HOME
ConditionPathIsDirectory=$FLAKE
[Service]
Type=oneshot
ExecStart=$FLAKE/scripts/robox-apply.sh apply-if-missing
Environment=FLEET_ROLE=jgoon-robox
Environment=PATH=$HOME/.local/bin:/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin
EOF
  cat > "$UNIT_DIR/robox-nix-apply.timer" <<EOF
[Unit]
Description=robox: check Nix/Home Manager every 2 minutes
[Timer]
OnBootSec=1min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
EOF
  "$USERCTL" --user daemon-reload || exit 1
  "$USERCTL" --user enable --now robox-nix-apply.timer >/dev/null || exit 1
  "$USERCTL" --user reset-failed robox-nix-apply.service || exit 1
  "$USERCTL" --user start robox-nix-apply.service || exit 1
  echo "robox-apply: recovery service verified; timer is armed"
}

case "${1:-}" in
  apply) apply ;;
  build)
    configure_private_input || exit 1
    gen="$(build_generation)" || exit 1
    echo "robox-apply: build ok; nothing activated"
    printf '%s\n' "$gen"
    ;;
  apply-if-missing) apply_if_missing ;;
  install-unit) install_units || exit 1 ;;
  status)
    if ! home_mounted; then echo home-unmounted
    elif nix_missing; then echo nix-missing
    elif hm_missing; then echo missing; else echo present; fi ;;
  # Initial bootstrap's one-shot conditionally activates and arms retries.
  # `apply` is the explicit, unconditional `make here` operation instead.
  *) install_units || exit 1 ;;
esac
