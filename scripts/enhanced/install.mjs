#!/usr/bin/env node
// Installs the enhanced bundle for every supported host it finds on this machine
// (ADR 1009). Upstream's install story is one command block per agent; this
// picks the blocks for the agents that are installed, shows them, and runs them
// once you say so.
//
//   node scripts/enhanced/install.mjs [--ref dist] [--source <git url>]
//       [--host claude|codex|cursor|antigravity]... [--yes]
//
// Without --yes it prints the plan and runs nothing, unless stdin is a terminal,
// where it asks first. --ref is `dist` (follow releases) or `enhanced-vX.Y.Z`
// (pin one). A host that already holds the upstream `mattpocock-skills` plugin
// is blocked and left alone: both would register every upstream skill twice.
// Hosts are independent, so one failing does not stop the next.
//
// Prints one JSON report. Exit 0 when every host went through, 1 when a host
// failed or was blocked or none was found, 2 for a usage error.
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

const PLUGIN = "enhanced-engineering-skills";
const MARKETPLACE = "enhanced-skills";
const UPSTREAM = /mattpocock-skills/;
const SKILLS_CLI = "skills@1.10.0";

const { values } = parseArgs({
  options: {
    ref: { type: "string", default: "dist" },
    source: { type: "string", default: "https://github.com/ffernest/skills.git" },
    host: { type: "string", multiple: true, default: [] },
    yes: { type: "boolean", default: false },
  },
});
const { ref, source } = values;

/** Each host: its program and the commands that install the bundle for it. */
const HOSTS = {
  claude: {
    binary: "claude",
    steps: [
      ["claude", "plugin", "marketplace", "add", `${source}#${ref}`],
      ["claude", "plugin", "install", `${PLUGIN}@${MARKETPLACE}`],
    ],
    installed: ["claude", "plugin", "list", "--json"],
  },
  codex: {
    binary: "codex",
    steps: [
      ["codex", "plugin", "marketplace", "add", source, "--ref", ref],
      ["codex", "plugin", "add", `${PLUGIN}@${MARKETPLACE}`],
    ],
    installed: ["codex", "plugin", "list", "--json"],
  },
  // skills.sh writes into the current directory's project, not into the user's home.
  cursor: {
    binary: "cursor-agent",
    steps: [["npx", "--yes", SKILLS_CLI, "add", `${source}#${ref}`, "-a", "cursor", "-y"]],
  },
  // Antigravity has no custom marketplace: it installs from a directory.
  antigravity: {
    binary: "agy",
    checkout: true,
    steps: [["agy", "plugin", "install", "<checkout>"]],
    installed: ["agy", "plugin", "list", "--json"],
  },
};

for (const host of values.host) {
  if (!(host in HOSTS)) {
    console.error(`unknown host ${host}; choose from ${Object.keys(HOSTS).join(", ")}`);
    process.exit(2);
  }
}

function onPath(binary) {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, binary), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

function run(argv) {
  const ran = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return { ok: ran.status === 0, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

/** True when the host's installed list names the upstream plugin. */
function holdsUpstream(host) {
  if (!host.installed) return false;
  const listed = run(host.installed);
  return listed.ok && UPSTREAM.test(listed.stdout);
}

const wanted = values.host.length > 0 ? [...new Set(values.host)] : Object.keys(HOSTS);
const hosts = [];
for (const name of wanted) {
  const host = HOSTS[name];
  const entry = { host: name, commands: [] };
  if (!onPath(host.binary)) {
    // Only a host the user asked for by name is a problem when it is absent.
    if (values.host.length > 0) hosts.push({ ...entry, status: "not-found", reason: `${host.binary} is not on PATH` });
    continue;
  }
  entry.commands = host.steps.map((step) => step.join(" ").replace("<checkout>", "<checkout of " + ref + ">"));
  if (host.checkout) entry.commands.unshift(`git clone --depth 1 --branch ${ref} ${source} <checkout of ${ref}>`);
  if (holdsUpstream(host)) {
    hosts.push({ ...entry, status: "blocked", reason: `the upstream plugin mattpocock-skills is installed in ${host.binary}; remove it first, or every upstream skill is registered twice` });
  } else {
    hosts.push({ ...entry, status: "planned" });
  }
}

function report() {
  console.log(JSON.stringify({ ref, source, hosts }, null, 2));
  const failed = hosts.length === 0 || hosts.some((entry) => !["installed", "planned"].includes(entry.status));
  process.exit(failed ? 1 : 0);
}

const plannedHosts = hosts.filter((entry) => entry.status === "planned");
if (hosts.length === 0) console.error("None of Claude Code, Codex, Cursor or Antigravity was found on PATH.");
for (const entry of hosts) {
  console.error(`${entry.host} (${entry.status}):${entry.reason ? ` ${entry.reason}` : ""}`);
  for (const command of entry.commands) console.error(`  ${command}`);
}

let go = values.yes;
if (!go && plannedHosts.length > 0 && process.stdin.isTTY) {
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  go = /^y(es)?$/i.test((await prompt.question(`Install for ${plannedHosts.map((entry) => entry.host).join(", ")}? [y/N] `)).trim());
  prompt.close();
}
if (!go) {
  if (plannedHosts.length > 0) console.error("Nothing was run. Re-run with --yes to install.");
  report();
}

for (const entry of plannedHosts) {
  const host = HOSTS[entry.host];
  let checkout;
  let ok = true;
  let detail = "";
  try {
    if (host.checkout) {
      checkout = mkdtempSync(join(tmpdir(), "enhanced-install-"));
      const cloned = run(["git", "clone", "--quiet", "--depth", "1", "--branch", ref, source, join(checkout, "bundle")]);
      ok = cloned.ok;
      detail = cloned.stderr;
      // The plugin is the files, so its git history stays behind.
      if (ok) rmSync(join(checkout, "bundle", ".git"), { recursive: true, force: true });
    }
    for (const step of host.steps) {
      if (!ok) break;
      const argv = step.map((part) => (part === "<checkout>" ? join(checkout, "bundle") : part));
      const ran = run(argv);
      ok = ran.ok;
      detail = `${ran.stdout}${ran.stderr}`.trim().split("\n").slice(-3).join(" | ");
      if (!ok) detail = `\`${argv.join(" ")}\` failed: ${detail}`;
    }
  } finally {
    if (checkout) rmSync(checkout, { recursive: true, force: true });
  }
  entry.status = ok ? "installed" : "failed";
  if (!ok) entry.reason = detail;
  console.error(`${entry.host}: ${entry.status}${ok ? "" : ` (${detail})`}`);
}
report();
