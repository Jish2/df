import { perch } from "perch";

export const FLEET_IDS = ["work", "mini", "personal", "pc"] as const;
export type MachineId = (typeof FLEET_IDS)[number];

export type MachineState = "loading" | "clean" | "dirty" | "behind" | "offline";

export interface ChangedFile {
  code: string;
  path: string;
  add: number;
  del: number;
  binary?: boolean;
}

export interface MachineStatus {
  id: MachineId;
  local: boolean;
  state: MachineState;
  branch: string;
  ahead: number;
  behind: number;
  files: ChangedFile[];
  checkedAt: number;
  lastSeenAt?: number;
  error?: string;
}

const HOSTNAME_MAP: Record<string, MachineId> = {
  "hq-kp2hjmhq7r": "work",
  "joshuas-mac-mini": "mini",
  "joshuas-macbook-pro-4": "personal",
  "mac-1764": "personal",
  pc: "pc",
};

export const SSH_BASE_ARGS = [
  "-o", "BatchMode=yes",
  "-o", "ConnectTimeout=4",
  "-o", "ConnectionAttempts=1",
  "-o", "ServerAliveInterval=3",
  "-o", "ServerAliveCountMax=1",
];

const PROBE_SCRIPT = [
  'cd "$HOME" || exit 2',
  'GIT_DIR="$HOME/.local/share/yadm/repo.git"',
  'if [ ! -d "$GIT_DIR" ]; then echo "__NO_REPO__"; exit 2; fi',
  'echo "__STATUS__"',
  'git -c core.quotepath=false --git-dir="$GIT_DIR" --work-tree="$HOME" status --porcelain=v2 --branch -uno',
  'echo "__NUMSTAT__"',
  'git -c core.quotepath=false --git-dir="$GIT_DIR" --work-tree="$HOME" diff --numstat',
  'echo "__CACHED__"',
  'git -c core.quotepath=false --git-dir="$GIT_DIR" --work-tree="$HOME" diff --cached --numstat',
].join("\n");

function isMachineId(s: string): s is MachineId {
  return (FLEET_IDS as readonly string[]).includes(s);
}

/** Detect which fleet attr this Mac maps to so top-left is always "this Mac". */
export async function detectLocalHost(): Promise<MachineId> {
  try {
    const r = await perch.exec({
      argv: ["/bin/zsh", "-l", "-c", "cd ~/.config/nix && make skills-machine"],
      timeout: 8000,
    });
    const out = r.stdout.trim().toLowerCase();
    if (r.code === 0 && isMachineId(out)) return out;
  } catch {
    // fall through to hostname check
  }

  try {
    const r = await perch.exec({ argv: ["/bin/hostname", "-s"], timeout: 3000 });
    const host = r.stdout.trim().toLowerCase();
    if (host in HOSTNAME_MAP) return HOSTNAME_MAP[host];
    if (isMachineId(host)) return host;
  } catch {
    // default below
  }
  return "work";
}

/** Put this machine in slot 0 (top-left), preserving fleet order for the rest. */
export function orderedFleet(localId: MachineId): MachineId[] {
  return [localId, ...FLEET_IDS.filter((id) => id !== localId)];
}

export function initialStatus(id: MachineId, local: boolean): MachineStatus {
  return {
    id,
    local,
    state: "loading",
    branch: "main",
    ahead: 0,
    behind: 0,
    files: [],
    checkedAt: 0,
  };
}

function unquoteGitPath(p: string): string {
  if (p.length >= 2 && p.startsWith('"') && p.endsWith('"')) {
    return p.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  return p;
}

function shortCode(xy: string): string {
  const x = xy[0] ?? ".";
  const y = xy[1] ?? ".";
  if (x !== "." && x !== " ") return x;
  if (y !== "." && y !== " ") return y;
  return "M";
}

function parseNumstat(block: string, target: Map<string, { add: number; del: number; binary: boolean }>): void {
  for (const raw of block.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const [addStr, delStr, ...rest] = parts;
    const path = unquoteGitPath(rest.join("\t"));
    const existing = target.get(path) ?? { add: 0, del: 0, binary: false };
    if (addStr === "-" || delStr === "-") {
      existing.binary = true;
    } else {
      existing.add += Number.parseInt(addStr, 10) || 0;
      existing.del += Number.parseInt(delStr, 10) || 0;
    }
    target.set(path, existing);
  }
}

export function parseProbeOutput(
  stdout: string,
  id: MachineId,
  local: boolean,
  now: number,
): MachineStatus {
  const statusIdx = stdout.indexOf("__STATUS__\n");
  const numstatIdx = stdout.indexOf("__NUMSTAT__\n");
  const cachedIdx = stdout.indexOf("__CACHED__\n");

  const statusBlock =
    statusIdx >= 0
      ? stdout.slice(statusIdx + "__STATUS__\n".length, numstatIdx >= 0 ? numstatIdx : undefined)
      : stdout;
  const numstatBlock =
    numstatIdx >= 0
      ? stdout.slice(numstatIdx + "__NUMSTAT__\n".length, cachedIdx >= 0 ? cachedIdx : undefined)
      : "";
  const cachedBlock = cachedIdx >= 0 ? stdout.slice(cachedIdx + "__CACHED__\n".length) : "";

  const stats = new Map<string, { add: number; del: number; binary: boolean }>();
  parseNumstat(numstatBlock, stats);
  parseNumstat(cachedBlock, stats);

  let branch = "main";
  let ahead = 0;
  let behind = 0;
  const files: ChangedFile[] = [];

  for (const raw of statusBlock.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length).trim();
      continue;
    }
    if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        ahead = Number.parseInt(m[1], 10) || 0;
        behind = Number.parseInt(m[2], 10) || 0;
      }
      continue;
    }

    let code: string | null = null;
    let path: string | null = null;

    if (line.startsWith("1 ")) {
      const m = line.match(/^1 (..) \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/);
      if (m) {
        code = shortCode(m[1]);
        path = unquoteGitPath(m[2]);
      }
    } else if (line.startsWith("2 ")) {
      const m = line.match(/^2 (..) \S+ \S+ \S+ \S+ \S+ \S+ \S+ ([^\t]+)\t(.+)$/);
      if (m) {
        code = shortCode(m[1]);
        path = unquoteGitPath(m[2]);
      }
    } else if (line.startsWith("u ")) {
      const m = line.match(/^u (..) (?:\S+ ){8}(.+)$/);
      if (m) {
        code = "U";
        path = unquoteGitPath(m[2]);
      }
    }

    if (code && path) {
      const st = stats.get(path);
      files.push({
        code,
        path,
        add: st?.add ?? 0,
        del: st?.del ?? 0,
        binary: st?.binary || undefined,
      });
    }
  }

  let state: MachineState = "clean";
  if (files.length > 0) {
    state = "dirty";
  } else if (ahead > 0 || behind > 0) {
    state = "behind";
  }

  return {
    id,
    local,
    state,
    branch,
    ahead,
    behind,
    files,
    checkedAt: now,
    lastSeenAt: now,
  };
}

function briefOfflineReason(stderr: string, timedOut: boolean): string {
  if (timedOut) return "SSH timed out";
  const s = stderr.toLowerCase();
  if (s.includes("timed out")) return "SSH timed out";
  if (s.includes("connection refused")) return "SSH refused";
  if (s.includes("could not resolve")) return "host unreachable";
  if (s.includes("no route")) return "no route to host";
  if (s.includes("permission denied")) return "SSH auth failed";
  return "unreachable";
}

export async function probeMachine(
  id: MachineId,
  local: boolean,
  prev?: MachineStatus,
): Promise<MachineStatus> {
  const now = Date.now();
  try {
    const res = local
      ? await perch.exec({
          argv: ["/bin/sh", "-c", PROBE_SCRIPT],
          timeout: 8000,
        })
      : await perch.exec({
          argv: ["ssh", ...SSH_BASE_ARGS, id, PROBE_SCRIPT],
          timeout: 10000,
        });

    if (res.timedOut || res.code !== 0) {
      const noRepo = res.stdout.includes("__NO_REPO__");
      return {
        id,
        local,
        state: "offline",
        branch: prev?.branch || "—",
        ahead: 0,
        behind: 0,
        files: [],
        checkedAt: now,
        lastSeenAt: prev?.lastSeenAt,
        error: noRepo ? "no yadm repo found" : briefOfflineReason(res.stderr, res.timedOut),
      };
    }

    return parseProbeOutput(res.stdout, id, local, now);
  } catch (err) {
    return {
      id,
      local,
      state: "offline",
      branch: prev?.branch || "—",
      ahead: 0,
      behind: 0,
      files: [],
      checkedAt: now,
      lastSeenAt: prev?.lastSeenAt,
      error: err instanceof Error ? err.message : "probe failed",
    };
  }
}

export function shellQuote(arg: string): string {
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

/** Fetch unified diff for a single file (or entire repo when filePath is omitted). */
export async function fetchDiff(
  id: MachineId,
  local: boolean,
  filePath?: string,
): Promise<{ text: string; error?: string }> {
  try {
    let res;
    if (local) {
      const script = filePath
        ? 'git -c core.quotepath=false --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME" diff --no-ext-diff --no-color HEAD -- "$1"'
        : 'git -c core.quotepath=false --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME" diff --no-ext-diff --no-color HEAD';
      const argv = filePath ? ["/bin/sh", "-c", script, "--", filePath] : ["/bin/sh", "-c", script];
      res = await perch.exec({ argv, cwd: "~", timeout: 8000 });
    } else {
      const remoteCmd = filePath
        ? `cd "$HOME" && git -c core.quotepath=false --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME" diff --no-ext-diff --no-color HEAD -- ${shellQuote(filePath)}`
        : 'cd "$HOME" && git -c core.quotepath=false --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME" diff --no-ext-diff --no-color HEAD';
      res = await perch.exec({
        argv: ["ssh", ...SSH_BASE_ARGS, id, remoteCmd],
        timeout: 10000,
      });
    }

    if (res.timedOut) return { text: "", error: "Timed out loading diff" };
    if (res.code !== 0) {
      return { text: "", error: res.stderr.trim() || `git diff exited ${res.code}` };
    }
    return { text: res.stdout };
  } catch (err) {
    return { text: "", error: err instanceof Error ? err.message : String(err) };
  }
}

export type SafeGitAction = "push" | "pull" | "fetch";

export interface GitActionResult {
  ok: boolean;
  message: string;
}

const ACTION_GIT_ARGS: Record<SafeGitAction, string> = {
  fetch: "fetch --prune",
  push: "push",
  pull: "pull --ff-only",
};

/**
 * Run a safe, non-destructive git action (never rebases, merges, resets, or touches dirty files).
 */
export async function runSafeGitAction(
  id: MachineId,
  local: boolean,
  action: SafeGitAction,
): Promise<GitActionResult> {
  const args = ACTION_GIT_ARGS[action];
  const cmd = `cd "$HOME" && GIT_TERMINAL_PROMPT=0 git --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME" ${args}`;

  try {
    const res = local
      ? await perch.exec({ argv: ["/bin/sh", "-c", cmd], cwd: "~", timeout: 25_000 })
      : await perch.exec({ argv: ["ssh", ...SSH_BASE_ARGS, id, cmd], timeout: 25_000 });

    if (res.timedOut) {
      return { ok: false, message: `${action} timed out` };
    }
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout).trim().split("\n").filter(Boolean).pop() || `exit ${res.code}`;
      return { ok: false, message: detail };
    }
    const past = action === "push" ? "Pushed" : action === "pull" ? "Pulled" : "Fetched";
    return { ok: true, message: past };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Stage and commit only the explicitly selected tracked files, reading the commit message
 * from stdin (`git commit -F -`) so arbitrary punctuation/quotes work safely locally and over SSH.
 * Never uses `git add -A` so untracked files in `~` cannot be swept into yadm.
 */
export async function commitFiles(
  id: MachineId,
  local: boolean,
  files: string[],
  message: string,
  andPush = false,
): Promise<GitActionResult> {
  const trimmed = message.trim();
  if (!trimmed) return { ok: false, message: "Commit message is empty" };
  if (files.length === 0) return { ok: false, message: "Select at least one file" };

  const gitBase = 'GIT_TERMINAL_PROMPT=0 git --git-dir="$HOME/.local/share/yadm/repo.git" --work-tree="$HOME"';

  try {
    let res;
    if (local) {
      const script = `cd "$HOME" && ${gitBase} add -- "$@" && ${gitBase} commit -F - -- "$@"`;
      res = await perch.exec({
        argv: ["/bin/sh", "-c", script, "--", ...files],
        cwd: "~",
        stdin: trimmed + "\n",
        timeout: 25_000,
      });
    } else {
      const quoted = files.map(shellQuote).join(" ");
      const remoteCmd = `cd "$HOME" && ${gitBase} add -- ${quoted} && ${gitBase} commit -F - -- ${quoted}`;
      res = await perch.exec({
        argv: ["ssh", ...SSH_BASE_ARGS, id, remoteCmd],
        stdin: trimmed + "\n",
        timeout: 25_000,
      });
    }

    if (res.timedOut) return { ok: false, message: "commit timed out" };
    if (res.code !== 0) {
      const detail =
        (res.stderr || res.stdout).trim().split("\n").filter(Boolean).pop() || `exit ${res.code}`;
      return { ok: false, message: detail };
    }

    if (andPush) {
      const pushRes = await runSafeGitAction(id, local, "push");
      if (!pushRes.ok) {
        return { ok: false, message: `Committed, but push failed: ${pushRes.message}` };
      }
      return { ok: true, message: "Committed & pushed" };
    }

    return { ok: true, message: "Committed" };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function formatSyncLabel(m: MachineStatus): string {
  const parts: string[] = [];
  if (m.ahead > 0) parts.push(`↑${m.ahead}`);
  if (m.behind > 0) parts.push(`↓${m.behind}`);
  return parts.join(" ");
}

export function formatCardStatus(m: MachineStatus): string {
  if (m.state === "loading") return "checking…";
  if (m.state === "offline") return m.error ? `offline (${m.error})` : "offline";
  const sync = formatSyncLabel(m);
  if (m.state === "dirty") {
    const mod = `${m.files.length} modified`;
    return sync ? `${mod} · ${sync}` : mod;
  }
  if (m.state === "behind") {
    if (m.behind > 0 && m.ahead > 0) return `↑${m.ahead} ↓${m.behind} diverged`;
    if (m.behind > 0) return `${m.behind} commit${m.behind === 1 ? "" : "s"} behind`;
    return `${m.ahead} commit${m.ahead === 1 ? "" : "s"} ahead`;
  }
  return "clean";
}

export function formatRelativeTime(ts?: number, now = Date.now()): string {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((now - ts) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}
