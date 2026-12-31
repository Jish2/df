# fleet.mediaCachePrune — delete the temp bundles mediaanalysisd leaks.
#
# Apple's photo-analysis daemon can get stuck compiling a model: it logs
# "Daemon appears to be hung; self-terminating" about every 2 minutes and
# usually leaves a 66 MB `<hash>.tmp.<pid>_<n>.bundle` behind. On mini that
# wrote 15.5 GB in 12 hours (2026-12-30), and the disk filled on 2026-12-26
# during the same loop. Finished bundles have no `.tmp.` in their name and are
# left alone, so Photos keeps its real cache.
#
# LaunchAgent through Home Manager for the reason in auto-compact/default.nix;
# the cache also belongs to the login user.
{
  config,
  lib,
  pkgs,
  user,
  ...
}:
let
  home = "/Users/${user}";
  prune = pkgs.writeShellScript "media-cache-prune" ''
    set -u
    cache="${home}/Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/com.apple.mediaanalysisd/com.apple.e5rt.e5bundlecache"
    [ -d "$cache" ] || exit 0
    # Listing fails without access to another app's container (TCC). Say so:
    # a silent no-op here looks exactly like a healthy cache.
    if ! /bin/ls "$cache" >/dev/null; then
      echo "$(/bin/date '+%F %T') cannot read $cache"
      exit 1
    fi
    # An hour old: the daemon kills itself after ~2 minutes, so nothing is
    # still writing to these.
    n=$(/usr/bin/find "$cache" -type d -name '*.tmp.*.bundle' -mmin +60 -prune \
      -print -exec /bin/rm -rf {} + | /usr/bin/wc -l | /usr/bin/tr -d ' ')
    [ "$n" -eq 0 ] || echo "$(/bin/date '+%F %T') removed $n leaked bundles"
  '';
in
{
  options.fleet.mediaCachePrune.enable = lib.mkEnableOption "hourly cleanup of temp bundles leaked by mediaanalysisd";

  config = lib.mkIf config.fleet.mediaCachePrune.enable {
    home-manager.users.${user}.launchd.agents.media-cache-prune = {
      enable = true;
      config = {
        Label = "org.jgoon.media-cache-prune";
        ProgramArguments = [ "${prune}" ];
        StartInterval = 3600;
        RunAtLoad = true;
        ProcessType = "Background";
        StandardOutPath = "${home}/Library/Logs/media-cache-prune.log";
        StandardErrorPath = "${home}/Library/Logs/media-cache-prune.log";
      };
    };
  };
}
