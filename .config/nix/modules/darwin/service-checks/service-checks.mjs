// Checks this machine's services and pings Healthchecks.io for each one that
// works. A service that breaks, or a machine that dies, goes quiet, and
// Healthchecks.io sends the alert. See default.nix for the setup.
//
//   service-checks status   run the checks and print the results, no pings
//   service-checks run      run the checks and ping (what launchd does)
//   service-checks setup    create or update the checks on Healthchecks.io;
//                           reads a read-write API key from stdin
import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { promisify } from "node:util";

const exec = promisify(execFile);
const TIMEOUT_MS = 20_000;

const [configPath, mode = "status"] = process.argv.slice(2);
const config = JSON.parse(await readFile(configPath, "utf8"));

const get = (url) =>
  fetch(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });

async function checkHttp({ url }) {
  const response = await get(url);
  if (response.status !== 200) throw new Error(`${url}: ${response.status}`);
}

// cloudflared picks its metrics port at start, so find it from the job's pid.
// /ready answers 200 only while it holds a connection to Cloudflare.
async function checkTunnel({ label }) {
  const job = await exec("/bin/launchctl", [
    "print",
    `gui/${process.getuid()}/${label}`,
  ]);
  const pid = job.stdout.match(/^\s*pid = (\d+)$/m)?.[1];
  if (!pid) throw new Error(`${label} is not running`);
  const sockets = await exec("/usr/sbin/lsof", [
    ...["-nP", "-a", "-p", pid],
    ...["-iTCP", "-sTCP:LISTEN", "-Fn"],
  ]);
  const port = sockets.stdout.match(/^n.*:(\d+)$/m)?.[1];
  if (!port) throw new Error(`${label} has no metrics port`);
  await checkHttp({ url: `http://127.0.0.1:${port}/ready` });
}

async function checkDisk({ path, minFreeGB }) {
  const { bavail, bsize } = await statfs(path);
  const freeGB = (bavail * bsize) / 1e9;
  if (freeGB < minFreeGB) {
    throw new Error(`${freeGB.toFixed(1)} GB free, want ${minFreeGB}`);
  }
}

// Output is dropped: it can hold private data (imsg prints chats).
async function checkCommand({ argv }) {
  try {
    await exec(argv[0], argv.slice(1), {
      timeout: TIMEOUT_MS,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `${argv[0]}: ${error.killed ? "timed out" : `exit ${error.code}`}`,
    );
  }
}

const kinds = {
  http: checkHttp,
  tunnel: checkTunnel,
  disk: checkDisk,
  command: checkCommand,
};

async function readPingKey() {
  try {
    return (await readFile(config.pingKeyFile, "utf8")).trim();
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function runChecks(ping) {
  const pingKey = ping ? await readPingKey() : "";
  if (ping && !pingKey) {
    console.error(`no ping key in ${config.pingKeyFile}, so nothing is pinged`);
  }
  const results = await Promise.all(
    config.checks.map(async (check) => {
      try {
        await kinds[check.kind](check);
      } catch (error) {
        const cause = error.cause?.code ? ` (${error.cause.code})` : "";
        return `FAIL ${check.slug}: ${error.message.split("\n")[0]}${cause}`;
      }
      if (!pingKey) return ping ? undefined : `ok   ${check.slug}`;
      // Never print the URL: it holds the ping key.
      try {
        const { status } = await get(
          `https://hc-ping.com/${pingKey}/${check.slug}`,
        );
        if (status !== 200) return `PING ${check.slug}: ${status}`;
      } catch (error) {
        return `PING ${check.slug}: ${error.cause?.code ?? error.name}`;
      }
    }),
  );
  for (const line of results.filter(Boolean)) {
    console.log(ping ? `${new Date().toISOString()} ${line}` : line);
  }
  if (!ping && results.some((line) => line?.startsWith("FAIL"))) {
    process.exitCode = 1;
  }
}

async function setup() {
  const apiKey = (await text(process.stdin)).trim();
  if (!apiKey) throw new Error("setup reads the API key from stdin");
  for (const { slug, graceSeconds } of config.checks) {
    const response = await fetch("https://healthchecks.io/api/v3/checks/", {
      method: "POST",
      headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: slug,
        slug,
        tags: config.host,
        timeout: config.intervalSeconds,
        grace: graceSeconds,
        channels: "*",
        unique: ["slug"],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`${slug}: ${response.status}`);
    console.log(`${response.status === 201 ? "created" : "updated"} ${slug}`);
  }
}

if (mode === "setup") await setup();
else if (mode === "run") await runChecks(true);
else if (mode === "status") await runChecks(false);
else throw new Error(`unknown command: ${mode}`);
