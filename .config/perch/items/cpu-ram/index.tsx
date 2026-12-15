import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useIcon, useInterval } from "perch";
import { Badge, Divider, Panel, Sparkline, Stat, Toolbar } from "perch/ui";
import { readSystem, readUsage, type SysInfo, type Usage } from "./sample";

/** Samples kept for the popover charts: 90 × 2 s = 3 minutes. */
const HISTORY = 90;
/** Sampling period. Each sample is one ~1 s iostat window plus a vm_stat, so this is cheap. */
const INTERVAL = 2000;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function App() {
  const [sys, setSys] = useState<SysInfo>();
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState<string>();
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  const [memHistory, setMemHistory] = useState<number[]>([]);

  const sysRef = useRef<SysInfo | null>(null);
  const setIcon = useIcon();

  // Runs from app launch, so the menu-bar icon is live even before the popover is first opened.
  useInterval(async () => {
    try {
      if (!sysRef.current) {
        sysRef.current = await readSystem();
        setSys(sysRef.current);
      }
      const u = await readUsage(sysRef.current);
      setUsage(u);
      setError(undefined);
      setCpuHistory((h) => [...h, u.cpu].slice(-HISTORY));
      setMemHistory((h) => [...h, u.mem].slice(-HISTORY));
    } catch (e) {
      // Keep the last good charts, but say plainly that this sample failed.
      setError(errorText(e));
    }
  }, INTERVAL);

  // The icon is text only: a chip glyph, then both percentages. The graphs live in the popover.
  // `image: null` is required — `useIcon` merges fields, so omitting it would keep the old graph.
  useEffect(() => {
    const hot = (n?: number) => n !== undefined && n >= 90;

    if (error) {
      setIcon({ symbol: "cpu", image: null, text: "–", tooltip: `CPU & RAM unavailable: ${error}` });
      return;
    }
    if (usage === undefined) {
      setIcon({ symbol: "cpu", image: null, text: "…" });
      return;
    }

    setIcon({
      symbol: "cpu",
      image: null,
      text: `${Math.round(usage.cpu)}%  ${Math.round(usage.mem)}%`,
      tooltip: `CPU ${usage.cpu.toFixed(0)}%  ·  Memory ${usage.mem.toFixed(0)}%`,
      color: hot(usage.cpu) || hot(usage.mem) ? "red" : null,
    });
  }, [usage, error, setIcon]);

  const chips = sys ? <Badge tone="gray">{sys.cores} cores</Badge> : null;

  return (
    <Panel gap={10}>
      <Toolbar
        title="CPU & RAM"
        subtitle={sys ? `${sys.chip} · ${gb(sys.memTotal)} GB` : "Reading…"}
      >
        {chips}
      </Toolbar>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <div>
          <Stat
            label="CPU"
            value={usage ? Math.round(usage.cpu) : "–"}
            unit={usage ? "%" : undefined}
            tone={usage && usage.cpu >= 90 ? "red" : undefined}
          />
          <Sparkline
            data={cpuHistory}
            min={0}
            max={100}
            height={48}
            tone={usage && usage.cpu >= 90 ? "red" : "accent"}
            style={{ marginTop: 6 }}
          />
        </div>
        <div>
          <Stat
            label="Memory"
            value={usage ? Math.round(usage.mem) : "–"}
            unit={usage ? "%" : undefined}
            tone={usage && usage.mem >= 90 ? "red" : undefined}
            detail={usage && sys ? `${gb(usage.memUsed)} of ${gb(sys.memTotal)} GB` : undefined}
          />
          <Sparkline
            data={memHistory}
            min={0}
            max={100}
            height={48}
            // `.p-sparkline` sets `--p-tone` on itself, which beats the `p-tone-purple` class, so
            // the colour is applied inline. Red still wins when memory is under pressure.
            style={{
              marginTop: 6,
              "--p-tone": usage && usage.mem >= 90 ? "var(--p-red)" : "var(--p-purple)",
            } as CSSProperties}
          />
        </div>
      </div>

      <Divider />

      {error ? (
        <div style={{ fontSize: 12, opacity: 0.75 }}>Last sample failed: {error}</div>
      ) : (
        <div style={{ fontSize: 12, opacity: 0.6 }}>
          {usage
            ? `Live · last 3 min at ${INTERVAL / 1000} s intervals`
            : "Waiting for the first sample…"}
        </div>
      )}
    </Panel>
  );
}

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
