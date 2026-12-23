import { call } from "ardia/browser";
import { command } from "ardia/chrome";
import { active, activate, activeChanged, list } from "ardia/tabs";
import { TabHistory } from "./history.ts";
import type { Direction, NavigateDeps, TabLike } from "./history.ts";

const BACK = "tab-history.back";
const FORWARD = "tab-history.forward";

const history = new TabHistory();
history.seed(active());

activeChanged.on((tab: TabLike | null) => history.observe(tab));

async function select(tab: TabLike): Promise<boolean> {
  const current = active();
  if (current && current.windowId === tab.windowId) {
    await activate(tab.id);
    return true;
  }
  await call("tabs.focus", { tab: tab.id });
  return true;
}

const deps: NavigateDeps = {
  active,
  tabs: list,
  select,
};

function go(direction: Direction): void {
  void history.navigate(direction, deps).catch(() => false);
}

command.on((event: { command: string }) => {
  if (event.command === BACK) go(-1);
  else if (event.command === FORWARD) go(1);
});
