import { useEffect, useRef, useState } from "react";
import { useIcon, perch, useRun, useStore } from "perch";
import { Button, Divider, LogView, Panel, Row, Section, Spinner, Toolbar } from "perch/ui";

/** The one config checkout on this machine (FLEET.md: never clone it a second time). */
const FLAKE = "~/.config/nix";

const SHELL = "/bin/zsh";
const shell = (cmd: string) => ({
  argv: [SHELL, "-l", "-c", `cd ${FLAKE} && ${cmd}`],
});

/** How long a green tick stays up before the icon reverts to the idle state. */
const SUCCESS_HOLD_MS = 5000;
/** Frames per second for the "working" spinner. */
const SPIN_FPS = 8;

/** Braille spinner: monospaced-safe and reads as motion in a 1-char menu-bar slot. */
const SPINNER = ["⠋", "⠙", "⠸", "⠴", "⠦", "⠇"];

/** A failed switch that stays failed until acknowledged. */
interface Failure {
  runId: string;
  at: number;
  detail: string;
}

export default function App() {
  const switchRun = useRun("nix-switch");
  const planRun = useRun("nix-plan");
  const [host, setHost] = useStore<string | null>("host", null);
  const [failure, setFailure] = useStore<Failure | null>("failure", null);
  const [ackRunId, setAckRunId] = useStore<string | null>("ackRunId", null);
  const [spin, setSpin] = useState(0);

  const { latest, running, cancel } = switchRun;
  const plan = planRun.latest;
  const planRunning = planRun.running;
  const setIcon = useIcon();

  // The most recent switch outcome, and whether the user has dismissed it.
  const failed = latest !== undefined && latest.state === "failed";
  const failureOpen = failed && latest !== undefined && ackRunId !== latest.runId;

  // Persist the failure so the error state survives a page reload or app restart;
  // forgetting it on reload would defeat the point of an unmissable error.
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!latest) return;
    if (latest.state === "failed" && recorded.current !== latest.runId) {
      recorded.current = latest.runId;
      void setFailure({
        runId: latest.runId,
        at: Date.parse(latest.startedAt) || Date.now(),
        detail: latest.tail.trim().split("\n").filter(Boolean).slice(-3).join("\n"),
      });
    } else if (latest.state === "succeeded" && recorded.current !== latest.runId) {
      recorded.current = latest.runId;
      void setFailure(null);
    }
  }, [latest, setFailure]);

  // `make skills-machine` prints the host attr this machine maps to, without
  // applying anything. It is the same inference `make here` uses, so showing it
  // here tells the user which host a switch would target before they press it.
  // Read once on mount, and again on demand, rather than on a timer: the value
  // only changes if the hostname does.
  const readHost = async () => {
    const r = await perch.exec({ ...shell("make skills-machine"), timeout: 15000 });
    const value = r.stdout.trim();
    if (r.code === 0 && value) await setHost(value);
  };

  useEffect(() => {
    void readHost();
  }, []);

  // Animate the icon while a switch is in flight. Runs with the popover closed.
  useEffect(() => {
    if (!running) {
      setSpin(0);
      return;
    }
    const id = setInterval(() => setSpin((n) => n + 1), 1000 / SPIN_FPS);
    return () => clearInterval(id);
  }, [running]);

  // The menu-bar icon is the point of this item, so it is driven from one place.
  //
  //   working   braille spinner + "switching"
  //   failed    "!" in red, and STAYS until acknowledged
  //   success   "✓" for SUCCESS_HOLD_MS, then back to idle
  //   idle      the box symbol + "nix"
  useEffect(() => {
    if (running) {
      setIcon({
        symbol: null,
        text: `${SPINNER[spin % SPINNER.length]} switching`,
        color: "accent",
        tooltip: "make here is running…",
      });
      return;
    }

    if (!latest) {
      setIcon({ symbol: "shippingbox", text: "nix", color: null, tooltip: "Nix Switch" });
      return;
    }

    if (latest.state === "failed") {
      // Dismissed: fall back to the idle icon. The run record still says "failed", which is
      // correct — the menu-bar state is about whether the user has seen it.
      if (!failureOpen) {
        setIcon({ symbol: "shippingbox", text: "nix", color: null, tooltip: "Nix Switch" });
        return;
      }
      // Otherwise sticky by design: no timer here. Acknowledging is explicit.
      // A menu-bar tooltip is a single line, so fold the detail onto it.
      const detail = failure?.detail?.replace(/\s+/g, " ").trim();
      setIcon({
        symbol: null,
        text: "! failed",
        color: "red",
        tooltip: detail
          ? `make here failed — click to see the error · ${detail}`.slice(0, 200)
          : "make here failed — click to see the error",
      });
      return;
    }

    if (latest.state === "timed-out" || latest.state === "interrupted") {
      setIcon({ symbol: null, text: `! ${latest.state}`, color: "red", tooltip: `make here ${latest.state}` });
      return;
    }

    if (latest.state === "cancelled") {
      setIcon({ symbol: "shippingbox", text: "nix", color: null, tooltip: "make here cancelled" });
      return;
    }

    if (latest.state === "succeeded") {
      // Hold the tick for SUCCESS_HOLD_MS from the moment this effect observes the success
      // (not from a computed end time, which drifts and can fire immediately after a reload).
      setIcon({ symbol: null, text: "✓", color: "green", tooltip: "make here succeeded" });
      const t = setTimeout(() => {
        setIcon({ symbol: "shippingbox", text: "nix", color: null, tooltip: "Nix Switch" });
        void setAckRunId(latest.runId);
      }, SUCCESS_HOLD_MS);
      return () => clearTimeout(t);
    }

    setIcon({ symbol: "shippingbox", text: "nix", color: null });
  }, [running, latest, spin, failure, failureOpen, setIcon, setAckRunId]);

  const startSwitch = () =>
    switchRun.start({
      title: "Nix: make here",
      ...shell("make here"),
      timeout: 30 * 60_000,
      notify: "failure",
    });

  const startPlan = () =>
    planRun.start({
      title: "Nix: make plan",
      ...shell("make plan"),
      timeout: 20 * 60_000,
      notify: "failure",
    });

  // The plan output is only meaningful while it is current; show its last lines.
  const planTail = plan?.tail.split("\n").filter(Boolean).slice(-14).join("\n") ?? "";

  return (
    <Panel gap={10}>
      <Toolbar title="Nix Switch" subtitle={host ? `this machine maps to “${host}”` : "reading host…"}>
        {running ? <Spinner /> : null}
      </Toolbar>

      <Section title="Switch this machine">
        <Row
          title="make here"
          subtitle="sudo darwin-rebuild switch, then skills-sync"
          accessory={
            running ? (
              <Button small onClick={cancel}>
                Cancel
              </Button>
            ) : (
              <Button small variant="primary" onClick={startSwitch}>
                Run
              </Button>
            )
          }
        />
        {latest ? (
          <Row
            title={stateLabel(latest.state)}
            subtitle={[
              latest.durationMs != null ? `${Math.round(latest.durationMs / 1000)} s` : null,
              latest.exitCode != null ? `exit ${latest.exitCode}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            accessory={
              <Button small variant="plain" onClick={() => perch.run.show(latest.runId)}>
                Open
              </Button>
            }
          >
            <LogView text={latest.tail || "(no output)"} maxHeight={180} />
          </Row>
        ) : null}

        {failureOpen && failure ? (
          // The sticky error state has no timer; this is how it clears.
          <Row
            title="Switch failed"
            subtitle="The menu-bar error stays until you dismiss it"
            icon="⚠️"
            accessory={
              <Button
                small
                onClick={() => {
                  void setAckRunId(failure.runId);
                  void setFailure(null);
                }}
              >
                Dismiss error
              </Button>
            }
          >
            <pre
              style={{
                fontSize: 11,
                lineHeight: 1.35,
                margin: "6px 0 0",
                maxHeight: 120,
                overflow: "auto",
                whiteSpace: "pre-wrap",
                fontFamily: "var(--p-mono)",
                color: "var(--p-red)",
              }}
            >
              {failure.detail || "(no output)"}
            </pre>
          </Row>
        ) : null}
      </Section>

      <Divider />

      <Section title="Before you switch">
        <Row
          title="make plan"
          subtitle="dry run: builds without activating, reports brew drift"
          accessory={
            planRunning ? (
              <Button small onClick={planRun.cancel}>
                Cancel
              </Button>
            ) : (
              <Button small onClick={startPlan}>
                Plan
              </Button>
            )
          }
        />
        {plan ? (
          <pre
            style={{
              fontSize: 11,
              lineHeight: 1.35,
              margin: "6px 0 0",
              maxHeight: 200,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              opacity: 0.85,
              fontFamily: "var(--p-mono)",
            }}
          >
            {planTail || "(no output yet)"}
          </pre>
        ) : null}
      </Section>

      <Divider />

      <div style={{ fontSize: 11, opacity: 0.6 }}>
        Runs survive closing this popover and are listed in Perch → Runs.
      </div>
    </Panel>
  );
}

function stateLabel(state: string): string {
  switch (state) {
    case "queued":
      return "Queued";
    case "running":
      return "Running…";
    case "succeeded":
      return "Succeeded";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "timed-out":
      return "Timed out";
    case "interrupted":
      return "Interrupted";
    default:
      return state;
  }
}
