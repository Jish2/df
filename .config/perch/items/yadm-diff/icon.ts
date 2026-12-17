import type { Appearance, IconState } from "perch";
import { formatSyncLabel, type MachineId, type MachineStatus } from "./fleet";
import { nixDueState, type NixProbe } from "./nix";

const COORDS: readonly [number, number][] = [
  [4.6, 4.6],   // top-left: this Mac
  [11.4, 4.6],  // top-right
  [4.6, 11.4],  // bottom-left
  [11.4, 11.4], // bottom-right
];

const COLOR_DIRTY = "#f59e0b";
const COLOR_BEHIND = "#3b82f6";

type NixProbeMap = Partial<Record<MachineId, NixProbe>>;

/**
 * Build the 2×2 four-dot SVG icon.
 *
 * Dot fill = yadm state: amber = dirty, blue = ahead/behind, neutral = clean, outline = offline/loading.
 * A violet ring around a dot = a `make here` is due on that machine (dashed when it becomes due only
 * after a fast-forward pull).
 *
 * When any machine has a colored dot or ring, we render non-template SVG using the current macOS
 * appearance for neutral dots so colors survive. Otherwise we render a template SVG so macOS adapts
 * monochrome contrast automatically to the menu bar wallpaper.
 */
export function buildFourDotSvg(
  machines: MachineStatus[],
  appearance: Appearance,
  size = 16,
  forceColor = false,
  nixProbes?: NixProbeMap,
): { svg: string; template: boolean } {
  const nixStates = machines.map((m) => nixDueState(nixProbes?.[m.id]));
  const hasNixColor = nixStates.some((s) => s === "due" || s === "due-after-pull");
  const hasColor =
    forceColor || hasNixColor || machines.some((m) => m.state === "dirty" || m.state === "behind");
  const neutral = hasColor
    ? appearance === "dark"
      ? "#ffffff"
      : "#1c1c1e"
    : "#000000";
  const nixRingColor = appearance === "dark" ? "#c084fc" : "#7c3aed";

  const circles = machines
    .map((m, i) => {
      const [cx, cy] = COORDS[i] ?? COORDS[0];
      const hasNixRing = nixStates[i] === "due" || nixStates[i] === "due-after-pull";
      if (!m) return "";
      if (m.state === "loading") {
        return `<circle cx="${cx}" cy="${cy}" r="1.85" fill="none" stroke="${neutral}" stroke-width="1.2" stroke-opacity="0.32" />`;
      }
      if (m.state === "dirty") {
        return `<circle cx="${cx}" cy="${cy}" r="${hasNixRing ? 2.2 : 2.65}" fill="${COLOR_DIRTY}" />`;
      }
      if (m.state === "behind") {
        return `<circle cx="${cx}" cy="${cy}" r="${hasNixRing ? 1.9 : 2.25}" fill="${COLOR_BEHIND}" />`;
      }
      if (m.state === "offline") {
        return `<circle cx="${cx}" cy="${cy}" r="1.85" fill="none" stroke="${neutral}" stroke-width="1.2" stroke-opacity="0.36" />`;
      }
      const r = m.local ? 2.15 : 1.9;
      const op = m.local ? 0.72 : 0.45;
      return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${neutral}" fill-opacity="${op}" />`;
    })
    .join("");

  const rings = machines
    .map((m, i) => {
      const st = nixStates[i];
      if (st !== "due" && st !== "due-after-pull") return "";
      const [cx, cy] = COORDS[i] ?? COORDS[0];
      const dash = st === "due-after-pull" ? ' stroke-dasharray="1.2 0.85"' : "";
      return `<circle cx="${cx}" cy="${cy}" r="3" fill="none" stroke="${nixRingColor}" stroke-width="0.75"${dash} />`;
    })
    .join("");

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">` +
    circles +
    rings +
    `</svg>`;

  return { svg, template: !hasColor };
}

export function buildMenuBarIcon(
  machines: MachineStatus[],
  appearance: Appearance,
  nixProbes?: NixProbeMap,
): IconState {
  const { svg, template } = buildFourDotSvg(machines, appearance, 16, false, nixProbes);
  const parts = machines.map((m) => {
    const nixState = nixDueState(nixProbes?.[m.id]);
    const nixNote = nixState === "due" ? "nix due" : nixState === "due-after-pull" ? "nix due after pull" : "";
    const withNix = (s: string) => (nixNote ? `${s} · ${nixNote}` : s);
    if (m.state === "loading") return `${m.id}: …`;
    if (m.state === "offline") return withNix(`${m.id}: offline`);
    const sync = formatSyncLabel(m);
    if (m.state === "dirty") {
      return withNix(`${m.id}: ${m.files.length} mod${sync ? " " + sync : ""}`);
    }
    if (m.state === "behind") return withNix(`${m.id}: ${sync}`);
    return withNix(`${m.id}: clean`);
  });

  return {
    symbol: null,
    text: null,
    image: svg,
    color: null,
    template,
    tooltip: `yadm · ${parts.join(" · ")}`,
  };
}
