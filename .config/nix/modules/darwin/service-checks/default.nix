# fleet.serviceChecks — email when a service on this machine stops working.
#
# Every 5 minutes a LaunchAgent tests each service and pings its check on
# Healthchecks.io if it works. A broken service goes quiet, and so does
# everything when the machine dies, which a monitor running here couldn't
# report.
#
# Backups are not here: gdrive-sync pings for itself after a good run (each
# job's healthcheckFile).
#
# Set up once per machine (neither key may enter the store or this repo):
#   - the project's ping key in ~/.config/service-checks/ping-key (0600)
#   - `service-checks setup < <file holding a read-write API key>`, again
#     after adding a check or changing a grace time
# Without the ping key the job still tests, and only logs failures.
{
  config,
  lib,
  pkgs,
  user,
  ...
}:
let
  cfg = config.fleet.serviceChecks;
  home = "/Users/${user}";
  node = "${pkgs.nodejs}/bin/node";

  configFile = pkgs.writeText "service-checks.json" (
    builtins.toJSON {
      inherit (cfg) host intervalSeconds;
      pingKeyFile = "${home}/.config/service-checks/ping-key";
      checks = lib.mapAttrsToList (name: check: check // { slug = "${cfg.host}-${name}"; }) cfg.checks;
    }
  );
in
{
  options.fleet.serviceChecks = {
    enable = lib.mkEnableOption "Healthchecks.io pings for this machine's services";

    host = lib.mkOption {
      type = lib.types.str;
      description = "Prefix for this machine's check names, e.g. mini.";
    };

    intervalSeconds = lib.mkOption {
      type = lib.types.int;
      default = 300;
      description = "How often the checks run.";
    };

    checks = lib.mkOption {
      default = { };
      description = "Services to test, by name. The options used depend on `kind`.";
      type = lib.types.attrsOf (
        lib.types.submodule {
          options = {
            kind = lib.mkOption {
              type = lib.types.enum [
                "http"
                "tunnel"
                "disk"
                "command"
              ];
              description = ''
                http: `url` answers 200. tunnel: the cloudflared LaunchAgent
                `label` is connected to Cloudflare. disk: `path` has
                `minFreeGB` free. command: `argv` exits 0.
              '';
            };
            graceSeconds = lib.mkOption {
              type = lib.types.int;
              default = 600;
              description = "How late a ping may be before the alert.";
            };
            url = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
            };
            label = lib.mkOption {
              type = lib.types.nullOr lib.types.str;
              default = null;
            };
            path = lib.mkOption {
              type = lib.types.str;
              default = "/System/Volumes/Data";
            };
            minFreeGB = lib.mkOption {
              type = lib.types.int;
              default = 10;
            };
            argv = lib.mkOption {
              type = lib.types.listOf lib.types.str;
              default = [ ];
            };
          };
        }
      );
    };
  };

  config = lib.mkIf cfg.enable {
    home-manager.users.${user} = {
      home.packages = [
        (pkgs.writeShellScriptBin "service-checks" ''
          exec ${node} ${./service-checks.mjs} ${configFile} "$@"
        '')
      ];

      launchd.agents.service-checks = {
        enable = true;
        config = {
          Label = "org.jgoon.service-checks";
          # node directly as the job's program, the same binary mini-mcp runs:
          # macOS ties Full Disk Access to it, so the imsg check fails when
          # mini-mcp's agents lose access after a nodejs bump. Behind a shell
          # script it would test the shell's access instead.
          ProgramArguments = [
            node
            "${./service-checks.mjs}"
            "${configFile}"
            "run"
          ];
          RunAtLoad = true;
          StartInterval = cfg.intervalSeconds;
          ProcessType = "Background";
          StandardOutPath = "${home}/Library/Logs/service-checks.log";
          StandardErrorPath = "${home}/Library/Logs/service-checks.log";
        };
      };
    };
  };
}
