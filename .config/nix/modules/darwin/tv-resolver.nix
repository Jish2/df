# The Samsung TV app's backend (github.com/Jish2/tv, tizen/resolver): the
# P-Stream TV app gets its catalog and streams from this box at :8788, and
# posts its logs to :8789. Both run always-on, restarted by launchd if they
# exit.
#
# LaunchDaemons as the user, not LaunchAgents: macOS Local Network privacy
# exempts launchd daemons, while an agent (or anything an app starts) can be
# refused the LAN, and the TV is on the LAN. FileVault means nothing runs after
# a reboot until the disk is unlocked at the console anyway.
#
# What runs is a built copy in <dir>/app, not the repo checkout, so editing or
# switching branches there never touches what the TV talks to. Ship a change
# from the repo with `node tizen/resolver/deploy.mjs` (builds, then restarts
# both; no sudo). Until it has run once, the daemons retry every 30s.
#
# Secrets stay outside the repo and the store: <dir>/resolver.env (mode 600)
# holds TMDB_READ_API_KEY and RESOLVER_TOKEN.
{
  config,
  lib,
  pkgs,
  user,
  ...
}:
let
  cfg = config.fleet.tvResolver;
  home = "/Users/${user}";
  node = "${pkgs.nodejs_22}/bin/node";
  logs = "${cfg.dir}/logs";

  start =
    name: entry: env:
    pkgs.writeShellScript "tv-${name}-start" ''
      umask 077
      if [ ! -r "${cfg.dir}/app/${entry}" ]; then
        echo "tv-${name}: ${cfg.dir}/app/${entry} missing; run node tizen/resolver/deploy.mjs in the tv repo" >&2
        exit 1
      fi
      ${env}
      exec ${node} "${cfg.dir}/app/${entry}"
    '';

  daemon = name: port: logFile: script: {
    command = "${script}";
    serviceConfig = {
      Label = "org.jgoon.tv-${name}";
      UserName = user;
      # daemons do not inherit a user session environment
      EnvironmentVariables = {
        HOME = home;
        PORT = toString port;
      };
      RunAtLoad = true;
      KeepAlive = true;
      ThrottleInterval = 30; # a missing build or env file retries slowly
      StandardOutPath = "${logs}/${logFile}";
      StandardErrorPath = "${logs}/${logFile}";
    };
  };
in
{
  options.fleet.tvResolver = {
    enable = lib.mkEnableOption "the Samsung TV app's resolver (:8788) and telemetry sink (:8789)";

    dir = lib.mkOption {
      type = lib.types.str;
      default = "${home}/.config/tv-resolver";
      description = "Holds resolver.env, the built app/ and logs/.";
    };
  };

  config = lib.mkIf cfg.enable {
    launchd.daemons.tv-resolver = daemon "resolver" 8788 "resolver.log" (
      start "resolver" "resolver.mjs" ''
        if [ ! -r "${cfg.dir}/resolver.env" ]; then
          echo "tv-resolver: ${cfg.dir}/resolver.env missing" >&2
          exit 1
        fi
        set -a; . "${cfg.dir}/resolver.env"; set +a
      ''
    );

    # the sink writes telemetry.log itself and echoes each line to stdout
    launchd.daemons.tv-telemetry = daemon "telemetry" 8789 "telemetry.stdout" (
      start "telemetry" "telemetry.cjs" ''
        export OUT="${logs}/telemetry.log"
      ''
    );
  };
}
