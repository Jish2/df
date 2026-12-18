# fleet.hubAgent — the user's persistent Hub agent (agent/ in Jish2/hub): one
# pi-durable chat that answers the Hub chat page, running on this always-on
# laptop. docs/runbooks/hub-agent.md in that repo has the whole setup.
#
# One LaunchAgent, com.jgoon.hub-agent: node src/main.ts run. Home Manager
# launchd.agents (gui/<uid>), not nix-darwin's, for the reason in
# auto-compact/default.nix: the agent needs this user's HOME, its Calendar /
# Reminders / Notes permissions and its Shortcuts.
#
# Nix owns only the job definition. The code runs from the durable clone, not
# the store: `agent/scripts/update.sh` in the clone pulls main, installs deps
# and kickstarts the job, no switch needed. Hand-installed prerequisites (none
# of it may enter the store or this repo):
#   - the clone at cloneDir (Jish2/hub), deps from `agent/scripts/update.sh --no-pull`
#   - ~/.config/hub-agent/token (chmod 600): Hub token, scopes agent:host + MCP
#   - ~/.config/hub-agent/auth.json (chmod 600): model login, written by
#     `pnpm --filter @jgoon/agent login` in the clone
# Without the token the job exits and KeepAlive retries (ThrottleInterval
# keeps that slow); nothing else breaks.
#
# node is volta's shim: it picks the Node version the hub repo pins.
{
  config,
  lib,
  user,
  ...
}:
let
  cfg = config.fleet.hubAgent;
  home = "/Users/${user}";
  agentDir = "${cfg.cloneDir}/agent";
  logDir = "${home}/Library/Logs/hub-agent";
in
{
  options.fleet.hubAgent = {
    enable = lib.mkEnableOption "the persistent Hub agent (pi-durable)";

    cloneDir = lib.mkOption {
      type = lib.types.str;
      default = "${home}/.local/share/hub-agent";
      description = "Durable clone of Jish2/hub the agent runs from.";
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${user} =
      { lib, ... }:
      {
        # launchd doesn't create a missing log directory
        home.activation.hubAgentLogs =
          lib.hm.dag.entryBetween
            [ "setupLaunchAgents" ]
            [
              "writeBoundary"
            ]
            "run mkdir -p ${lib.escapeShellArg logDir}";

        launchd.agents.hub-agent = {
          enable = true;
          config = {
            Label = "com.jgoon.hub-agent";
            ProgramArguments = [
              "${home}/.volta/bin/node"
              "--disable-warning=ExperimentalWarning"
              "src/main.ts"
              "run"
            ];
            WorkingDirectory = agentDir;
            EnvironmentVariables = {
              VOLTA_HOME = "${home}/.volta";
              PATH = "${home}/.volta/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
            };
            RunAtLoad = true;
            KeepAlive = true;
            ThrottleInterval = 30;
            ProcessType = "Interactive";
            StandardOutPath = "${logDir}/agent.out.log";
            StandardErrorPath = "${logDir}/agent.err.log";
          };
        };
      };
  };
}
