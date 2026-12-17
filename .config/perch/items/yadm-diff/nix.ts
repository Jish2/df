import { perch } from "perch";
import { SSH_BASE_ARGS, shellQuote, type MachineId } from "./fleet";

/**
 * Nix "make here" support for the four-machine fleet.
 *
 * 1. probeNix — is `make here` due on a machine? Compares the derivation the
 *    machine's config checkout evaluates to against the live generation
 *    (/run/current-system). Equal = nothing would change. When the checkout is
 *    behind origin/main (fast-forward), it also evaluates what `yadm pull
 *    --ff-only` WOULD leave, so "due after pull" is visible before pulling.
 *    The eval runs ON the machine (flake source includes ignored local inputs —
 *    karabiner's node_modules, imported-defaults).
 * 2. startNixRun / pollNixRun / cancelNixRun / sendNixInput — run `make here`
 *    (optionally after `yadm pull --ff-only`). Local machine: a Perch tracked
 *    run (sudo via Perch's Touch ID dialog). Remote: a Herdr pane when the
 *    machine has a herdr server (mini, pc) — the fleet multiplexer, so the
 *    human can attach — or a detached pty-run.py process (personal) where
 *    output is read from a log file. Both survive SSH disconnects; the sudo
 *    password is typed into the popover by the human and sent over stdin,
 *    never in an argv, never stored.
 */

export interface NixProbe {
  /** Fleet machine this probe belongs to. */
  id: MachineId;
  /** Host attr `make here` would apply (from `make skills-machine`). */
  host: string;
  /** Flake attr used for evaluation, e.g. darwinConfigurations.work.system. */
  attr: string;
  head: string;
  branch: string;
  ahead: number;
  behind: number;
  /** Uncommitted changes under .config/nix (count of status entries). */
  dirty: number;
  live: string;
  /** Current checkout evaluates to this store path ("" if eval failed). */
  evalNow: string;
  evalNowError?: string;
  /** After `yadm pull --ff-only` (only computed when behind > 0 and ahead == 0). */
  evalPull?: string;
  evalPullError?: string;
  /** Herdr server is running on the machine (preferred remote run surface). */
  herdr: boolean;
  /** Absolute path to a working herdr binary when herdr is usable. */
  herdrBin?: string;
  checkedAt: number;
  error?: string;
}

export type NixDueState = "current" | "due" | "due-after-pull" | "unknown";

/** Whether `make here` would change anything on the machine right now. */
export function nixDueState(p: NixProbe | undefined): NixDueState {
  if (!p || p.error) return "unknown";
  if (!p.live || !p.evalNow) return "unknown";
  if (p.evalNow !== p.live) return "due";
  if (p.evalPull && p.evalPull !== p.live) return "due-after-pull";
  return "current";
}

/** Short human label for the due state. */
export function nixDueLabel(p: NixProbe | undefined): string {
  const s = nixDueState(p);
  if (s === "due") return "make here due";
  if (s === "due-after-pull") return "due after pull";
  if (s === "current") return "up to date";
  if (p?.evalNowError || p?.evalPullError) return "eval failed";
  return "not checked";
}

/** Short hash of a store path, e.g. "8lxwb6j" — enough to tell two generations apart. */
export function shortGen(p: string): string {
  if (!p) return "";
  const base = p.slice(p.lastIndexOf("/") + 1);
  const dash = base.indexOf("-");
  const hash = dash > 0 ? base.slice(0, dash) : base;
  return hash.slice(0, 7);
}

const PROBE_SCRIPT = `set -u
PATH="/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin:/etc/profiles/per-user/$USER/bin:$HOME/.nix-profile/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PATH
FLAKE="$HOME/.config/nix"
GITDIR="$HOME/.local/share/yadm/repo.git"
echo "__PERCH_NIX__"
if [ ! -d "$FLAKE" ]; then echo "error=no ~/.config/nix"; echo "__END__"; exit 0; fi
G() { git --git-dir="$GITDIR" --work-tree="$HOME" -C "$FLAKE" "$@"; }
host="$(make -s -C "$FLAKE" skills-machine 2>/dev/null | head -n 1)"
echo "host=$host"
attr=""
case "$host" in
  work|personal|mini) attr="darwinConfigurations.$host.system" ;;
  pc) attr="nixosConfigurations.pc.config.system.build.toplevel" ;;
esac
echo "attr=$attr"
head=""; branch=""; behind=0; ahead=0; dirty=0
if [ -d "$GITDIR" ]; then
  head="$(G rev-parse --short HEAD 2>/dev/null || true)"
  branch="$(G rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
  behind="$(G rev-list --count HEAD..origin/main 2>/dev/null || echo 0)"
  ahead="$(G rev-list --count origin/main..HEAD 2>/dev/null || echo 0)"
  dirty="$(G status --porcelain -- . 2>/dev/null | wc -l | tr -d ' ')"
fi
echo "head=$head"
echo "branch=$branch"
echo "behind=$behind"
echo "ahead=$ahead"
echo "dirty=$dirty"
live="$( ( cd /run/current-system 2>/dev/null && pwd -P ) 2>/dev/null || true )"
if [ -z "$live" ] && [ -L "$HOME/.local/state/nix/profiles/home-manager" ]; then
  live="$( ( cd "$HOME/.local/state/nix/profiles/home-manager" 2>/dev/null && pwd -P ) 2>/dev/null || true )"
fi
echo "live=$live"
herdrbin=""
for c in "$(command -v herdr 2>/dev/null || true)" "$HOME/.local/bin/herdr" /opt/homebrew/bin/herdr "/etc/profiles/per-user/$USER/bin/herdr" "$HOME/.nix-profile/bin/herdr"; do
  if [ -n "$c" ] && [ -x "$c" ] && "$c" status 2>/dev/null | grep -q 'status: running'; then herdrbin="$c"; break; fi
done
echo "herdrbin=$herdrbin"
NIXBIN="$(command -v nix 2>/dev/null || echo /nix/var/nix/profiles/default/bin/nix)"
ERRF="$(mktemp)"
run_eval() {
  out="$("$NIXBIN" --extra-experimental-features 'nix-command flakes' eval --raw "$1" 2>"$ERRF")"
  rc=$?
  err=""
  if [ "$rc" -ne 0 ]; then
    err="$(grep -v '^evaluation warning:' "$ERRF" | grep -v '^warning:' | sed -n '/^error:/,$p' | head -n 4 | tr '\\n' ' ' | cut -c1-300)"
    [ -z "$err" ] && err="$(tail -n 3 "$ERRF" | tr '\\n' ' ' | cut -c1-300)"
  fi
  printf '%s\\n' "$out"
  printf '__EVAL_RC__%s\\n' "$rc"
  printf '__EVAL_ERR__%s\\n' "$err"
}
echo "__EVAL_NOW__"
if [ -n "$attr" ]; then
  run_eval "path:$FLAKE#\${attr}.outPath"
else
  printf '\\n__EVAL_RC__1\\n__EVAL_ERR__unknown host attr for %s\\n' "$host"
fi
if [ "$behind" != 0 ] && [ "$ahead" = 0 ] && [ -d "$GITDIR" ] && [ -n "$attr" ]; then
  echo "__EVAL_PULL__"
  TMP="$(mktemp -d)"
  TMP="$( cd "$TMP" && pwd -P )"
  ok=1
  rsync -a --exclude /result/ "$FLAKE/" "$TMP/" 2>"$ERRF" || ok=0
  spec="$(G rev-parse --show-prefix 2>/dev/null | sed 's:/$::')"
  TOP="$(G rev-parse --show-toplevel 2>/dev/null || echo "$HOME")"
  depth=1
  if [ -n "$spec" ]; then
    depth=$(( $(printf '%s' "$spec" | tr -cd / | wc -c) + 1 ))
  fi
  if [ "$ok" = 1 ]; then
    if git --git-dir="$GITDIR" --work-tree="$HOME" -C "$TOP" archive -o "$TMP/.perch-tarball" origin/main "\${spec:-.}" 2>"$ERRF"; then
      tar -xf "$TMP/.perch-tarball" -C "$TMP" --strip-components="$depth" 2>"$ERRF" || ok=0
      rm -f "$TMP/.perch-tarball"
    else
      ok=0
    fi
  fi
  if [ "$ok" = 1 ]; then
    run_eval "path:$TMP#\${attr}.outPath"
  else
    printf '\\n__EVAL_RC__1\\n__EVAL_ERR__overlay failed: %s\\n' "$(tail -n 1 "$ERRF" | tr '\\n' ' ' | cut -c1-300)"
  fi
  rm -rf "$TMP"
fi
rm -f "$ERRF"
echo "__END__"
`;

function parseEval(block: string): { path: string; rc: number; error?: string } {
  let rc = 1;
  let error: string | undefined;
  const pathLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("__EVAL_RC__")) {
      rc = Number.parseInt(line.slice("__EVAL_RC__".length), 10);
    } else if (line.startsWith("__EVAL_ERR__")) {
      const e = line.slice("__EVAL_ERR__".length).trim();
      if (e) error = e;
    } else if (!line.startsWith("__EVAL_")) {
      pathLines.push(line);
    }
  }
  const path = pathLines.join("\n").trim();
  return { path, rc, error: rc === 0 ? undefined : error ?? `eval exited ${rc}` };
}

export function parseNixProbeOutput(stdout: string, id: MachineId, now: number): NixProbe {
  const base: NixProbe = {
    id,
    host: "",
    attr: "",
    head: "",
    branch: "",
    ahead: 0,
    behind: 0,
    dirty: 0,
    live: "",
    evalNow: "",
    herdr: false,
    checkedAt: now,
  };
  if (!stdout.includes("__PERCH_NIX__")) {
    return { ...base, error: "no probe output" };
  }
  const kv: Record<string, string> = {};
  const sections: Record<string, string[]> = { NOW: [], PULL: [] };
  let section = "";
  for (const line of stdout.split("\n")) {
    if (line === "__EVAL_NOW__") {
      section = "NOW";
      continue;
    }
    if (line === "__EVAL_PULL__") {
      section = "PULL";
      continue;
    }
    if (line === "__END__") break;
    if (section) {
      sections[section].push(line);
    } else if (line === "__PERCH_NIX__") {
      continue;
    } else {
      const eq = line.indexOf("=");
      if (eq > 0) kv[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  if (kv.error) {
    return { ...base, error: kv.error };
  }
  const nowEval = parseEval(sections.NOW.join("\n"));
  const res: NixProbe = {
    ...base,
    host: kv.host ?? "",
    attr: kv.attr ?? "",
    head: kv.head ?? "",
    branch: kv.branch ?? "",
    ahead: Number.parseInt(kv.ahead ?? "0", 10) || 0,
    behind: Number.parseInt(kv.behind ?? "0", 10) || 0,
    dirty: Number.parseInt(kv.dirty ?? "0", 10) || 0,
    live: kv.live ?? "",
    evalNow: nowEval.rc === 0 ? nowEval.path : "",
    evalNowError: nowEval.error,
    herdr: Boolean(kv.herdrbin),
    herdrBin: kv.herdrbin || undefined,
  };
  if (sections.PULL.length > 0) {
    const pullEval = parseEval(sections.PULL.join("\n"));
    res.evalPull = pullEval.rc === 0 ? pullEval.path : "";
    res.evalPullError = pullEval.error;
  }
  return res;
}

export interface NixProbeResult {
  probe: NixProbe;
  reachable: boolean;
  error?: string;
}

/**
 * Probe a machine: git state of the config checkout, live generation, and the
 * derivation the checkout evaluates to (now, and after a fast-forward pull).
 * Read-only apart from fetching remote-tracking refs; no build, no sudo.
 */
export async function probeNix(
  id: MachineId,
  local: boolean,
  signal?: AbortSignal,
): Promise<NixProbeResult> {
  const now = Date.now();
  const argv = local ? ["/bin/sh", "-s"] : ["ssh", ...SSH_BASE_ARGS, id, "sh -s"];
  const emptyProbe = (error: string): NixProbe => ({
    id,
    host: "",
    attr: "",
    head: "",
    branch: "",
    ahead: 0,
    behind: 0,
    dirty: 0,
    live: "",
    evalNow: "",
    herdr: false,
    checkedAt: now,
    error,
  });
  try {
    const res = await perch.exec({
      argv,
      stdin: PROBE_SCRIPT,
      timeout: local ? 40_000 : 60_000,
      signal,
    });
    if (res.timedOut) {
      return { probe: emptyProbe("timed out"), reachable: false, error: "timed out" };
    }
    if (!res.stdout.includes("__PERCH_NIX__")) {
      const detail = (res.stderr || res.stdout).trim().split("\n").filter(Boolean).pop() || `exit ${res.code}`;
      return { probe: emptyProbe(detail), reachable: false, error: detail };
    }
    return { probe: parseNixProbeOutput(res.stdout, id, now), reachable: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { probe: emptyProbe(msg), reachable: false, error: msg };
  }
}

// ───────────────────────────────────────────────────────────── running make here

export type NixAction = "make-here" | "pull-make-here";
export type NixRunMode = "local-run" | "herdr" | "pty";
export type NixRunPhase = "running" | "succeeded" | "failed" | "cancelled";

export interface NixRunState {
  machine: MachineId;
  mode: NixRunMode;
  action: NixAction;
  startedAt: number;
  /** local-run: Perch run id. */
  runId?: string;
  /** herdr: pane + tab, and the herdr binary path on the machine. */
  paneId?: string;
  tabId?: string;
  herdrBin?: string;
  phase: NixRunPhase;
  finishedAt?: number;
  exitCode?: number | null;
  /** Last ~4KB of output, persisted once the run finishes (survives reload). */
  tail?: string;
}

/** Shell snippet that runs the requested action and reports its exit code. */
function actionChain(action: NixAction): string {
  const pull = action === "pull-make-here" ? "GIT_TERMINAL_PROMPT=0 yadm pull --ff-only && " : "";
  return `cd "$HOME/.config/nix" && ${pull}make here`;
}

/**
 * Start `make here` (optionally after `yadm pull --ff-only`) on a machine.
 * Returns the new run state (phase "running"), or an error message.
 */
export async function startNixRun(
  id: MachineId,
  local: boolean,
  action: NixAction,
  probe?: NixProbe,
): Promise<{ ok: boolean; message: string; run?: NixRunState }> {
  const startedAt = Date.now();
  const base = { machine: id, action, startedAt, phase: "running" as const };

  if (local) {
    try {
      // Same shape the Commands item uses for its Nix entries: a tracked
      // Perch run in a login shell — sudo goes through Perch's Touch ID /
      // password dialog and the log lands in Perch → Runs.
      const cmd =
        action === "pull-make-here"
          ? "GIT_TERMINAL_PROMPT=0 yadm pull --ff-only && make here"
          : "make here";
      const started = await perch.run({
        key: action === "pull-make-here" ? "nix-pull-make-here-local" : "nix-make-here-local",
        title:
          action === "pull-make-here"
            ? "Nix: yadm pull + make here (this mac)"
            : "Nix: make here (this mac)",
        cmd,
        cwd: "~/.config/nix",
        timeout: 30 * 60_000,
        notify: "failure",
        concurrency: "single",
      });
      return {
        ok: true,
        message: started.alreadyRunning ? "already running" : "started",
        run: { ...base, mode: "local-run", runId: started.runId },
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  if (probe?.herdrBin) {
    const res = await startViaHerdr(id, probe.herdrBin, action, startedAt);
    if (res.ok && res.run) return res;
    // Fall back to the detached pty runner below; keep herdr's error in the message.
    const pty = await startViaPty(id, action, startedAt);
    if (!pty.ok && res.message) {
      return { ...pty, message: `${pty.message} (herdr: ${res.message})` };
    }
    return pty;
  }

  return startViaPty(id, action, startedAt);
}

const HERDR_LABEL_PREFIX = "perch: make here";

async function startViaHerdr(
  id: MachineId,
  herdrBin: string,
  action: NixAction,
  startedAt: number,
): Promise<{ ok: boolean; message: string; run?: NixRunState }> {
  const label = `${HERDR_LABEL_PREFIX} (${id})`;
  const inner = `echo __PERCH_BEGIN__; ${actionChain(action)}; rc=$?; echo; echo "__PERCH_EXIT__=$rc"`;
  const script = `set -u
H=${shellQuote(herdrBin)}
# close any previous perch tab for this machine so tabs never pile up
python3 - "$H" ${shellQuote(label)} <<'PY' 2>/dev/null || true
import json, subprocess, sys
H, label = sys.argv[1], sys.argv[2]
try:
    out = subprocess.run([H, "tab", "list"], capture_output=True, text=True, timeout=8).stdout
    tabs = json.loads(out).get("result", {}).get("tabs", [])
    for t in tabs:
        if t.get("label") == label:
            subprocess.run([H, "tab", "close", t["tab_id"]], capture_output=True, timeout=8)
except Exception:
    pass
PY
out="$($H tab create --label ${shellQuote(label)} --cwd "$HOME/.config/nix" --no-focus)"
pane="$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["root_pane"]["pane_id"])' 2>/dev/null || true)"
tab="$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["tab"]["tab_id"])' 2>/dev/null || true)"
if [ -z "$pane" ] || [ -z "$tab" ]; then echo "__ERR__ herdr tab create failed"; exit 1; fi
echo "__PANE__$pane"
echo "__TAB__$tab"
b64="$(printf '%s' ${shellQuote(inner)} | base64 | tr -d '\\n')"
$H pane run "$pane" "echo $b64 | base64 -d | sh" >/dev/null 2>&1 || { $H tab close "$tab" >/dev/null 2>&1; echo "__ERR__ herdr pane run failed"; exit 1; }
echo "__OK__"
`;
  try {
    const res = await perch.exec({
      argv: ["ssh", ...SSH_BASE_ARGS, id, "sh -s"],
      stdin: script,
      timeout: 25_000,
    });
    const out = res.stdout;
    const paneId = out.match(/^__PANE__(.*)$/m)?.[1]?.trim();
    const tabId = out.match(/^__TAB__(.*)$/m)?.[1]?.trim();
    if (res.code === 0 && out.includes("__OK__") && paneId && tabId) {
      return {
        ok: true,
        message: "started",
        run: { machine: id, mode: "herdr", action, startedAt, paneId, tabId, herdrBin, phase: "running" },
      };
    }
    const err =
      out.match(/^__ERR__(.*)$/m)?.[1]?.trim() ||
      (res.stderr || out).trim().split("\n").pop() ||
      `exit ${res.code}`;
    return { ok: false, message: err };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Base64 of our pty-run.py, uploaded to the machine on start. */
let ptyRunB64: string | null = null;
async function loadPtyRunSource(): Promise<string | null> {
  if (ptyRunB64) return ptyRunB64;
  try {
    ptyRunB64 = await perch.fs.read("pty-run.py", { encoding: "base64" });
    return ptyRunB64;
  } catch {
    return null;
  }
}

async function startViaPty(
  id: MachineId,
  action: NixAction,
  startedAt: number,
): Promise<{ ok: boolean; message: string; run?: NixRunState }> {
  const b64 = await loadPtyRunSource();
  if (!b64) return { ok: false, message: "pty-run.py missing from item folder" };
  const inner = `echo __PERCH_BEGIN__; ${actionChain(action)}; rc=$?; echo; echo "__PERCH_EXIT__=$rc"; echo "$rc" > "$HOME/.local/state/perch-nix/rc"`;
  const script = `set -u
D="$HOME/.local/state/perch-nix"
mkdir -p "$D"
rm -f "$D/rc" "$D/in.fifo" "$D/pid"
printf '%s' ${shellQuote(b64)} | base64 -d > "$D/pty-run.py" 2>/dev/null || printf '%s' ${shellQuote(b64)} | base64 -D > "$D/pty-run.py"
cat > "$D/cmd.sh" <<'PERCH_CMD_EOF'
export PATH="/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin:/etc/profiles/per-user/$USER/bin:$HOME/.nix-profile/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
${inner}
PERCH_CMD_EOF
chmod +x "$D/cmd.sh"
: > "$D/log"
export PATH="/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin:/etc/profiles/per-user/$USER/bin:$HOME/.nix-profile/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
nohup python3 "$D/pty-run.py" "$D/in.fifo" "/bin/sh $D/cmd.sh" > "$D/log" 2>&1 < /dev/null &
echo $! > "$D/pid"
echo "__OK__"
`;
  try {
    const res = await perch.exec({
      argv: ["ssh", ...SSH_BASE_ARGS, id, "sh -s"],
      stdin: script,
      timeout: 25_000,
    });
    if (res.code !== 0 || !res.stdout.includes("__OK__")) {
      const detail = (res.stderr || res.stdout).trim().split("\n").filter(Boolean).pop() || `exit ${res.code}`;
      return { ok: false, message: detail };
    }
    return {
      ok: true,
      message: "started",
      run: { machine: id, mode: "pty", action, startedAt, phase: "running" },
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export interface NixRunPoll {
  text: string;
  phase: NixRunPhase;
  exitCode?: number | null;
  /** True when a sudo/password prompt is waiting at the end of the output. */
  passwordPrompt: boolean;
}

function promptAtEnd(text: string): boolean {
  const tail = text.slice(-400).replace(/\r/g, "");
  return /passwor(d|ds)?\s*:?\s*$/i.test(tail.trimEnd()) || /\[sudo\] password[^:]*:\s*$/i.test(tail);
}

/** Drop our begin marker (and, once finished, the trailing exit marker) from run output. */
function cleanRunText(text: string, finished = true): string {
  let out = text;
  const begin = out.lastIndexOf("__PERCH_BEGIN__");
  if (begin >= 0) out = out.slice(begin + "__PERCH_BEGIN__".length);
  out = out.replace(/^\r?\n/, "");
  if (finished) {
    out = out.replace(/\r?\n?__PERCH_EXIT__=\d+\s*$/, "");
    out = out.replace(/\r?\n?__PERCH_OUT_END__\s*$/, "");
  }
  return out.replace(/^\n+/, "").replace(/\n+$/, "");
}

/** Poll one run for output and phase. */
export async function pollNixRun(run: NixRunState): Promise<NixRunPoll> {
  if (run.mode === "local-run") {
    if (!run.runId) return { text: "", phase: run.phase, passwordPrompt: false };
    try {
      const rec = await perch.run.get(run.runId);
      const text = rec.tail || "";
      let phase: NixRunPhase = "running";
      if (rec.state === "succeeded") phase = "succeeded";
      else if (rec.state === "cancelled" || rec.state === "interrupted") phase = "cancelled";
      else if (rec.state === "failed" || rec.state === "timed-out") phase = "failed";
      return { text, phase, exitCode: rec.exitCode, passwordPrompt: false };
    } catch {
      return { text: "", phase: "running", passwordPrompt: false };
    }
  }

  if (run.mode === "herdr") {
    if (!run.herdrBin || !run.paneId) return { text: "", phase: "failed", exitCode: null, passwordPrompt: false };
    try {
      const res = await perch.exec({
        argv: [
          "ssh",
          ...SSH_BASE_ARGS,
          run.machine,
          `${shellQuote(run.herdrBin)} pane read ${shellQuote(run.paneId)} --source recent-unwrapped --lines 1200`,
        ],
        timeout: 15_000,
      });
      if (res.code !== 0) {
        const errText = (res.stderr || res.stdout || "").trim();
        if (/pane.*not found|pane_not_found|tab.*not found/i.test(errText)) {
          return { text: errText, phase: "failed", exitCode: null, passwordPrompt: false };
        }
        return { text: errText || `herdr read exited ${res.code}`, phase: "running", passwordPrompt: false };
      }
      let text = res.stdout.replace(/\r/g, "");
      const m = text.match(/__PERCH_EXIT__=(\d+)/);
      if (m) {
        text = cleanRunText(text);
        const code = Number.parseInt(m[1], 10);
        return { text, phase: code === 0 ? "succeeded" : "failed", exitCode: code, passwordPrompt: false };
      }
      text = cleanRunText(text, false);
      return { text, phase: "running", passwordPrompt: promptAtEnd(text) };
    } catch (err) {
      return {
        text: err instanceof Error ? err.message : String(err),
        phase: "running",
        passwordPrompt: false,
      };
    }
  }

  // pty mode
  const script = `set -u
D="$HOME/.local/state/perch-nix"
echo "__PERCH_OUT__"
echo "__RC__$(cat "$D/rc" 2>/dev/null || true)"
running=0
pid="$(cat "$D/pid" 2>/dev/null || true)"
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then running=1; fi
echo "__RUNNING__$running"
if [ -f "$D/log" ]; then tail -c 48000 "$D/log"; fi
echo
echo "__PERCH_OUT_END__"
`;
  try {
    const res = await perch.exec({
      argv: ["ssh", ...SSH_BASE_ARGS, run.machine, "sh -s"],
      stdin: script,
      timeout: 15_000,
    });
    const out = res.stdout;
    if (!out.includes("__PERCH_OUT__")) {
      return { text: res.stderr || out, phase: "running", passwordPrompt: false };
    }
    const rcStr = out.match(/^__RC__(.*)$/m)?.[1]?.trim() ?? "";
    const rcNum = rcStr === "" ? null : Number.parseInt(rcStr, 10);
    const running = out.match(/^__RUNNING__(.*)$/m)?.[1]?.trim() === "1";
    const bodyStart = out.indexOf("__PERCH_OUT__") + "__PERCH_OUT__".length;
    const bodyEnd = out.indexOf("__PERCH_OUT_END__");
    let text = out.slice(bodyStart, bodyEnd >= 0 ? bodyEnd : undefined).replace(/\r/g, "");
    text = text
      .split("\n")
      .filter((l) => !l.startsWith("__RC__") && !l.startsWith("__RUNNING__"))
      .join("\n")
      .replace(/^\n+/, "")
      .replace(/\n+$/, "");
    if (rcNum !== null && !Number.isNaN(rcNum)) {
      return {
        text: cleanRunText(text),
        phase: rcNum === 0 ? "succeeded" : rcNum === 130 ? "cancelled" : "failed",
        exitCode: rcNum,
        passwordPrompt: false,
      };
    }
    if (!running) {
      return { text: cleanRunText(text), phase: "failed", exitCode: null, passwordPrompt: false };
    }
    text = cleanRunText(text, false);
    return { text, phase: "running", passwordPrompt: promptAtEnd(text) };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), phase: "running", passwordPrompt: false };
  }
}

/**
 * Send a line of input (a sudo password) to a running remote run.
 * Local runs never need this (Perch's own sudo prompt handles the Mac).
 * Went over stdin into the machine: herdr mode forwards stdin to its own
 * `pane send-text` on the machine; pty mode writes to pty-run's FIFO. The
 * password is never in the local argv, never logged, never stored.
 */
export async function sendNixInput(
  run: NixRunState,
  text: string,
): Promise<{ ok: boolean; message: string }> {
  // herdr: text typed then Enter separately; pty: the tty needs a newline in the stream.
  const payload = run.mode === "pty" ? `${text}\n` : text;
  const b64 = btoa(unescape(encodeURIComponent(payload)));
  let script: string;
  if (run.mode === "herdr" && run.herdrBin && run.paneId) {
    script = `set -u
H=${shellQuote(run.herdrBin)}
pane=${shellQuote(run.paneId)}
pw="$(printf '%s' '${b64}' | base64 -d)"
"$H" pane send-text "$pane" "$pw" || exit 1
"$H" pane send-keys "$pane" Enter || exit 1
echo "__OK__"
`;
  } else {
    script = `set -u
D="$HOME/.local/state/perch-nix"
printf '%s' '${b64}' | base64 -d | python3 -c '
import os, sys, time
fifo = os.path.expanduser("~/.local/state/perch-nix/in.fifo")
data = sys.stdin.buffer.read()
for _ in range(40):
    try:
        fd = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK)
        break
    except OSError:
        time.sleep(0.05)
else:
    sys.exit("no active input pipe")
try:
    view = memoryview(data)
    off = 0
    while off < len(view):
        n = os.write(fd, view[off:])
        if n <= 0:
            break
        off += n
finally:
    os.close(fd)
' || exit 1
echo "__OK__"
`;
  }
  try {
    const res = await perch.exec({
      argv: ["ssh", ...SSH_BASE_ARGS, run.machine, "sh -s"],
      stdin: script,
      timeout: 12_000,
    });
    if (res.code === 0 && res.stdout.includes("__OK__")) return { ok: true, message: "sent" };
    const detail = (res.stderr || res.stdout).trim().split("\n").filter(Boolean).pop() || `exit ${res.code}`;
    return { ok: false, message: detail };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Cancel a running run. */
export async function cancelNixRun(run: NixRunState): Promise<void> {
  if (run.mode === "local-run") {
    if (run.runId) await perch.run.cancel(run.runId).catch(() => {});
    return;
  }
  if (run.mode === "herdr") {
    if (!run.herdrBin || !run.paneId) return;
    const script = `set -u
H=${shellQuote(run.herdrBin)}
"$H" pane send-keys ${shellQuote(run.paneId)} ctrl+c >/dev/null 2>&1 || true
${run.tabId ? `"$H" tab close ${shellQuote(run.tabId)} >/dev/null 2>&1 || true` : ""}
echo "__OK__"
`;
    await perch
      .exec({ argv: ["ssh", ...SSH_BASE_ARGS, run.machine, "sh -s"], stdin: script, timeout: 12_000 })
      .catch(() => {});
    return;
  }
  const script = `set -u
D="$HOME/.local/state/perch-nix"
pid="$(cat "$D/pid" 2>/dev/null || true)"
if [ -n "$pid" ]; then
  kill -TERM "$pid" 2>/dev/null || true
  sleep 1
  kill -KILL "$pid" 2>/dev/null || true
fi
echo 130 > "$D/rc"
echo "__OK__"
`;
  await perch
    .exec({ argv: ["ssh", ...SSH_BASE_ARGS, run.machine, "sh -s"], stdin: script, timeout: 15_000 })
    .catch(() => {});
}

/** Close the herdr tab a finished herdr run leaves open (dismiss button / machine switched). */
export async function closeNixHerdrTab(run: NixRunState): Promise<void> {
  if (run.mode !== "herdr" || !run.herdrBin || !run.tabId) return;
  const script = `${shellQuote(run.herdrBin)} tab close ${shellQuote(run.tabId)} >/dev/null 2>&1 || true\necho "__OK__"\n`;
  await perch
    .exec({ argv: ["ssh", ...SSH_BASE_ARGS, run.machine, "sh -s"], stdin: script, timeout: 12_000 })
    .catch(() => {});
}
