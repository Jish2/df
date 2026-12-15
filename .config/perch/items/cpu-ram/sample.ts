import { perch } from "perch";

export interface SysInfo {
  cores: number;
  memTotal: number;
  pageSize: number;
  chip: string;
}

export interface Usage {
  /** Busy CPU across all cores (0–100). */
  cpu: number;
  /** Memory in use as a share of physical memory (0–100). */
  mem: number;
  memUsed: number;
}

/** Constants: they do not change while the app runs, so this is read once. */
export async function readSystem(): Promise<SysInfo> {
  const r = await perch.exec({
    cmd: "sysctl -n hw.ncpu hw.memsize hw.pagesize machdep.cpu.brand_string",
    timeout: 5000,
  });
  if (r.code !== 0) throw new Error(`sysctl failed (${r.code}): ${r.stderr.trim()}`);

  const lines = r.stdout.trim().split("\n");
  const cores = Number(lines[0]);
  const memTotal = Number(lines[1]);
  const pageSize = Number(lines[2]);
  const chip = (lines[3] ?? "").trim();
  if (!cores || !memTotal || !pageSize) throw new Error("unexpected sysctl output");
  return { cores, memTotal, pageSize, chip };
}

/**
 * Two cheap sources in one exec:
 *   - `iostat` for CPU. Its second report, one second after the first, is a real window over
 *     that second (the first is a lifetime guess). ~1 s wall time, almost all of it asleep.
 *   - `vm_stat` for memory. Only the three counters we use are kept, by label: truncating the
 *     listing with `head` would silently drop the wired/compressor lines.
 */
const SCRIPT = [
  'echo "##IOSTAT"; iostat -c 2 -w 1',
  'echo "##VM"; vm_stat | grep -E "^Pages (active|wired down|occupied by compressor):"',
].join("; ");

/** CPU row of the last iostat report, with columns found by their `us sy id` header names. */
function parseCpu(block: string): { busy: number } | null {
  const lines = block.split("\n");
  let header: string[] | null = null;
  for (const line of lines) {
    const cols = line.trim().split(/\s+/);
    if (cols.includes("us") && cols.includes("sy") && cols.includes("id")) header = cols;
  }
  if (!header) return null;
  const us = header.indexOf("us");
  const sy = header.indexOf("sy");

  // Disk rows precede the CPU values on the same line; the CPU row is the last numeric one.
  const rows = lines.filter((l) => /^\s*\d/.test(l));
  const last = rows.at(-1);
  if (!last) return null;
  const cols = last.trim().split(/\s+/);
  const user = Number(cols[us]);
  const sys = Number(cols[sy]);
  if (Number.isNaN(user) || Number.isNaN(sys)) return null;
  return { busy: user + sys };
}

/** Memory in use from vm_stat, selecting each counter by its label. */
function parseMem(block: string, pageSize: number): number | null {
  const pages: Record<string, number> = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^(.*?):\s+(\d+)\.?\s*$/);
    if (m) pages[m[1].trim()] = Number(m[2]);
  }
  const active = pages["Pages active"];
  const wired = pages["Pages wired down"];
  if (active === undefined || wired === undefined) return null;
  // The compressor line only appears once compression has happened.
  const compressor = pages["Pages occupied by compressor"] ?? 0;
  return (active + wired + compressor) * pageSize;
}

export async function readUsage(sys: SysInfo): Promise<Usage> {
  const r = await perch.exec({ cmd: SCRIPT, timeout: 8000 });
  if (r.code !== 0) throw new Error(`sample failed (${r.code}): ${r.stderr.trim() || "no output"}`);

  // Split on the markers; the capture group interleaves names and bodies.
  const parts = r.stdout.split(/^##(\w+)$/m);
  const body = (name: string): string => {
    const i = parts.indexOf(name);
    return i === -1 ? "" : (parts[i + 1] ?? "");
  };

  const cpu = parseCpu(body("IOSTAT"));
  const memUsed = parseMem(body("VM"), sys.pageSize);
  // Never invent numbers: unreadable sources are reported as errors, not as zeros.
  if (!cpu) throw new Error("could not parse iostat CPU usage");
  if (memUsed === null) throw new Error("could not parse vm_stat memory usage");

  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  return { cpu: clamp(cpu.busy), mem: clamp((memUsed / sys.memTotal) * 100), memUsed };
}
