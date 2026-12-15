import { useEffect } from "react";
import { perch, useRun, useStore } from "perch";
import { Button, Divider, LogView, Panel, Row, Section, Spinner, Toolbar } from "perch/ui";

/** The one config checkout on this machine (FLEET.md: never clone it a second time). */
const FLAKE = "~/.config/nix";

const SHELL = "/bin/zsh";
const shell = (cmd: string) => ({
  argv: [SHELL, "-l", "-c", `cd ${FLAKE} && ${cmd}`],
});

export default function App() {
  const switchRun = useRun("nix-switch");
  const planRun = useRun("nix-plan");
  const [host, setHost] = useStore<string | null>("host", null);

  const { latest, running, cancel } = switchRun;
  const plan = planRun.latest;
  const planRunning = planRun.running;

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
