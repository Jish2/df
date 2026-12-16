import type { Appearance, IconState } from "perch";
import { formatSyncLabel, type MachineStatus } from "./fleet";

const COORDS: readonly [number, number][] = [
  [4.6, 4.6],   // top-left: this Mac
  [11.4, 4.6],  // top-right
  [4.6, 11.4],  // bottom-left
  [11.4, 11.4], // bottom-right
];

const COLOR_DIRTY = "#f59e0b";
const COLOR_BEHIND = "#3b82f6";

/**
 * Build the 2×2 four-dot SVG icon.
 *
 * When any machine has a colored dot (dirty = amber, ahead/behind = blue), we render
 * non-template SVG using the current macOS appearance for neutral dots so colors survive.
 * When all machines are clean/offline/loading, we render a template SVG so macOS adapts
 * monochrome contrast automatically to the menu bar wallpaper.
 */
export function buildFourDotSvg(
  machines: MachineStatus[],
  appearance: Appearance,
  size = 16,
  forceColor = false,
): { svg: string; template: boolean } {
  const hasColor =
    forceColor || machines.some((m) => m.state === "dirty" || m.state === "behind");
  const neutral = hasColor
    ? appearance === "dark"
      ? "#ffffff"
      : "#1c1c1e"
    : "#000000";

  const circles = COORDS.map(([cx, cy], i) => {
    const m = machines[i];
    if (!m || m.state === "loading") {
      return `<circle cx="${cx}" cy="${cy}" r="1.85" fill="none" stroke="${neutral}" stroke-width="1.2" stroke-opacity="0.32" />`;
    }
    if (m.state === "dirty") {
      return `<circle cx="${cx}" cy="${cy}" r="2.65" fill="${COLOR_DIRTY}" />`;
    }
    if (m.state === "behind") {
      return `<circle cx="${cx}" cy="${cy}" r="2.25" fill="${COLOR_BEHIND}" />`;
    }
    if (m.state === "offline") {
      return `<circle cx="${cx}" cy="${cy}" r="1.85" fill="none" stroke="${neutral}" stroke-width="1.2" stroke-opacity="0.36" />`;
    }
    const r = m.local ? 2.15 : 1.9;
    const op = m.local ? 0.72 : 0.45;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${neutral}" fill-opacity="${op}" />`;
  }).join("");

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">` +
    circles +
    `</svg>`;

  return { svg, template: !hasColor };
}

export function buildMenuBarIcon(
  machines: MachineStatus[],
  appearance: Appearance,
): IconState {
  const { svg, template } = buildFourDotSvg(machines, appearance, 16);
  const parts = machines.map((m) => {
    if (m.state === "loading") return `${m.id}: …`;
    if (m.state === "offline") return `${m.id}: offline`;
    const sync = formatSyncLabel(m);
    if (m.state === "dirty") {
      return `${m.id}: ${m.files.length} mod${sync ? " " + sync : ""}`;
    }
    if (m.state === "behind") return `${m.id}: ${sync}`;
    return `${m.id}: clean`;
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
