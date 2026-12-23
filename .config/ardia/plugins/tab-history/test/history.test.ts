import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MAX_HISTORY_LENGTH,
  TabHistory,
  appendTab,
  canStep,
  createState,
  findLocation,
  liveTabs,
} from "../src/history.ts";
import type { NavigateDeps, TabLike } from "../src/history.ts";

function tab(id: string, windowId = "w1", isPrivate = false): TabLike {
  return { id, windowId, private: isPrivate };
}

function world(history: TabHistory, tabs: TabLike[], startId: string | null) {
  let activeId = startId;
  const selected: string[] = [];
  const byId = (id: string | null) => tabs.find((candidate) => candidate.id === id) ?? null;
  const deps: NavigateDeps = {
    active: () => byId(activeId),
    tabs: () => tabs,
    select: async (target) => {
      selected.push(target.id);
      activeId = target.id;
      return true;
    },
  };
  const show = (id: string | null) => {
    activeId = id;
    history.observe(byId(id));
  };
  const setActive = (id: string | null) => {
    activeId = id;
  };
  return { deps, selected, show, setActive };
}

test("seeds the active tab once and ignores repeats", () => {
  const history = new TabHistory();
  const a = tab("a");
  history.seed(null);
  history.seed(a);
  history.seed(a);
  history.observe(a);
  assert.deepEqual(history.stateFor(a), { entries: ["a"], index: 0 });
  history.seed(tab("b"));
  assert.deepEqual(history.stateFor(a), { entries: ["a"], index: 0 });
});

test("records selections and walks back and forward", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  view.show("c");
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 2 });

  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "b");
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 1 });

  history.observe(view.deps.active());
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 1 });

  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "a");
  assert.equal(await history.navigate(1, view.deps), true);
  assert.equal(view.deps.active()?.id, "b");
  assert.equal(await history.navigate(1, view.deps), true);
  assert.equal(view.deps.active()?.id, "c");
  assert.deepEqual(view.selected, ["b", "a", "b", "c"]);
});

test("a new selection after going back drops the forward entries", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c"), tab("d")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  view.show("c");
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "b");

  view.show("d");
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "d"], index: 2 });
  assert.equal(await history.navigate(1, view.deps), false);
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "b");
  assert.equal(await history.navigate(1, view.deps), true);
  assert.equal(view.deps.active()?.id, "d");
});

test("stops at the ends without moving", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  assert.equal(await history.navigate(1, view.deps), false);
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(await history.navigate(-1, view.deps), false);
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b"], index: 0 });
  assert.equal(view.selected.length, 1);
});

test("skips closed tabs while walking either direction", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  view.show("c");
  tabs.splice(1, 1);

  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "a");
  assert.equal(await history.navigate(1, view.deps), true);
  assert.equal(view.deps.active()?.id, "c");
  assert.deepEqual(view.selected, ["a", "c"]);
});

test("keeps normal and private window histories separate", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("p", "w2", true), tab("q", "w2", true)];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("p");
  view.show("q");
  view.show("b");
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b"], index: 1 });
  assert.deepEqual(history.stateFor(tab("p", "w2", true)), { entries: ["p", "q"], index: 1 });

  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "a");
  assert.equal(await history.navigate(-1, view.deps), false);

  view.setActive("q");
  history.observe(tab("q"));
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "p");
});

test("keeps entries for a tab that moved to another window", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  tabs[0].windowId = "w2";

  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "a");
});

test("ignores events and commands while a jump is in flight", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c"), tab("d")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  view.show("c");

  let finish: (selected: boolean) => void = () => {};
  view.deps.select = (target) => {
    view.setActive(target.id);
    return new Promise((resolve) => {
      finish = resolve;
    });
  };
  const jump = history.navigate(-1, view.deps);
  assert.equal(history.navigating, true);
  assert.equal(await history.navigate(1, view.deps), false);
  history.observe(tab("d"));
  finish(true);
  assert.equal(await jump, true);
  assert.equal(history.navigating, false);
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 1 });
});

test("restores the position when selection fails or does not change tabs", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  view.show("c");

  view.deps.select = async () => {
    throw new Error("refused");
  };
  assert.equal(await history.navigate(-1, view.deps), false);
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 2 });
  assert.equal(history.navigating, false);

  view.deps.select = async () => true;
  assert.equal(await history.navigate(-1, view.deps), false);
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 2 });

  view.deps.select = async (target) => {
    view.setActive(target.id);
    return true;
  };
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "b");
  assert.deepEqual(history.stateFor(tab("a")), { entries: ["a", "b", "c"], index: 1 });
});

test("caps history and drops the oldest entries", async () => {
  const history = new TabHistory();
  const tabs = Array.from({ length: 105 }, (_, index) => tab(`t${index}`));
  const view = world(history, tabs, "t0");
  history.seed(view.deps.active());
  for (let index = 1; index < 105; index += 1) view.show(`t${index}`);
  const state = history.stateFor(tab("t0"));
  assert.equal(state.entries.length, MAX_HISTORY_LENGTH);
  assert.equal(state.entries[0], "t5");
  assert.equal(state.entries[99], "t104");
  assert.equal(state.index, 99);
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(view.deps.active()?.id, "t103");
});

test("canGo matches what navigate can reach", async () => {
  const history = new TabHistory();
  const tabs = [tab("a"), tab("b"), tab("c")];
  const view = world(history, tabs, "a");
  history.seed(view.deps.active());
  view.show("b");
  assert.equal(history.canGo(-1, view.deps.active(), liveTabs(tabs)), true);
  assert.equal(history.canGo(1, view.deps.active(), liveTabs(tabs)), false);
  assert.equal(await history.navigate(-1, view.deps), true);
  assert.equal(history.canGo(-1, view.deps.active(), liveTabs(tabs)), false);
  assert.equal(history.canGo(1, view.deps.active(), liveTabs(tabs)), true);

  view.setActive("c");
  assert.equal(history.canGo(1, view.deps.active(), liveTabs(tabs)), false);
  assert.equal(history.canGo(-1, view.deps.active(), liveTabs(tabs)), true);
});

test("pure helpers skip missing, duplicate and other-mode entries", () => {
  const state = createState();
  appendTab(state, "a");
  appendTab(state, "b");
  appendTab(state, "b");
  assert.deepEqual(state, { entries: ["a", "b"], index: 1 });

  const live = liveTabs([tab("a"), tab("b"), tab("p", "w2", true)]);
  const current = tab("b");
  assert.equal(findLocation(state, 1, -1, current, live)?.tab.id, "a");
  assert.equal(findLocation(state, 0, 1, tab("a"), live)?.tab.id, "b");
  assert.equal(canStep(state, -1, current, live), true);

  const mixed = createState();
  appendTab(mixed, "p");
  appendTab(mixed, "a");
  const mixedLive = liveTabs([tab("a"), tab("p", "w2", true)]);
  assert.equal(findLocation(mixed, 0, 1, tab("b"), mixedLive)?.tab.id, "a");
});
