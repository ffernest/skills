// Seam: the upstream contract check, run as a process against a fixture tree.
// Tests assert only on exit codes, JSON output and the lock file's bytes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "upstream-contract.mjs");
const LOCK = "scripts/enhanced/upstream-contract.json";

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A tree holding two depended-on upstream skills and a lock that names them. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "contract-test-"));
  temps.push(root);
  write(root, ".claude-plugin/plugin.json", JSON.stringify({ name: "up", version: "1.3.2", skills: [] }));
  write(root, "skills/engineering/tdd/SKILL.md", "---\nname: tdd\n---\nRed, green.\n");
  write(root, "skills/engineering/tdd/tests.md", "Good tests.\n");
  write(root, "skills/engineering/to-tickets/SKILL.md", "---\nname: to-tickets\n---\nStatus: line.\n");
  write(
    root,
    LOCK,
    JSON.stringify({
      dependencies: [
        { path: "skills/engineering/tdd", why: "implement-reviewed calls it" },
        { path: "skills/engineering/to-tickets", why: "the ticket format" },
      ],
    }),
  );
  return root;
}

function contract(root, command) {
  const result = spawnSync(process.execPath, [script, command, "--root", root], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("check refuses a lock that has never been pinned", () => {
  const root = fixture();
  const { status, stdout } = contract(root, "check");
  assert.equal(status, 1);
  assert.deepEqual(JSON.parse(stdout).changed, ["skills/engineering/tdd", "skills/engineering/to-tickets"]);
});

test("pin then check passes, and pin records the upstream plugin version", () => {
  const root = fixture();
  assert.equal(contract(root, "pin").status, 0);
  assert.equal(JSON.parse(readFileSync(join(root, LOCK), "utf8")).pluginVersion, "1.3.2");
  const { status, stdout } = contract(root, "check");
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(stdout).changed, []);
});

test("changing a depended-on skill's file fails the check and names the skill", () => {
  const root = fixture();
  contract(root, "pin");
  write(root, "skills/engineering/tdd/tests.md", "Good tests, reworded.\n");
  const { status, stdout } = contract(root, "check");
  assert.equal(status, 1);
  assert.deepEqual(JSON.parse(stdout).changed, ["skills/engineering/tdd"]);
});

test("a new file, a removed skill and a wrong recorded hash each fail the check", () => {
  const root = fixture();
  contract(root, "pin");
  write(root, "skills/engineering/tdd/extra.md", "new\n");
  assert.deepEqual(JSON.parse(contract(root, "check").stdout).changed, ["skills/engineering/tdd"]);

  const other = fixture();
  contract(other, "pin");
  rmSync(join(other, "skills/engineering/to-tickets"), { recursive: true });
  const removed = contract(other, "check");
  assert.equal(removed.status, 1);
  assert.deepEqual(JSON.parse(removed.stdout).changed, ["skills/engineering/to-tickets"]);

  const forged = fixture();
  const lock = JSON.parse(readFileSync(join(forged, LOCK), "utf8"));
  lock.dependencies[0].sha256 = "0".repeat(64);
  write(forged, LOCK, JSON.stringify(lock));
  assert.equal(contract(forged, "check").status, 1);
});

test("pin after a reviewed change makes the check pass again", () => {
  const root = fixture();
  contract(root, "pin");
  write(root, "skills/engineering/to-tickets/SKILL.md", "---\nname: to-tickets\n---\nNew format.\n");
  assert.equal(contract(root, "check").status, 1);
  contract(root, "pin");
  assert.equal(contract(root, "check").status, 0);
});

test("an unknown command is a usage error", () => {
  assert.equal(contract(fixture(), "bogus").status, 2);
});
