// Seam: the install helper, run as a process with fake host programs first on
// PATH. A fake logs each command line it is given, so tests assert on what the
// helper ran and reported, never on the helper's internals.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, commit, git, write } from "./fixtures/git-fixture.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "install.mjs");
const temps = [];
after(() => cleanup(temps));

const FAKE = `#!/bin/sh
name=$(basename "$0")
echo "$name $*" >> "$FAKE_DIR/log"
case "$*" in
  "plugin list --json") cat "$FAKE_DIR/$name.list" 2>/dev/null || echo '[]'; exit 0;;
  --version) echo "$name 1.0"; exit 0;;
esac
if [ "$name" = agy ] && [ "$1 $2" = "plugin install" ]; then ls -A "$3" | sed 's/^/agy-sees /' >> "$FAKE_DIR/log"; fi
[ -f "$FAKE_DIR/$name.fail" ] && { echo "$name broke" >&2; exit 1; }
exit 0
`;

/** A directory of fake host programs. Only the named ones exist. */
function fakes(...names) {
  const dir = mkdtempSync(join(tmpdir(), "fake-hosts-"));
  temps.push(dir);
  for (const name of names) {
    writeFileSync(join(dir, name), FAKE);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

function install(dir, ...args) {
  const result = spawnSync(process.execPath, [script, "--source", "https://example.test/skills.git", ...args], {
    encoding: "utf8",
    cwd: dir,
    env: { PATH: `${dir}:/usr/bin:/bin:${dirname(process.execPath)}`, FAKE_DIR: dir, HOME: dir },
    input: "",
  });
  const log = existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8").trim().split("\n") : [];
  return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr, log };
}
const statusOf = (report, host) => report.hosts.find((entry) => entry.host === host)?.status;
const commands = (log) => log.filter((line) => !/ (--version|plugin list --json)$/.test(line));

test("it finds only the hosts that are installed, and without --yes it runs nothing", () => {
  const dir = fakes("claude", "codex");
  const { status, report, log } = install(dir);
  assert.equal(status, 0);
  assert.deepEqual(report.hosts.map((h) => [h.host, h.status]), [["claude", "planned"], ["codex", "planned"]]);
  assert.deepEqual(commands(log), []);
  assert.deepEqual(report.hosts[0].commands, [
    "claude plugin marketplace add https://example.test/skills.git#dist",
    "claude plugin install enhanced-engineering-skills@enhanced-skills",
  ]);
});

test("--yes runs each found host's commands from the ref given, and only those", () => {
  const dir = fakes("claude", "codex", "cursor-agent", "npx");
  const { status, report, log } = install(dir, "--yes", "--ref", "enhanced-v0.1.0");
  assert.equal(status, 0, JSON.stringify(report));
  assert.deepEqual(commands(log), [
    "claude plugin marketplace add https://example.test/skills.git#enhanced-v0.1.0",
    "claude plugin install enhanced-engineering-skills@enhanced-skills",
    "codex plugin marketplace add https://example.test/skills.git --ref enhanced-v0.1.0",
    "codex plugin add enhanced-engineering-skills@enhanced-skills",
    "npx --yes skills@1.10.0 add https://example.test/skills.git#enhanced-v0.1.0 -a cursor -y",
  ]);
  assert.deepEqual(report.hosts.map((h) => h.status), ["installed", "installed", "installed"]);
});

test("one host failing does not stop the others, and the exit code says so", () => {
  const dir = fakes("claude", "codex");
  writeFileSync(join(dir, "claude.fail"), "");
  const { status, report, log } = install(dir, "--yes");
  assert.equal(status, 1);
  assert.equal(statusOf(report, "claude"), "failed");
  assert.equal(statusOf(report, "codex"), "installed");
  assert.ok(commands(log).includes("codex plugin add enhanced-engineering-skills@enhanced-skills"));
  // The second claude command never ran: a failed step ends that host.
  assert.ok(!log.some((line) => line.startsWith("claude plugin install")));
});

test("a host that already holds the upstream plugin is blocked, not touched, and the rest still install", () => {
  const dir = fakes("claude", "codex");
  writeFileSync(join(dir, "claude.list"), JSON.stringify([{ id: "mattpocock-skills@claude-plugins-official" }]));
  const { status, report, log } = install(dir, "--yes");
  assert.equal(status, 1);
  assert.equal(statusOf(report, "claude"), "blocked");
  assert.match(report.hosts[0].reason, /mattpocock-skills/);
  assert.ok(!commands(log).some((line) => line.startsWith("claude ")));
  assert.equal(statusOf(report, "codex"), "installed");
});

test("codex's own list shape is read too", () => {
  const dir = fakes("codex");
  writeFileSync(join(dir, "codex.list"), JSON.stringify({ installed: [{ pluginId: "mattpocock-skills@mattpocock", name: "mattpocock-skills" }] }));
  const { report } = install(dir, "--yes");
  assert.equal(statusOf(report, "codex"), "blocked");
});

test("no host installed is an error, and so is naming a host that is not", () => {
  const none = install(fakes());
  assert.equal(none.status, 1);
  assert.deepEqual(none.report.hosts, []);
  const named = install(fakes("claude"), "--host", "codex");
  assert.equal(named.status, 1);
  assert.equal(statusOf(named.report, "codex"), "not-found");
});

test("--host limits the install to the hosts named", () => {
  const dir = fakes("claude", "codex");
  const { report, log } = install(dir, "--yes", "--host", "codex");
  assert.deepEqual(report.hosts.map((h) => h.host), ["codex"]);
  assert.ok(!commands(log).some((line) => line.startsWith("claude ")));
});

test("Antigravity installs from a checkout of the ref, without its .git, and the checkout is gone afterwards", () => {
  const dir = fakes("agy");
  const source = mkdtempSync(join(tmpdir(), "dist-source-"));
  temps.push(source);
  git(source, "init", "-q", "-b", "dist");
  write(source, ".antigravity-plugin/plugin.json", "{}");
  write(source, "skills/x/SKILL.md", "x\n");
  commit(source, "dist");
  const result = spawnSync(process.execPath, [script, "--source", source, "--yes", "--host", "antigravity"], {
    encoding: "utf8",
    cwd: dir,
    env: { PATH: `${dir}:/usr/bin:/bin:${dirname(process.execPath)}`, FAKE_DIR: dir, HOME: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  const log = readFileSync(join(dir, "log"), "utf8");
  assert.match(log, /agy plugin install \S+/);
  assert.match(log, /agy-sees .antigravity-plugin/);
  assert.match(log, /agy-sees skills/);
  assert.doesNotMatch(log, /agy-sees \.git$/m);
  const checkout = log.match(/agy plugin install (\S+)/)[1];
  assert.equal(existsSync(checkout), false);
});

test("an unknown host is a usage error", () => {
  assert.equal(install(fakes("claude"), "--host", "emacs").status, 2);
});
