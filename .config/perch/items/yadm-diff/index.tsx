import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { perch, useAppearance, useEvent, useIcon, useInterval, usePopover, useStore } from "perch";
import { Button, Divider, Panel, Spinner, TextField } from "perch/ui";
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

/** Local yadm check cadence (fast, no network). */
const LOCAL_POLL_MS = 30_000;
/** Remote SSH check cadence (gentle on cloudflared/ProxyJump). */
const REMOTE_POLL_MS = 120_000;
/** Max diff lines rendered inline in the popover. */
const MAX_DIFF_LINES = 180;

type StatusMap = Partial<Record<MachineId, MachineStatus>>;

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
  });

  // Update relative timestamps while popover is visible.
  useInterval(() => setNowTick(Date.now()), 15_000, { whileHidden: false, immediate: false });

  // Drive the 2×2 menu-bar icon.
  useEffect(() => {
    setIcon(buildMenuBarIcon(machines, appearance));
  }, [machines, appearance, setIcon]);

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

    if (loading === machines.length) return "checking fleet…";

    const parts: string[] = [];
    if (dirty > 0) parts.push(`${dirty} dirty`);
    if (behind > 0) parts.push(`${behind} out of sync`);
    if (clean > 0) parts.push(`${clean} clean`);
    if (offline > 0) parts.push(`${offline} offline`);

    const latestCheck = Math.max(0, ...machines.map((m) => m.checkedAt || 0));
    if (latestCheck > 0) parts.push(formatRelativeTime(latestCheck, nowTick));
    return parts.join(" · ");
  }, [machines, nowTick]);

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

  const isDark = appearance === "dark";
  const headerSvg = buildFourDotSvg(machines, appearance, 18, true).svg;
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
          const statusColor =
            m.state === "dirty"
              ? "#f59e0b"
              : m.state === "behind"
                ? "#3b82f6"
                : undefined;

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
                  <Dot state={m.state} isDark={isDark} />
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
                {m.local ? (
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
                {formatCardStatus(m)}
              </div>
            </button>
          );
        })}
      </div>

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

function Dot({ state, isDark }: { state: MachineStatus["state"]; isDark: boolean }) {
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
  return (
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
