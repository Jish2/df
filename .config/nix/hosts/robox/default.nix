# robox — persistent Coder Linux workspace.
# Ubuntu 24.04 / x86_64 / coder. $HOME persists; root and /nix are ephemeral.
# CODER_WORKSPACE_NAME=jgoon-robox identifies it (hostname is dynamic).
# Reachable only via Coder's ssh proxy. Do not join Tailscale/T3 Connect.
{
  pkgs,
  inputs,
  ...
}:
{
  home.packages =
    let
      herdr = inputs.herdr.packages.x86_64-linux.default.overrideAttrs (old: {
        # Zig 0.16 exports compiler_rt helpers that rust-lld otherwise does
        # not resolve when ghostty-vt is embedded in Herdr.
        NIX_CFLAGS_LINK = (old.NIX_CFLAGS_LINK or "") + " -Wl,--undefined=__udivti3";
      });
    in
    [
      pkgs.zsh
      herdr
    ];

  home.activation.roboxPrepareProfile =
    inputs.home-manager.lib.hm.dag.entryBefore [ "checkLinkTargets" ]
      ''
        # Coder starts with a regular ~/.profile before standalone HM takes
        # ownership. -b is unavailable with a raw activation executable.
        export HOME_MANAGER_BACKUP_EXT="hm-bak"
      '';

  # Coder SSH/exec sessions omit this despite a running user manager.
  # HM otherwise can't manage the recovery timer or T3's background service.
  home.sessionVariables = {
    XDG_RUNTIME_DIR = "/run/user/$(id -u)";
    DBUS_SESSION_BUS_ADDRESS = "unix:path=/run/user/$(id -u)/bus";
  };

  # Coder's on-prem sessions need this for both HM and desktop-managed SSH.
  # A rebuild removes /nix, so a login after rebuild re-arms recovery.
  home.file.".profile".text = ''
    export XDG_RUNTIME_DIR="''${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
    export DBUS_SESSION_BUS_ADDRESS="''${DBUS_SESSION_BUS_ADDRESS:-unix:path:$XDG_RUNTIME_DIR/bus}"
    export PATH="$HOME/.local/bin:/nix/var/nix/profiles/default/bin:$HOME/.local/state/nix/profiles/profile/bin:$HOME/.nix-profile/bin:$PATH"
    # Reuse Coder's system-owned proxy config without persisting a session
    # proxy URL or personal tokens into a new root-readable config file.
    if [ ! -x /nix/var/nix/profiles/default/bin/nix ] && sudo -n true 2>/dev/null; then
      sudo -n bash -c 'set -a; . /etc/profile.d/sandboxlet-proxy.sh; set +a; systemctl import-environment HTTP_PROXY HTTPS_PROXY NO_PROXY http_proxy https_proxy no_proxy'
    fi
    if [ ! -e "$HOME/.local/state/nix/profiles/home-manager/activate" ] ||
       [ ! -x /nix/var/nix/profiles/default/bin/nix ]; then
      systemctl --user daemon-reload >/dev/null 2>&1 || true
      systemctl --user start --no-block robox-nix-apply.timer robox-nix-apply.service >/dev/null 2>&1 || true
    fi
  '';
}
