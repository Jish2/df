export type TabLike = {
  id: string;
  windowId: string;
  private?: boolean;
};

export type Direction = -1 | 1;

export type HistoryState = {
  entries: string[];
  index: number;
};

export type Location = {
  tab: TabLike;
  index: number;
};

export type NavigateDeps = {
  active: () => TabLike | null;
  tabs: () => TabLike[];
  select: (tab: TabLike) => Promise<boolean>;
};

export const MAX_HISTORY_LENGTH = 100;

export function createState(): HistoryState {
  return { entries: [], index: -1 };
}

export function keyOf(tab: TabLike): string {
  return tab.private ? "private" : "normal";
}

export function appendTab(state: HistoryState, id: string): void {
  if (state.entries[state.index] === id) return;
  if (state.index < state.entries.length - 1) {
    state.entries.splice(state.index + 1);
  }
  state.entries.push(id);
  const overflow = state.entries.length - MAX_HISTORY_LENGTH;
  if (overflow > 0) state.entries.splice(0, overflow);
  state.index = state.entries.length - 1;
}

export function liveTabs(tabs: TabLike[]): Map<string, TabLike> {
  return new Map(tabs.map((tab) => [tab.id, tab]));
}

export function findLocation(
  state: HistoryState,
  startIndex: number,
  direction: Direction,
  current: TabLike,
  live: Map<string, TabLike>,
): Location | null {
  for (let index = startIndex; index >= 0 && index < state.entries.length; index += direction) {
    const tab = live.get(state.entries[index]);
    if (!tab) continue;
    if (Boolean(tab.private) !== Boolean(current.private)) continue;
    if (tab.windowId === current.windowId && tab.id === current.id) continue;
    return { tab, index };
  }
  return null;
}

export function canStep(
  state: HistoryState,
  direction: Direction,
  current: TabLike,
  live: Map<string, TabLike>,
): boolean {
  const recorded = state.entries[state.index] === current.id;
  if (direction > 0 && !recorded) return false;
  const start = recorded ? state.index + direction : state.index;
  return findLocation(state, start, direction, current, live) !== null;
}

export class TabHistory {
  navigating = false;
  readonly states = new Map<string, HistoryState>();

  stateFor(tab: TabLike): HistoryState {
    const key = keyOf(tab);
    let state = this.states.get(key);
    if (!state) {
      state = createState();
      this.states.set(key, state);
    }
    return state;
  }

  seed(tab: TabLike | null): void {
    if (!tab || !tab.id) return;
    const state = this.stateFor(tab);
    if (state.index < 0) appendTab(state, tab.id);
  }

  observe(tab: TabLike | null): void {
    if (!tab || !tab.id || this.navigating) return;
    appendTab(this.stateFor(tab), tab.id);
  }

  canGo(direction: Direction, current: TabLike | null, live: Map<string, TabLike>): boolean {
    if (this.navigating || !current) return false;
    return canStep(this.stateFor(current), direction, current, live);
  }

  async navigate(direction: Direction, deps: NavigateDeps): Promise<boolean> {
    if (this.navigating) return false;
    const current = deps.active();
    if (!current) return false;
    const state = this.stateFor(current);
    appendTab(state, current.id);
    const originIndex = state.index;
    const target = findLocation(
      state,
      originIndex + direction,
      direction,
      current,
      liveTabs(deps.tabs()),
    );
    if (!target) return false;
    state.index = target.index;
    this.navigating = true;
    let selected = false;
    try {
      selected = await deps.select(target.tab);
      if (selected) {
        const shown = deps.active();
        selected = shown !== null && shown.id === target.tab.id;
      }
      return selected;
    } catch {
      return false;
    } finally {
      if (!selected) state.index = originIndex;
      this.navigating = false;
    }
  }
}
