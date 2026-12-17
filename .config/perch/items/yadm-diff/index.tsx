import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { perch, useAppearance, useEvent, useIcon, useInterval, usePopover, useStore } from "perch";
import { Button, Divider, LogView, Panel, Spinner, TextField } from "perch/ui";
import {
  commitFiles,
  detectLocalHost,
  fetchDiff,
  formatCardStatus,
  formatRelativeTime,
  formatSyncLabel,
  initialStatus,
  orderedFleet,
  probeMachine,
  runSafeGitAction,
  type MachineId,
  type MachineStatus,
  type SafeGitAction,
} from "./fleet";
import { buildFourDotSvg, buildMenuBarIcon } from "./icon";
import {
  cancelNixRun,
  closeNixHerdrTab,
  nixDueLabel,
  nixDueState,
  pollNixRun,
  probeNix,
  sendNixInput,
  shortGen,
  startNixRun,
  type NixAction,
  type NixProbe,
  type NixRunState,
} from "./nix";

/** Local yadm check cadence (fast, no network). */
const LOCAL_POLL_MS = 30_000;
/** Remote SSH check cadence (gentle on cloudflared/ProxyJump). */
const REMOTE_POLL_MS = 120_000;
/** Max diff lines rendered inline in the popover. */
const MAX_DIFF_LINES = 180;

type StatusMap = Partial<Record<MachineId, MachineStatus>>;
type NixProbeMap = Partial<Record<MachineId, NixProbe>>;
type NixRunMap = Partial<Record<MachineId, NixRunState>>;

interface DiffCacheEntry {
  text: string;
  error?: string;
  loading: boolean;
}

export default function App() {
  const appearance = useAppearance();
  const setIcon = useIcon();
  const { visible } = usePopover();

  const [localHost, setLocalHost] = useStore<MachineId>("localHost", "work");
  const [statusMap, setStatusMap, storeLoaded] = useStore<StatusMap>("statusMap", {});
  const [selectedId, setSelectedId] = useState<MachineId | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>({});
  const [diffCache, setDiffCache] = useState<Record<string, DiffCacheEntry>>({});
  const [diffEpoch, setDiffEpoch] = useState(0);
  const diffCacheRef = useRef(diffCache);
  diffCacheRef.current = diffCache;
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);
  const [runningAction, setRunningAction] = useState<{
    id: MachineId;
    action: SafeGitAction | "commit" | "commit-push";
  } | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ id: MachineId; ok: boolean; message: string } | null>(null);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [checkedFiles, setCheckedFiles] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [nixProbes, setNixProbes, nixLoaded] = useStore<NixProbeMap>("nixProbes", {});
  const [nixRefreshingIds, setNixRefreshingIds] = useState<Record<string, boolean>>({});
  // One run per machine, so a fleet-wide `make here` can run on all four at once.
  const [nixRuns, setNixRuns] = useStore<NixRunMap>("nixRuns", {});
  const [nixTails, setNixTails] = useState<Record<string, string>>({});
  const [nixPasswordPrompts, setNixPasswordPrompts] = useState<Record<string, boolean>>({});
  const [nixFeedbackById, setNixFeedbackById] = useState<
    Partial<Record<MachineId, { ok: boolean; message: string }>>
  >({});
  const [fleetNixBusy, setFleetNixBusy] = useState<"pull-all" | "make-here-all" | null>(null);
  const [fleetNixFeedback, setFleetNixFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [fleetPassword, setFleetPassword] = useState("");
  // In-memory only (never persisted): the one sudo password shared by the fleet.
  const [savedPassword, setSavedPassword] = useState("");
  const [fleetPasswordBusy, setFleetPasswordBusy] = useState(false);
  // Machines we've already typed the saved password into (reset on a new submit
  // or when all remote runs end) — prevents re-sending on sudo "try again".
  const autoSentRef = useRef<Set<MachineId>>(new Set());
  const nixProbesRef = useRef<NixProbeMap>(nixProbes);
  nixProbesRef.current = nixProbes;
  const nixRunsRef = useRef<NixRunMap>(nixRuns);
  nixRunsRef.current = nixRuns;
  const updateNixRuns = useCallback((updater: (prev: NixRunMap) => NixRunMap) => {
    const next = updater(nixRunsRef.current);
    nixRunsRef.current = next;
    setNixRuns(next);
  }, [setNixRuns]);

  const statusRef = useRef<StatusMap>(statusMap);
  statusRef.current = statusMap;

  const localHostRef = useRef<MachineId>(localHost);
  localHostRef.current = localHost;

  // Detect which fleet machine this Mac is once on mount.
  useEffect(() => {
    void detectLocalHost().then((detected) => {
      if (detected !== localHostRef.current) {
        setLocalHost(detected);
      }
    });
  }, [setLocalHost]);

  const fleetOrder = useMemo(() => orderedFleet(localHost), [localHost]);

  const machines: MachineStatus[] = useMemo(
    () =>
      fleetOrder.map((id) => {
        const stored = statusMap[id];
        if (stored) return { ...stored, local: id === localHost };
        return initialStatus(id, id === localHost);
      }),
    [fleetOrder, statusMap, localHost],
  );

  const activeMachineId: MachineId = useMemo(() => {
    if (selectedId && fleetOrder.includes(selectedId)) return selectedId;
    const firstDirty = machines.find((m) => m.state === "dirty");
    return firstDirty?.id ?? fleetOrder[0];
  }, [selectedId, fleetOrder, machines]);

  const activeMachine = useMemo(
    () => machines.find((m) => m.id === activeMachineId) ?? machines[0],
    [machines, activeMachineId],
  );

  const activeFilePath = useMemo(() => {
    if (activeMachine.files.length === 0) return null;
    if (selectedFile && activeMachine.files.some((f) => f.path === selectedFile)) {
      return selectedFile;
    }
    return activeMachine.files[0].path;
  }, [activeMachine, selectedFile]);

  const probeIds = useCallback(
    async (ids: MachineId[]) => {
      if (ids.length === 0) return;
      setRefreshingIds((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = true;
        return next;
      });

      const currentLocal = localHostRef.current;
      try {
        const results = await Promise.all(
          ids.map((id) => probeMachine(id, id === currentLocal, statusRef.current[id])),
        );
        setStatusMap((prev) => {
          const next = { ...prev };
          for (const r of results) next[r.id] = r;
          return next;
        });
        // Clear cached diffs for refreshed machines so next view fetches fresh hunks.
        setDiffCache((prev) => {
          const next = { ...prev };
          for (const key of Object.keys(next)) {
            if (ids.some((id) => key.startsWith(`${id}:`))) {
              delete next[key];
            }
          }
          return next;
        });
        setDiffEpoch((n) => n + 1);
      } finally {
        setRefreshingIds((prev) => {
          const next = { ...prev };
          for (const id of ids) delete next[id];
          return next;
        });
      }
    },
    [setStatusMap],
  );

  // Nix probe: is `make here` due on a machine? (derivation vs live generation)
  const probeNixIds = useCallback(
    async (ids: MachineId[]) => {
      if (ids.length === 0) return;
      setNixRefreshingIds((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = true;
        return next;
      });
      const currentLocal = localHostRef.current;
      try {
        const results = await Promise.all(
          ids.map((id) => probeNix(id, id === currentLocal)),
        );
        setNixProbes((prev) => {
          const next = { ...prev };
          for (const r of results) next[r.probe.id] = r.probe;
          return next;
        });
      } finally {
        setNixRefreshingIds((prev) => {
          const next = { ...prev };
          for (const id of ids) delete next[id];
          return next;
        });
      }
    },
    [setNixProbes],
  );

  // Nix probes run a real `nix eval` on each machine (3-8s) — refresh gently and
  // only while the popover is open (or on demand via the Refresh button).
  useInterval(
    () => {
      if (!storeLoaded || !nixLoaded) return;
      void probeNixIds([localHostRef.current]);
    },
    60_000,
    { whileHidden: false, immediate: false },
  );

  // Initial Nix probe once stored state loads: local first, then remotes.
  const didInitNixRef = useRef(false);
  useEffect(() => {
    if (!storeLoaded || !nixLoaded || didInitNixRef.current) return;
    didInitNixRef.current = true;
    const order = orderedFleet(localHostRef.current);
    void probeNixIds([order[0]]).then(() => void probeNixIds(order.slice(1)));
  }, [storeLoaded, nixLoaded, probeNixIds]);

  // Gentle periodic Nix re-probe across the fleet (nix eval is seconds per box).
  const NIX_POLL_MS = 10 * 60_000;
  useInterval(
    () => {
      if (!storeLoaded || !nixLoaded) return;
      const order = orderedFleet(localHostRef.current);
      const now = Date.now();
      const stale = order.filter((id) => {
        const p = nixProbesRef.current[id];
        return !p || !p.checkedAt || now - p.checkedAt > NIX_POLL_MS - 30_000;
      });
      if (stale.length > 0) void probeNixIds(stale);
    },
    NIX_POLL_MS,
    { immediate: false },
  );

  // Poll every running Nix run (one per machine) while any is running.
  useInterval(
    () => {
      const running = Object.values(nixRunsRef.current).filter(
        (r): r is NixRunState => Boolean(r) && r!.phase === "running",
      );
      if (running.length === 0) return;
      return (async () => {
        await Promise.all(
          running.map(async (run) => {
            const poll = await pollNixRun(run);
            // A poll that lands after the run was cancelled/finished is stale — drop it.
            const cur = nixRunsRef.current[run.machine];
            if (!cur || cur.startedAt !== run.startedAt || cur.phase !== "running") return;
            setNixTails((prev) => ({ ...prev, [run.machine]: poll.text }));
            setNixPasswordPrompts((prev) => ({ ...prev, [run.machine]: poll.passwordPrompt }));
            if (poll.phase !== "running") {
              const finished: NixRunState = {
                ...cur,
                phase: poll.phase,
                exitCode: poll.exitCode ?? null,
                finishedAt: Date.now(),
                tail: poll.text.slice(-4000),
              };
              updateNixRuns((prev) => {
                const latest = prev[run.machine];
                if (!latest || latest.startedAt !== run.startedAt || latest.phase !== "running") return prev;
                return { ...prev, [run.machine]: finished };
              });
              setNixPasswordPrompts((prev) => ({ ...prev, [run.machine]: false }));
              setNixFeedbackById((prev) => ({
                ...prev,
                [run.machine]:
                  poll.phase === "succeeded"
                    ? { ok: true, message: "make here succeeded" }
                    : poll.phase === "failed"
                      ? { ok: false, message: `make here failed (exit ${poll.exitCode ?? "?"})` }
                      : { ok: true, message: "cancelled" },
              }));
              void probeIds([run.machine]);
              void probeNixIds([run.machine]);
            }
          }),
        );
      })();
    },
    1500,
  );

  // Poll this Mac frequently (cheap, local git).
  useInterval(() => {
    if (!storeLoaded) return;
    void probeIds([localHostRef.current]);
  }, LOCAL_POLL_MS);

  // Poll remote fleet boxes gently.
  useInterval(() => {
    if (!storeLoaded) return;
    const remotes = orderedFleet(localHostRef.current).slice(1);
    void probeIds(remotes);
  }, REMOTE_POLL_MS);

  // Initial probe once stored state finishes loading.
  const didInitRef = useRef(false);
  useEffect(() => {
    if (!storeLoaded || didInitRef.current) return;
    didInitRef.current = true;
    void probeIds(orderedFleet(localHostRef.current));
  }, [storeLoaded, probeIds]);

  // Refresh stale machines when the popover opens.
  useEvent("show", () => {
    setNowTick(Date.now());
    const now = Date.now();
    const order = orderedFleet(localHostRef.current);
    const stale = order.filter((id) => {
      const m = statusRef.current[id];
      if (!m || !m.checkedAt) return true;
      const maxAge = id === localHostRef.current ? 15_000 : 60_000;
      return now - m.checkedAt > maxAge;
    });
    if (stale.length > 0) void probeIds(stale);
    // Nix probes are expensive (real `nix eval`); refresh ones older than 10 min on open.
    const nixStale = order.filter((id) => {
      const p = nixProbesRef.current[id];
      return !p || !p.checkedAt || now - p.checkedAt > 10 * 60_000;
    });
    if (nixStale.length > 0) void probeNixIds(nixStale);
  });

  // Update relative timestamps while popover is visible.
  useInterval(() => setNowTick(Date.now()), 15_000, { whileHidden: false, immediate: false });

  // Drive the 2×2 menu-bar icon (dots = yadm state, violet ring = make here due).
  useEffect(() => {
    setIcon(buildMenuBarIcon(machines, appearance, nixProbes));
  }, [machines, appearance, nixProbes, setIcon]);

  // Lazily fetch the selected file's diff when the popover is open.
  const diffKey = activeFilePath ? `${activeMachine.id}:${activeFilePath}` : null;
  const activeDiff = diffKey ? diffCache[diffKey] : undefined;

  useEffect(() => {
    if (!visible || !diffKey || !activeFilePath || activeMachine.state !== "dirty") return;
    if (diffCacheRef.current[diffKey]) return;

    let cancelled = false;
    setDiffCache((prev) => ({
      ...prev,
      [diffKey]: { text: "", loading: true },
    }));

    void fetchDiff(activeMachine.id, activeMachine.local, activeFilePath).then((res) => {
      if (cancelled) return;
      setDiffCache((prev) => ({
        ...prev,
        [diffKey]: { text: res.text, error: res.error, loading: false },
      }));
    });

    return () => {
      cancelled = true;
    };
  }, [visible, diffKey, activeFilePath, activeMachine.id, activeMachine.local, activeMachine.state, diffEpoch]);

  const anyRefreshing = Object.keys(refreshingIds).length > 0;

  const summaryText = useMemo(() => {
    const dirty = machines.filter((m) => m.state === "dirty").length;
    const behind = machines.filter((m) => m.state === "behind").length;
    const clean = machines.filter((m) => m.state === "clean").length;
    const offline = machines.filter((m) => m.state === "offline").length;
    const loading = machines.filter((m) => m.state === "loading").length;
    const nixDue = machines.filter((m) => nixDueState(nixProbes[m.id]) === "due").length;
    const nixDueAfterPull = machines.filter((m) => nixDueState(nixProbes[m.id]) === "due-after-pull").length;
    const nixDueTotal = nixDue + nixDueAfterPull;

    if (loading === machines.length) return "checking fleet…";

    const parts: string[] = [];
    if (dirty > 0) parts.push(`${dirty} dirty`);
    if (behind > 0) parts.push(`${behind} out of sync`);
    if (clean > 0) parts.push(`${clean} clean`);
    if (offline > 0) parts.push(`${offline} offline`);
    if (nixDueTotal > 0) {
      parts.push(`${nixDueTotal} nix due${nixDueAfterPull > 0 && nixDue === 0 ? " after pull" : ""}`);
    }

    const latestCheck = Math.max(0, ...machines.map((m) => m.checkedAt || 0));
    if (latestCheck > 0) parts.push(formatRelativeTime(latestCheck, nowTick));
    return parts.join(" · ");
  }, [machines, nowTick, nixProbes]);

  const flashCopied = (label: string) => {
    setCopiedLabel(label);
    setTimeout(() => setCopiedLabel((curr) => (curr === label ? null : curr)), 1200);
  };

  const handleCopyDiff = async () => {
    if (activeDiff?.text) {
      await perch.clipboard.write(activeDiff.text);
      flashCopied("diff");
      return;
    }
    const res = await fetchDiff(activeMachine.id, activeMachine.local, activeFilePath ?? undefined);
    if (res.text) {
      await perch.clipboard.write(res.text);
      flashCopied("diff");
    }
  };

  const handleCopySsh = async () => {
    const cmd = activeMachine.local
      ? "git --git-dir=~/.local/share/yadm/repo.git --work-tree=~ diff"
      : `ssh ${activeMachine.id} 'yadm diff'`;
    await perch.clipboard.write(cmd);
    flashCopied("ssh");
  };

  const openCommitComposer = (machine: MachineStatus) => {
    const initial: Record<string, boolean> = {};
    for (const f of machine.files) initial[f.path] = true;
    setCheckedFiles(initial);
    setCommitMsg("");
    setActionFeedback(null);
    setCommitOpen(true);
  };

  const closeCommitComposer = () => {
    setCommitOpen(false);
    setCommitMsg("");
  };

  const selectedCommitPaths = useMemo(
    () => activeMachine.files.filter((f) => checkedFiles[f.path] !== false).map((f) => f.path),
    [activeMachine.files, checkedFiles],
  );

  const handleCommit = async (andPush: boolean) => {
    if (runningAction) return;
    const msg = commitMsg.trim();
    if (!msg || selectedCommitPaths.length === 0) return;

    const machine = activeMachine;
    setActionFeedback(null);
    setRunningAction({ id: machine.id, action: andPush ? "commit-push" : "commit" });
    try {
      const res = await commitFiles(machine.id, machine.local, selectedCommitPaths, msg, andPush);
      setActionFeedback({ id: machine.id, ok: res.ok, message: res.message });
      if (res.ok) {
        closeCommitComposer();
        await probeIds([machine.id]);
        setTimeout(() => {
          setActionFeedback((curr) =>
            curr && curr.id === machine.id && curr.ok && curr.message === res.message ? null : curr,
          );
        }, 3000);
      } else if (res.message.startsWith("Committed,")) {
        closeCommitComposer();
        await probeIds([machine.id]);
      }
    } finally {
      setRunningAction(null);
    }
  };

  const handleGitAction = async (machine: MachineStatus, action: SafeGitAction) => {
    if (runningAction) return;
    setActionFeedback(null);
    setRunningAction({ id: machine.id, action });
    try {
      const res = await runSafeGitAction(machine.id, machine.local, action);
      setActionFeedback({ id: machine.id, ok: res.ok, message: res.message });
      if (res.ok) {
        await probeIds([machine.id]);
        void probeNixIds([machine.id]);
        setTimeout(() => {
          setActionFeedback((curr) =>
            curr && curr.id === machine.id && curr.ok && curr.message === res.message ? null : curr,
          );
        }, 3000);
      }
    } finally {
      setRunningAction(null);
    }
  };

  const activeNixProbe = nixProbes[activeMachine.id];
  const activeNixDue = nixDueState(activeNixProbe);
  const activeNixRun = nixRuns[activeMachine.id] ?? null;
  const nixRunningHere = activeNixRun?.phase === "running";
  const nixAnyRunning = fleetOrder.some((id) => nixRuns[id]?.phase === "running");
  const nixRunningHereIds = fleetOrder.filter((id) => nixRuns[id]?.phase === "running");
  const activeNixTail = nixTails[activeMachine.id] ?? "";
  const activeNixFeedback = nixFeedbackById[activeMachine.id] ?? null;
  // Remote runs need the shared sudo password; local runs use Perch's own prompt.
  const remoteRunningIds = fleetOrder.filter((id) => {
    const r = nixRuns[id];
    return r?.phase === "running" && r.mode !== "local-run";
  });
  const remoteRunningKey = remoteRunningIds.join(",");
  // Remote runs whose output is sitting at a password prompt (herdr and pty modes).
  const nixWaitingPasswordIds = fleetOrder.filter(
    (id) =>
      nixRuns[id]?.phase === "running" &&
      nixRuns[id]?.mode !== "local-run" &&
      Boolean(nixPasswordPrompts[id]),
  );
  const waitingPasswordKey = nixWaitingPasswordIds.join(",");
  const fleetNixAnyDue = fleetOrder.some((id) => {
    const s = nixDueState(nixProbes[id]);
    return s === "due" || s === "due-after-pull";
  });
  // Reserve the run-panel slot whenever any machine has a run, so switching
  // between a machine with a run and one without never resizes the popover.
  const anyNixRunSlot = fleetOrder.some((id) => Boolean(nixRuns[id]));

  const handleRefreshNix = async (id: MachineId) => {
    await probeNixIds([id]);
  };

  const setNixFeedback = (id: MachineId, feedback: { ok: boolean; message: string } | null) => {
    setNixFeedbackById((prev) => {
      const next = { ...prev };
      if (feedback) next[id] = feedback;
      else delete next[id];
      return next;
    });
  };

  const startOneNixRun = async (machine: MachineStatus, action: NixAction): Promise<boolean> => {
    const res = await startNixRun(machine.id, machine.local, action, nixProbesRef.current[machine.id]);
    if (!res.ok || !res.run) {
      setNixFeedback(machine.id, { ok: false, message: res.message });
      return false;
    }
    updateNixRuns((prev) => ({ ...prev, [machine.id]: res.run! }));
    setNixTails((prev) => ({ ...prev, [machine.id]: "" }));
    setNixPasswordPrompts((prev) => ({ ...prev, [machine.id]: false }));
    autoSentRef.current.delete(machine.id);
    const modeNote =
      res.run.mode === "herdr" ? "in a herdr tab" : res.run.mode === "pty" ? "detached" : "tracked run";
    setNixFeedback(machine.id, { ok: true, message: `make here started (${modeNote})` });
    return true;
  };

  const handleStartNix = async (machine: MachineStatus, action: NixAction) => {
    if (nixRunsRef.current[machine.id]?.phase === "running") return;
    await startOneNixRun(machine, action);
  };

  const handleCancelNix = async (machineId: MachineId) => {
    const run = nixRunsRef.current[machineId];
    if (!run || run.phase !== "running") return;
    setNixFeedback(machineId, { ok: true, message: "cancelling…" });
    // Mark it cancelled *before* the stop lands: the next poll would otherwise
    // see the closed herdr tab / dead runner and call it failed.
    const cancelled: NixRunState = {
      ...run,
      phase: "cancelled",
      finishedAt: Date.now(),
      tail: (nixTails[machineId] || run.tail || "").slice(-4000),
    };
    updateNixRuns((prev) => ({ ...prev, [machineId]: cancelled }));
    await cancelNixRun(run);
    setNixFeedback(machineId, { ok: true, message: "cancelled" });
  };

  const handleDismissNixRun = async (machineId: MachineId) => {
    const run = nixRunsRef.current[machineId];
    // A finished herdr run leaves its tab behind; dismissing it closes the tab.
    if (run && run.mode === "herdr" && run.phase !== "running") {
      void closeNixHerdrTab(run);
    }
    updateNixRuns((prev) => {
      const next = { ...prev };
      delete next[machineId];
      return next;
    });
    setNixTails((prev) => ({ ...prev, [machineId]: "" }));
    setNixPasswordPrompts((prev) => ({ ...prev, [machineId]: false }));
    autoSentRef.current.delete(machineId);
    setNixFeedback(machineId, null);
  };

  /** Type the password into a set of machines' prompts; returns failures. */
  const sendPasswordTo = async (ids: MachineId[], password: string) => {
    const results = await Promise.all(
      ids.map(async (id) => {
        const run = nixRunsRef.current[id];
        if (!run || run.phase !== "running") return { id, ok: false, message: "not running" };
        try {
          const res = await sendNixInput(run, password);
          return { id, ok: res.ok, message: res.message };
        } catch (err) {
          return { id, ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
    const okIds = results.filter((r) => r.ok).map((r) => r.id);
    if (okIds.length > 0) {
      setNixPasswordPrompts((prev) => {
        const next = { ...prev };
        for (const id of okIds) next[id] = false;
        return next;
      });
    }
    return { okIds, failed: results.filter((r) => !r.ok) };
  };

  /**
   * One password entry drives every remote machine: it is kept in memory for
   * this popover session (never stored), typed into whichever machines are
   * waiting now, and auto-sent when the others reach their prompt.
   */
  const handleSendFleetPassword = async () => {
    if (fleetPasswordBusy || fleetPassword.length === 0) return;
    const password = fleetPassword;
    setFleetPasswordBusy(true);
    setFleetNixFeedback(null);
    try {
      setSavedPassword(password);
      setFleetPassword("");
      // A fresh entry is also a retry: allow sending again to machines already tried.
      autoSentRef.current = new Set();
      const waiting = fleetOrder.filter((id) => {
        const run = nixRunsRef.current[id];
        return run?.phase === "running" && run.mode !== "local-run" && Boolean(nixPasswordPrompts[id]);
      });
      for (const id of waiting) autoSentRef.current.add(id);
      if (waiting.length === 0) {
        setFleetNixFeedback({ ok: true, message: "Password saved — will be sent when a machine prompts" });
        return;
      }
      const { okIds, failed } = await sendPasswordTo(waiting, password);
      setFleetNixFeedback(
        failed.length === 0
          ? { ok: true, message: `Password sent to ${okIds.join(", ")}` }
          : {
              ok: false,
              message: `Sent to ${okIds.join(", ") || "none"}; failed: ${failed.map((f) => `${f.id}: ${f.message}`).join("; ")}`,
            },
      );
    } finally {
      setFleetPasswordBusy(false);
    }
  };

  // Auto-send the saved (in-memory) password to any machine that newly reaches
  // its prompt. Machines already tried are skipped (no retry loop on a wrong pw).
  useEffect(() => {
    if (!savedPassword) return;
    const pending = nixWaitingPasswordIds.filter((id) => !autoSentRef.current.has(id));
    if (pending.length === 0) return;
    for (const id of pending) autoSentRef.current.add(id);
    void (async () => {
      const { okIds, failed } = await sendPasswordTo(pending, savedPassword);
      setFleetNixFeedback(
        failed.length === 0
          ? { ok: true, message: `Password sent to ${okIds.join(", ")}` }
          : {
              ok: false,
              message: `Password failed on ${failed.map((f) => `${f.id} (${f.message})`).join(", ")} — enter it again to retry`,
            },
      );
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingPasswordKey, savedPassword]);

  // Forget the password from memory once no remote run is using it.
  useEffect(() => {
    if (remoteRunningKey === "" && savedPassword) {
      setSavedPassword("");
      autoSentRef.current = new Set();
    }
  }, [remoteRunningKey, savedPassword]);

  // `yadm pull --ff-only` on every machine (sequential, gentle on ssh). */
  const handlePullAll = async () => {
    if (fleetNixBusy) return;
    setFleetNixBusy("pull-all");
    setFleetNixFeedback(null);
    try {
      const results: { id: MachineId; ok: boolean; message: string }[] = [];
      for (const id of fleetOrder) {
        const machine = machines.find((m) => m.id === id);
        if (!machine || machine.state === "offline") {
          results.push({ id, ok: false, message: "offline" });
          continue;
        }
        const res = await runSafeGitAction(id, machine.local, "pull");
        results.push({ id, ok: res.ok, message: res.message });
        setActionFeedback({ id, ok: res.ok, message: res.ok ? "Pulled" : res.message });
      }
      const failed = results.filter((r) => !r.ok);
      const okCount = results.length - failed.length;
      setFleetNixFeedback(
        failed.length === 0
          ? { ok: true, message: `Pulled all ${okCount} machines` }
          : {
              ok: false,
              message: `Pulled ${okCount}/${results.length} · ${failed.map((f) => `${f.id}: ${f.message}`).join("; ")}`,
            },
      );
      await probeIds(fleetOrder);
      void probeNixIds(fleetOrder);
    } finally {
      setFleetNixBusy(null);
    }
  };

  /** Start `make here` on every machine that isn't already running one. */
  const handleMakeHereAll = async () => {
    if (fleetNixBusy) return;
    setFleetNixBusy("make-here-all");
    setFleetNixFeedback(null);
    const results: { id: MachineId; ok: boolean; message: string }[] = [];
    try {
      // Start in parallel; each machine gets its own run slot, so they all proceed at once.
      await Promise.all(
        fleetOrder.map(async (id) => {
          const machine = machines.find((m) => m.id === id);
          if (!machine) return;
          if (machine.state === "offline") {
            results.push({ id, ok: false, message: "offline" });
            return;
          }
          if (nixRunsRef.current[id]?.phase === "running") {
            results.push({ id, ok: true, message: "already running" });
            return;
          }
          // A machine that is behind and not dirty needs a pull first; use the combined action.
          const probe = nixProbesRef.current[id];
          const behind = probe && !probe.error ? probe.behind : machine.behind;
          const ahead = probe && !probe.error ? probe.ahead : machine.ahead;
          const action: NixAction = ahead === 0 && behind > 0 ? "pull-make-here" : "make-here";
          const ok = await startOneNixRun(machine, action);
          results.push({ id, ok, message: ok ? "started" : "failed to start" });
        }),
      );
      const started = results.filter((r) => r.ok && r.message !== "already running").length;
      const already = results.filter((r) => r.message === "already running").length;
      const failed = results.filter((r) => !r.ok);
      setFleetNixFeedback(
        failed.length === 0
          ? { ok: true, message: `make here started on ${started} machines${already ? ` (${already} already running)` : ""}` }
          : {
              ok: false,
              message: `Started ${started}/${results.length} · failed: ${failed.map((f) => f.id).join(", ")}`,
            },
      );
    } finally {
      setFleetNixBusy(null);
    }
  };

  const isDark = appearance === "dark";
  const headerSvg = buildFourDotSvg(machines, appearance, 18, true, nixProbes).svg;
  const syncBadge = formatSyncLabel(activeMachine);
  const branchText = syncBadge ? `${activeMachine.branch} · ${syncBadge}` : activeMachine.branch;

  const parsedDiffLines = useMemo(() => {
    if (!activeDiff?.text) return { lines: [] as string[], truncated: false };
    const raw = activeDiff.text.replace(/\n$/, "").split("\n");
    // Drop verbose git index/header preamble so the hunk starts immediately.
    const firstHunk = raw.findIndex((l) => l.startsWith("@@"));
    const body = firstHunk >= 0 ? raw.slice(firstHunk) : raw;
    if (body.length > MAX_DIFF_LINES) {
      return { lines: body.slice(0, MAX_DIFF_LINES), truncated: true, total: body.length };
    }
    return { lines: body, truncated: false, total: body.length };
  }, [activeDiff?.text]);

  return (
    <Panel gap={10} padding={12}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span
            style={{ display: "inline-flex", flexShrink: 0 }}
            dangerouslySetInnerHTML={{ __html: headerSvg }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.01em" }}>yadm</div>
            <div
              style={{
                fontSize: 11,
                opacity: 0.65,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {summaryText}
            </div>
          </div>
        </div>
        <Button small disabled={anyRefreshing} onClick={() => void probeIds(fleetOrder)}>
          {anyRefreshing ? <Spinner size={12} /> : "↻ Refresh"}
        </Button>
      </div>

      {/* 2×2 Spatial Machine Grid mirroring the 4 menu-bar dots */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 }}>
        {machines.map((m) => {
          const isSelected = m.id === activeMachine.id;
          const isChecking = Boolean(refreshingIds[m.id]);
          const nixRunHere = nixRuns[m.id]?.phase === "running";
          const cardNixDue = nixDueState(nixProbes[m.id]);
          const cardNixDueLabel = nixDueLabel(nixProbes[m.id]);
          const cardNixColor = isDark ? "#c084fc" : "#7c3aed";
          const statusColor =
            m.state === "dirty"
              ? "#f59e0b"
              : m.state === "behind"
                ? "#3b82f6"
                : undefined;
          const cardStatus = formatCardStatus(m);
          const showNixNote =
            cardNixDue === "due" || cardNixDue === "due-after-pull" ? cardNixDueLabel : null;

          return (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setSelectedId(m.id);
                setSelectedFile(null);
                setCommitOpen(false);
              }}
              style={{
                appearance: "none",
                textAlign: "left",
                fontFamily: "inherit",
                color: "inherit",
                background: isSelected
                  ? isDark
                    ? "rgba(59, 130, 246, 0.14)"
                    : "rgba(59, 130, 246, 0.10)"
                  : isDark
                    ? "rgba(255, 255, 255, 0.05)"
                    : "rgba(0, 0, 0, 0.04)",
                border: isSelected
                  ? "1px solid rgba(59, 130, 246, 0.7)"
                  : isDark
                    ? "1px solid rgba(255, 255, 255, 0.09)"
                    : "1px solid rgba(0, 0, 0, 0.09)",
                borderRadius: 8,
                padding: "8px 10px",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 3,
                opacity: m.state === "offline" && !isSelected ? 0.65 : 1,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <Dot state={m.state} isDark={isDark} nixDue={cardNixDue} />
                  <span
                    style={{
                      fontWeight: 600,
                      fontSize: 12.5,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {m.id}
                  </span>
                </span>
                {nixRunHere ? (
                  <Spinner size={10} />
                ) : m.local ? (
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 600,
                      textTransform: "uppercase",
                      letterSpacing: "0.04em",
                      opacity: 0.65,
                      background: isDark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.07)",
                      padding: "1px 5px",
                      borderRadius: 4,
                      flexShrink: 0,
                    }}
                  >
                    this mac
                  </span>
                ) : isChecking ? (
                  <Spinner size={10} />
                ) : null}
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: statusColor,
                  opacity: statusColor ? 1 : 0.62,
                  fontWeight: statusColor ? 500 : 400,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {cardStatus}
                {showNixNote ? (
                  <span style={{ color: cardNixColor, fontWeight: 500 }}>{` · ${showNixNote}`}</span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      {/* Fleet-wide actions — apply to all four machines, not the selected one */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            textTransform: "uppercase",
            letterSpacing: "0.05em",
            opacity: 0.6,
            flexShrink: 0,
            marginRight: "auto",
          }}
        >
          All machines
          {nixAnyRunning ? (
            <span style={{ marginLeft: 6, textTransform: "none", letterSpacing: 0, fontWeight: 500, opacity: 1 }}>
              <Spinner size={10} /> running on {nixRunningHereIds.join(", ")}
            </span>
          ) : null}
        </span>
        <Button
          small
          disabled={Boolean(fleetNixBusy) || nixAnyRunning || machines.every((m) => m.state === "offline")}
          onClick={() => void handlePullAll()}
          title={
            nixAnyRunning
              ? "wait for running make here to finish before pulling"
              : "yadm pull --ff-only on every reachable machine"
          }
        >
          {fleetNixBusy === "pull-all" ? <Spinner size={10} /> : "Pull all"}
        </Button>
        <Button
          small
          variant={fleetNixAnyDue ? "primary" : "secondary"}
          disabled={Boolean(fleetNixBusy) || !nixLoaded}
          onClick={() => void handleMakeHereAll()}
          title="Run make here on every machine (pulls first on machines that are behind)"
        >
          {fleetNixBusy === "make-here-all" ? <Spinner size={10} /> : "make here all"}
        </Button>
      </div>
      {remoteRunningIds.length > 0 ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSendFleetPassword();
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "5px 8px",
            borderRadius: 8,
            border: isDark ? "1px solid rgba(192,132,252,0.35)" : "1px solid rgba(124,58,237,0.35)",
            background: isDark ? "rgba(192,132,252,0.08)" : "rgba(124,58,237,0.06)",
          }}
        >
          <span
            style={{
              fontSize: 10.5,
              color: isDark ? "#c084fc" : "#7c3aed",
              fontWeight: 600,
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            {nixWaitingPasswordIds.length > 0
              ? `Sudo for ${nixWaitingPasswordIds.join(", ")}`
              : `Sudo for ${remoteRunningIds.join(", ")}`}
          </span>
          <input
            type="password"
            value={fleetPassword}
            onChange={(e) => setFleetPassword(e.target.value)}
            disabled={fleetPasswordBusy}
            placeholder={
              savedPassword
                ? "saved in memory — enter again to resend"
                : nixWaitingPasswordIds.length > 0
                  ? "type once — sent to all waiting machines"
                  : "type once — sent as each machine prompts"
            }
            autoComplete="off"
            spellCheck={false}
            style={{
              flex: 1,
              minWidth: 0,
              appearance: "none",
              border: 0,
              outline: "none",
              background: "transparent",
              color: "inherit",
              fontFamily: "var(--p-mono)",
              fontSize: 11,
              padding: "2px 0",
            }}
          />
          <Button small type="submit" disabled={fleetPasswordBusy || fleetPassword.length === 0}>
            {fleetPasswordBusy ? <Spinner size={10} /> : savedPassword ? "Resend" : "Send"}
          </Button>
        </form>
      ) : null}
      {fleetNixFeedback ? (
        <div
          style={{
            fontSize: 10.5,
            color: fleetNixFeedback.ok
              ? isDark
                ? "#4ade80"
                : "#15803d"
              : isDark
                ? "#f87171"
                : "#b91c1c",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={fleetNixFeedback.message}
        >
          {fleetNixFeedback.ok ? "✓" : "✗"} {fleetNixFeedback.message}
        </div>
      ) : null}

      <Divider />

      {/* Selected machine details — fixed-height container so switching machines/files never triggers Perch popover resize overshoot */}
      <div
        style={{
          height: 290,
          display: "flex",
          flexDirection: "column",
          gap: 8,
          minHeight: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexShrink: 0,
          }}
        >
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              opacity: 0.6,
            }}
          >
            {activeMachine.state === "dirty" && commitOpen
              ? `commit on ${activeMachine.id} · ${selectedCommitPaths.length}/${activeMachine.files.length} files`
              : activeMachine.state === "dirty"
                ? `${activeMachine.id} · ${activeMachine.files.length} changed file${activeMachine.files.length === 1 ? "" : "s"}`
                : activeMachine.state === "behind"
                ? `${activeMachine.id} · out of sync`
                : activeMachine.state === "offline"
                  ? `${activeMachine.id} · unreachable`
                  : activeMachine.state === "loading"
                    ? `${activeMachine.id} · checking`
                    : `${activeMachine.id} · clean`}
          </span>
          <span style={{ fontSize: 11, opacity: 0.55, fontFamily: "var(--p-mono)" }}>
            {branchText}
          </span>
        </div>

        {activeMachine.state === "dirty" && activeMachine.files.length > 0 && commitOpen ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, minHeight: 0 }}>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 4,
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                padding: "6px 8px",
                borderRadius: 8,
                background: isDark ? "rgba(0,0,0,0.22)" : "rgba(0,0,0,0.03)",
                border: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid rgba(0,0,0,0.08)",
              }}
            >
              {activeMachine.files.map((f) => {
                const isChecked = checkedFiles[f.path] !== false;
                return (
                  <label
                    key={f.path}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      padding: "3px 4px",
                      borderRadius: 5,
                      cursor: "pointer",
                      fontFamily: "var(--p-mono)",
                      fontSize: 11.5,
                      opacity: isChecked ? 1 : 0.5,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      disabled={runningAction !== null}
                      onChange={(e) =>
                        setCheckedFiles((prev) => ({ ...prev, [f.path]: e.target.checked }))
                      }
                      style={{ margin: 0, accentColor: "var(--p-accent)" }}
                    />
                    <span style={{ color: "#f59e0b", fontWeight: 700, fontSize: 10, width: 12 }}>
                      {f.code}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={f.path}
                    >
                      {f.path}
                    </span>
                    <span style={{ fontSize: 10.5, display: "inline-flex", gap: 4, flexShrink: 0 }}>
                      {f.add > 0 ? <span style={{ color: isDark ? "#4ade80" : "#16a34a" }}>+{f.add}</span> : null}
                      {f.del > 0 ? <span style={{ color: isDark ? "#f87171" : "#dc2626" }}>-{f.del}</span> : null}
                    </span>
                  </label>
                );
              })}
            </div>

            <div style={{ flexShrink: 0 }}>
              <TextField
                label="Commit message"
                value={commitMsg}
                onChange={setCommitMsg}
                placeholder="e.g. zsh: add alias"
                multiline
                rows={3}
                autoFocus
                disabled={runningAction !== null}
                onSubmit={() => void handleCommit(false)}
              />
              <div style={{ fontSize: 10.5, opacity: 0.5, marginTop: 4 }}>
                ⌘Enter to commit · only checked tracked files are staged
              </div>
            </div>
          </div>
        ) : activeMachine.state === "dirty" && activeMachine.files.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1, minHeight: 0 }}>
            {/* File list */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 3,
                maxHeight: 92,
                overflowY: "auto",
                flexShrink: 0,
              }}
            >
              {activeMachine.files.map((f) => {
                const isSelected = f.path === activeFilePath;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedFile(f.path)}
                    style={{
                      appearance: "none",
                      border: isSelected
                        ? isDark
                          ? "1px solid rgba(255,255,255,0.12)"
                          : "1px solid rgba(0,0,0,0.12)"
                        : "1px solid transparent",
                      background: isSelected
                        ? isDark
                          ? "rgba(255,255,255,0.07)"
                          : "rgba(0,0,0,0.055)"
                        : "transparent",
                      color: "inherit",
                      fontFamily: "var(--p-mono)",
                      fontSize: 11.5,
                      padding: "5px 8px",
                      borderRadius: 6,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      gap: 7,
                      textAlign: "left",
                      flexShrink: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        width: 14,
                        textAlign: "center",
                        color: "#f59e0b",
                        flexShrink: 0,
                      }}
                    >
                      {f.code}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                      title={f.path}
                    >
                      {f.path}
                    </span>
                    <span
                      style={{
                        fontSize: 10.5,
                        display: "inline-flex",
                        gap: 4,
                        flexShrink: 0,
                      }}
                    >
                      {f.binary ? (
                        <span style={{ opacity: 0.55 }}>bin</span>
                      ) : (
                        <>
                          {f.add > 0 ? <span style={{ color: isDark ? "#4ade80" : "#16a34a" }}>+{f.add}</span> : null}
                          {f.del > 0 ? <span style={{ color: isDark ? "#f87171" : "#dc2626" }}>-{f.del}</span> : null}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Inline diff box */}
            {activeFilePath ? (
              <div
                style={{
                  background: isDark ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.035)",
                  border: isDark
                    ? "1px solid rgba(255,255,255,0.09)"
                    : "1px solid rgba(0,0,0,0.09)",
                  borderRadius: 8,
                  overflow: "hidden",
                  fontFamily: "var(--p-mono)",
                  fontSize: 11,
                  lineHeight: 1.45,
                  flex: 1,
                  minHeight: 0,
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div
                  style={{
                    padding: "5px 9px",
                    fontSize: 10.5,
                    opacity: 0.65,
                    borderBottom: isDark
                      ? "1px solid rgba(255,255,255,0.08)"
                      : "1px solid rgba(0,0,0,0.08)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexShrink: 0,
                  }}
                >
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {activeFilePath}
                  </span>
                  <span style={{ flexShrink: 0 }}>yadm diff</span>
                </div>

                <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "4px 0" }}>
                  {!activeDiff || activeDiff.loading ? (
                    <div
                      style={{
                        padding: "14px 10px",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        opacity: 0.65,
                        fontFamily: "var(--p-font)",
                        fontSize: 11.5,
                      }}
                    >
                      <Spinner size={12} /> Loading diff…
                    </div>
                  ) : activeDiff.error ? (
                    <div style={{ padding: "10px", color: isDark ? "#f87171" : "#dc2626" }}>
                      {activeDiff.error}
                    </div>
                  ) : parsedDiffLines.lines.length === 0 ? (
                    <div style={{ padding: "10px", opacity: 0.6 }}>
                      (no textual diff — binary or file mode change)
                    </div>
                  ) : (
                    <>
                      {parsedDiffLines.lines.map((line, i) => (
                        <DiffLine key={i} line={line} isDark={isDark} />
                      ))}
                      {parsedDiffLines.truncated ? (
                        <div style={{ padding: "6px 9px", opacity: 0.55, fontStyle: "italic" }}>
                          … truncated ({parsedDiffLines.total - MAX_DIFF_LINES} more lines — use Copy diff)
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "14px 16px",
              textAlign: "center",
              background: isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.035)",
              borderRadius: 8,
              fontSize: 12,
              opacity: 0.78,
            }}
          >
            <div>
              {activeMachine.state === "loading" ? (
                "Checking yadm status…"
              ) : activeMachine.state === "offline" ? (
                <>
                  Couldn’t reach <strong>{activeMachine.id}</strong> via SSH
                  {activeMachine.error ? ` (${activeMachine.error})` : ""}.
                  {activeMachine.lastSeenAt
                    ? ` Last seen ${formatRelativeTime(activeMachine.lastSeenAt, nowTick)}.`
                    : ""}
                </>
              ) : activeMachine.state === "behind" ? (
                activeMachine.ahead > 0 && activeMachine.behind > 0 ? (
                  <>
                    <strong>{activeMachine.id}</strong> has diverged ({formatSyncLabel(activeMachine)}) from{" "}
                    <code>origin/{activeMachine.branch}</code>. Rebase or merge manually in a terminal.
                  </>
                ) : (
                  <>
                    Working tree is clean, and <strong>{activeMachine.id}</strong> is{" "}
                    {formatCardStatus(activeMachine)} vs <code>origin/{activeMachine.branch}</code>.
                  </>
                )
              ) : (
                <>
                  No uncommitted yadm diff on <strong>{activeMachine.id}</strong>. Synced with{" "}
                  <code>origin/{activeMachine.branch}</code>.
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <Divider />

      {/* Nix — is `make here` due on the selected machine, and run it there.
          Fixed body/feedback heights so switching machines never resizes the popover. */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                opacity: 0.6,
                flexShrink: 0,
              }}
            >
              Nix · {activeMachine.id}
            </span>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color:
                  activeNixDue === "due"
                    ? isDark
                      ? "#c084fc"
                      : "#7c3aed"
                    : activeNixDue === "due-after-pull"
                      ? isDark
                        ? "#a78bfa"
                        : "#7c3aed"
                      : undefined,
                opacity: activeNixDue === "current" || activeNixDue === "unknown" ? 0.65 : 1,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
              title={
                activeNixProbe?.evalNowError || activeNixProbe?.evalPullError || activeNixProbe?.error
              }
            >
              {nixDueLabel(activeNixProbe)}
              {activeNixDue === "due-after-pull" && activeNixProbe?.behind
                ? ` ↓${activeNixProbe.behind}`
                : ""}
            </span>
            {nixRefreshingIds[activeMachine.id] ? <Spinner size={10} /> : null}
          </div>
          <Button
            small
            disabled={Boolean(nixRefreshingIds[activeMachine.id])}
            onClick={() => void handleRefreshNix(activeMachine.id)}
            title="Re-evaluate the derivation on this machine and compare to the live generation"
          >
            {nixRefreshingIds[activeMachine.id] ? <Spinner size={10} /> : "↻ Nix"}
          </Button>
        </div>

        {activeNixProbe && !activeNixProbe.error ? (
          <div
            style={{
              fontSize: 10.5,
              opacity: 0.6,
              fontFamily: "var(--p-mono)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              lineHeight: 1.4,
              height: 14,
            }}
            title={`live: ${activeNixProbe.live}\neval: ${activeNixProbe.evalNow}${
              activeNixProbe.evalPull ? `\nafter pull: ${activeNixProbe.evalPull}` : ""
            }`}
          >
            live {shortGen(activeNixProbe.live)}
            {activeNixProbe.evalNow ? ` · eval ${shortGen(activeNixProbe.evalNow)}` : ""}
            {activeNixProbe.evalPull ? ` · pull ${shortGen(activeNixProbe.evalPull)}` : ""}
            {activeNixProbe.behind > 0 ? ` · ↓${activeNixProbe.behind}` : ""}
            {activeNixProbe.dirty > 0 ? ` · ${activeNixProbe.dirty} uncommitted` : ""}
          </div>
        ) : activeNixProbe?.error ? (
          <div
            style={{
              fontSize: 10.5,
              opacity: 0.65,
              color: isDark ? "#f87171" : "#dc2626",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              lineHeight: 1.4,
              height: 14,
            }}
            title={activeNixProbe.error}
          >
            {activeNixProbe.error}
          </div>
        ) : nixLoaded ? (
          <div style={{ fontSize: 10.5, opacity: 0.55, lineHeight: 1.4, height: 14 }}>
            Not checked yet — press ↻ Nix.
          </div>
        ) : (
          <div style={{ height: 14 }} />
        )}

        {/* Fixed-height slot for the run panel / actions when any run exists */}
        <div
          style={{
            height: anyNixRunSlot ? 157 : undefined,
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
        {nixRunningHere && activeNixRun ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              flex: 1,
              minHeight: 0,
              borderRadius: 8,
              overflow: "hidden",
              border: isDark ? "1px solid rgba(255,255,255,0.10)" : "1px solid rgba(0,0,0,0.10)",
              background: isDark ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.035)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "5px 8px",
                fontSize: 10.5,
                opacity: 0.75,
                flexShrink: 0,
                borderBottom: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid rgba(0,0,0,0.08)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <Spinner size={10} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeNixRun.action === "pull-make-here" ? "yadm pull + make here" : "make here"} on{" "}
                  {activeNixRun.machine} ·{" "}
                  {activeNixRun.mode === "herdr"
                    ? "herdr tab"
                    : activeNixRun.mode === "pty"
                      ? "detached pty"
                      : "Perch run"}
                </span>
              </span>
              <Button small variant="destructive" onClick={() => void handleCancelNix(activeMachine.id)}>
                Cancel
              </Button>
            </div>
            <LogView
              text={activeNixTail || "Starting…"}
              follow
              wrap
              style={{
                background: "transparent",
                fontFamily: "var(--p-mono)",
                fontSize: 10.5,
                lineHeight: 1.4,
                padding: "4px 8px 6px",
                flex: 1,
                minHeight: 0,
                maxHeight: "none",
              }}
            />
            {activeNixRun.mode === "local-run" ? (
              <div
                style={{
                  padding: "5px 8px",
                  fontSize: 10.5,
                  opacity: 0.6,
                  flexShrink: 0,
                  borderTop: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid rgba(0,0,0,0.08)",
                }}
              >
                sudo is asked by Perch (Touch ID / dialog)
              </div>
            ) : Boolean(nixPasswordPrompts[activeMachine.id]) ? (
              <div
                style={{
                  padding: "5px 8px",
                  fontSize: 10.5,
                  color: isDark ? "#c084fc" : "#7c3aed",
                  flexShrink: 0,
                  borderTop: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid rgba(0,0,0,0.08)",
                }}
              >
                waiting for the sudo password — enter it once above (All machines)
              </div>
            ) : null}
          </div>
        ) : activeNixRun ? (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              flex: 1,
              minHeight: 0,
              borderRadius: 8,
              overflow: "hidden",
              border: isDark ? "1px solid rgba(255,255,255,0.10)" : "1px solid rgba(0,0,0,0.10)",
              background: isDark ? "rgba(0,0,0,0.28)" : "rgba(0,0,0,0.035)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                padding: "5px 8px",
                fontSize: 10.5,
                flexShrink: 0,
                borderBottom: isDark ? "1px solid rgba(255,255,255,0.08)" : "1px solid rgba(0,0,0,0.08)",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: "50%",
                    background:
                      activeNixRun.phase === "succeeded"
                        ? "#22c55e"
                        : activeNixRun.phase === "cancelled"
                          ? "#9ca3af"
                          : "#ef4444",
                    flexShrink: 0,
                  }}
                />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {activeNixRun.action === "pull-make-here" ? "yadm pull + make here" : "make here"} ·{" "}
                  {activeNixRun.phase}
                  {activeNixRun.exitCode != null ? ` (exit ${activeNixRun.exitCode})` : ""}
                </span>
              </span>
              <Button small onClick={() => void handleDismissNixRun(activeMachine.id)}>
                Dismiss
              </Button>
            </div>
            {activeNixTail || activeNixRun.tail ? (
              <LogView
                text={activeNixTail || activeNixRun.tail || ""}
                follow
                wrap
                style={{
                  background: "transparent",
                  fontFamily: "var(--p-mono)",
                  fontSize: 10.5,
                  lineHeight: 1.4,
                  padding: "4px 8px 6px",
                  flex: 1,
                  minHeight: 0,
                  maxHeight: "none",
                }}
              />
            ) : null}
          </div>
        ) : (
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start", flexWrap: "wrap", flexShrink: 0 }}>
            <Button
              small
              variant={activeNixDue === "due" ? "primary" : "secondary"}
              disabled={!nixLoaded || nixRunningHere || activeMachine.state === "offline"}
              onClick={() => void handleStartNix(activeMachine, "make-here")}
              title={`Run make here on ${activeMachine.id} (${
                activeMachine.local ? "Perch tracked run, sudo via Touch ID" : "detached, survives disconnect"
              })`}
            >
              make here
            </Button>
            {activeMachine.behind > 0 && activeMachine.ahead === 0 ? (
              <Button
                small
                variant={activeNixDue === "due-after-pull" ? "primary" : "secondary"}
                disabled={!nixLoaded || nixRunningHere || activeMachine.state === "offline"}
                onClick={() => void handleStartNix(activeMachine, "pull-make-here")}
                title="yadm pull --ff-only, then make here"
              >
                {`Pull ↓${activeMachine.behind} + make here`}
              </Button>
            ) : null}
          </div>
        )}
        </div>

        <div
          style={{
            height: 14,
            fontSize: 10.5,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            color: activeNixFeedback
              ? activeNixFeedback.ok
                ? isDark
                  ? "#4ade80"
                  : "#15803d"
                : isDark
                  ? "#f87171"
                  : "#b91c1c"
              : undefined,
          }}
          title={activeNixFeedback?.message}
        >
          {activeNixFeedback ? `${activeNixFeedback.ok ? "✓" : "✗"} ${activeNixFeedback.message}` : ""}
        </div>
      </div>

      {/* Footer — fixed minHeight so buttons appearing/disappearing never change popover height */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: 11,
          minHeight: 20,
          paddingTop: 2,
        }}
      >
        <span
          style={{
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            opacity: actionFeedback?.id === activeMachine.id ? 1 : 0.55,
            color:
              actionFeedback?.id === activeMachine.id
                ? actionFeedback.ok
                  ? isDark
                    ? "#4ade80"
                    : "#15803d"
                  : isDark
                    ? "#f87171"
                    : "#b91c1c"
                : undefined,
            cursor: actionFeedback?.id === activeMachine.id && !actionFeedback.ok ? "pointer" : undefined,
          }}
          title={actionFeedback?.id === activeMachine.id ? actionFeedback.message : undefined}
          onClick={() => {
            if (actionFeedback?.id === activeMachine.id && !actionFeedback.ok) {
              setActionFeedback(null);
            }
          }}
        >
          {actionFeedback?.id === activeMachine.id
            ? `${actionFeedback.ok ? "✓" : "✗"} ${actionFeedback.message}`
            : activeMachine.checkedAt
              ? `Checked ${formatRelativeTime(activeMachine.checkedAt, nowTick)}`
              : "Waiting for check…"}
        </span>
        <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
          {activeMachine.state === "offline" ? (
            <Button
              small
              disabled={Boolean(refreshingIds[activeMachine.id])}
              onClick={() => void probeIds([activeMachine.id])}
            >
              Retry SSH
            </Button>
          ) : activeMachine.state === "loading" ? null : (
            <>
              {activeMachine.state === "dirty" && commitOpen ? (
                <>
                  <Button small disabled={runningAction !== null} onClick={closeCommitComposer}>
                    Cancel
                  </Button>
                  <Button
                    small
                    variant={activeMachine.behind > 0 ? "primary" : "secondary"}
                    disabled={
                      runningAction !== null ||
                      commitMsg.trim().length === 0 ||
                      selectedCommitPaths.length === 0
                    }
                    onClick={() => void handleCommit(false)}
                  >
                    {runningAction?.id === activeMachine.id && runningAction.action === "commit" ? (
                      <Spinner size={10} />
                    ) : (
                      "Commit"
                    )}
                  </Button>
                  {activeMachine.behind === 0 ? (
                    <Button
                      small
                      variant="primary"
                      disabled={
                        runningAction !== null ||
                        commitMsg.trim().length === 0 ||
                        selectedCommitPaths.length === 0
                      }
                      onClick={() => void handleCommit(true)}
                    >
                      {runningAction?.id === activeMachine.id &&
                      runningAction.action === "commit-push" ? (
                        <Spinner size={10} />
                      ) : (
                        "Commit & Push"
                      )}
                    </Button>
                  ) : null}
                </>
              ) : activeMachine.state === "dirty" ? (
                <>
                  {!activeMachine.local ? (
                    <Button small onClick={() => void handleCopySsh()}>
                      {copiedLabel === "ssh" ? "✓ Copied" : `Copy ssh ${activeMachine.id}`}
                    </Button>
                  ) : null}
                  <Button small onClick={() => void handleCopyDiff()}>
                    {copiedLabel === "diff" ? "✓ Copied" : "Copy diff"}
                  </Button>
                  <Button
                    small
                    variant={activeMachine.ahead > 0 && activeMachine.behind === 0 ? "secondary" : "primary"}
                    disabled={runningAction !== null}
                    onClick={() => openCommitComposer(activeMachine)}
                  >
                    Commit…
                  </Button>
                </>
              ) : (
                <>
                  {activeMachine.ahead > 0 && activeMachine.behind > 0 && !activeMachine.local ? (
                    <Button small onClick={() => void handleCopySsh()}>
                      {copiedLabel === "ssh" ? "✓ Copied" : `Copy ssh ${activeMachine.id}`}
                    </Button>
                  ) : null}
                  <Button
                    small
                    disabled={runningAction !== null}
                    onClick={() => void handleGitAction(activeMachine, "fetch")}
                  >
                    {runningAction?.id === activeMachine.id && runningAction.action === "fetch" ? (
                      <Spinner size={10} />
                    ) : (
                      "Fetch"
                    )}
                  </Button>
                </>
              )}
              {!commitOpen && activeMachine.ahead > 0 && activeMachine.behind === 0 ? (
                <Button
                  small
                  variant="primary"
                  disabled={runningAction !== null}
                  onClick={() => void handleGitAction(activeMachine, "push")}
                >
                  {runningAction?.id === activeMachine.id && runningAction.action === "push" ? (
                    <Spinner size={10} />
                  ) : (
                    `Push ↑${activeMachine.ahead}`
                  )}
                </Button>
              ) : null}
              {activeMachine.behind > 0 && activeMachine.ahead === 0 && activeMachine.state !== "dirty" ? (
                <Button
                  small
                  variant="primary"
                  disabled={runningAction !== null}
                  onClick={() => void handleGitAction(activeMachine, "pull")}
                >
                  {runningAction?.id === activeMachine.id && runningAction.action === "pull" ? (
                    <Spinner size={10} />
                  ) : (
                    `Pull ↓${activeMachine.behind}`
                  )}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

function Dot({
  state,
  isDark,
  nixDue,
}: {
  state: MachineStatus["state"];
  isDark: boolean;
  nixDue?: "current" | "due" | "due-after-pull" | "unknown";
}) {
  const ringColor = isDark ? "#c084fc" : "#7c3aed";
  const hasRing = nixDue === "due" || nixDue === "due-after-pull";
  if (state === "offline" || state === "loading") {
    return (
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: "50%",
          border: isDark ? "1.5px solid rgba(255,255,255,0.34)" : "1.5px solid rgba(0,0,0,0.30)",
          flexShrink: 0,
          boxSizing: "border-box",
        }}
      />
    );
  }
  const bg =
    state === "dirty"
      ? "#f59e0b"
      : state === "behind"
        ? "#3b82f6"
        : isDark
          ? "rgba(255,255,255,0.42)"
          : "rgba(0,0,0,0.38)";
  const dot = (
    <span
      style={{
        width: 8,
        height: 8,
        borderRadius: "50%",
        background: bg,
        flexShrink: 0,
      }}
    />
  );
  if (!hasRing) return dot;
  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 14,
        height: 14,
        flexShrink: 0,
        margin: -3,
      }}
      title={nixDue === "due-after-pull" ? "make here due after pull" : "make here due"}
    >
      <span
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: "50%",
          border: `1.5px ${nixDue === "due-after-pull" ? "dashed" : "solid"} ${ringColor}`,
          boxSizing: "border-box",
        }}
      />
      {dot}
    </span>
  );
}

function DiffLine({ line, isDark }: { line: string; isDark: boolean }) {
  const isHunk = line.startsWith("@@");
  const isAdd = line.startsWith("+") && !line.startsWith("+++");
  const isDel = line.startsWith("-") && !line.startsWith("---");

  const bg = isAdd
    ? isDark
      ? "rgba(34, 197, 94, 0.16)"
      : "rgba(22, 163, 74, 0.12)"
    : isDel
      ? isDark
        ? "rgba(239, 68, 68, 0.16)"
        : "rgba(220, 38, 38, 0.12)"
      : "transparent";

  const color = isHunk
    ? isDark
      ? "#60a5fa"
      : "#2563eb"
    : isAdd
      ? isDark
        ? "#4ade80"
        : "#15803d"
      : isDel
        ? isDark
          ? "#f87171"
          : "#b91c1c"
        : undefined;

  return (
    <div
      style={{
        padding: "0 9px",
        whiteSpace: "pre",
        background: bg,
        color,
        opacity: !isHunk && !isAdd && !isDel ? 0.65 : 1,
      }}
    >
      {line || " "}
    </div>
  );
}
