# fleet.hubMacControl — the Hub's Mac control service (mac-control in
# Jish2/hub) and the Cloudflare tunnel that exposes it.
#
# Two LaunchAgents, same Labels as the plists mac-control/launchd/install.sh
# used to write by hand, so nothing renames:
#   com.jgoon.hub-mac-control         bun run src/index.ts (port 3737)
#   com.jgoon.hub-mac-control-tunnel  run-cloudflared.zsh -> cloudflared
#
# Home Manager launchd.agents (gui/<uid>), not nix-darwin's, for the reason
# in auto-compact/default.nix: nix-darwin's agents load into the system
# domain as root, without this user's Keychain or HOME.
#
# Nix owns only the job definitions. The code runs from the durable clone,
# not the store, so `git pull` in the clone + a kickstart updates the
# service without a switch. Hand-installed prerequisites (none of it may
# enter the store or this repo):
#   - the clone at cloneDir (Jish2/hub), deps installed with `pnpm install --frozen-lockfile` from the repo root
#   - <cloneDir>/mac-control/.env (chmod 600): MAC_CONTROL_API_KEY and
#     friends, read by bun at start (MAC_CONTROL_PORT overrides 3737)
#   - Keychain item hub-mac-control-cloudflared-token (login keychain,
#     account = user), read at run time by run-cloudflared.zsh
# Without them the jobs exit and KeepAlive retries; nothing else breaks.
#
# HM installs each plist as a 444 regular file (launchd won't take a store
# symlink), and on every switch whose plist differs it boots the job out,
# rewrites the file and bootstraps it again. ProgramArguments get HM's
# `/bin/sh -c "/bin/wait4path /nix/store && exec …"` wrapper; the exec
# leaves bun/zsh as the running process.
{
  config,
  lib,
  user,
  ...
}:
let
  cfg = config.fleet.hubMacControl;
  home = "/Users/${user}";
  macControlDir = "${cfg.cloneDir}/mac-control";
  logDir = "${home}/Library/Logs/hub-mac-control";
in
{
  options.fleet.hubMacControl = {
    enable = lib.mkEnableOption "the Hub mac-control service and its Cloudflare tunnel";

    cloneDir = lib.mkOption {
      type = lib.types.str;
      default = "${home}/.local/share/hub-mac-control";
      description = "Durable clone of Jish2/hub the service runs from.";
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${user} =
      { lib, ... }:
      {
        # launchd doesn't create a missing log directory
        home.activation.hubMacControlLogs =
          lib.hm.dag.entryBetween
            [ "setupLaunchAgents" ]
            [
              "writeBoundary"
            ]
            "run mkdir -p ${lib.escapeShellArg logDir}";

        launchd.agents.hub-mac-control = {
          enable = true;
          config = {
            Label = "com.jgoon.hub-mac-control";
            ProgramArguments = [
              "/opt/homebrew/bin/bun"
              "run"
              "src/index.ts"
            ];
            WorkingDirectory = macControlDir;
            EnvironmentVariables.PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
            RunAtLoad = true;
            KeepAlive = true;
            ProcessType = "Interactive";
            StandardOutPath = "${logDir}/mac-control.out.log";
            StandardErrorPath = "${logDir}/mac-control.err.log";
          };
        };

        launchd.agents.hub-mac-control-tunnel = {
          enable = true;
          config = {
            Label = "com.jgoon.hub-mac-control-tunnel";
            ProgramArguments = [ "${macControlDir}/launchd/run-cloudflared.zsh" ];
            RunAtLoad = true;
            KeepAlive = true;
            ThrottleInterval = 10;
            StandardOutPath = "${logDir}/cloudflared.out.log";
            StandardErrorPath = "${logDir}/cloudflared.err.log";
          };
        };
      };
  };
}
