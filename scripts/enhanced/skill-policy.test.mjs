// Seam: the shipped skills as files. Approving a waiver, a deferral, a new
// ticket or more review rounds is the user's alone, so no model-invoked skill may
// carry the command that records one, and the user-invoked orchestrator that
// asks the user must.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const enhanced = join(here, "..", "..", "skills", "enhanced");

/** Every file of every enhanced skill that a model reads: its SKILL.md and its docs. */
function skills() {
  return readdirSync(enhanced, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const dir = join(enhanced, name);
      const source = readFileSync(join(dir, "SKILL.md"), "utf8");
      const meta = parse(source.match(/^---\n([\s\S]*?)\n---/)[1]);
      const text = readdirSync(dir, { recursive: true })
        .filter((path) => path.endsWith(".md"))
        .map((path) => readFileSync(join(dir, path), "utf8"))
        .join("\n");
      return { name, userInvoked: meta["disable-model-invocation"] === true, text };
    });
}

const APPROVAL = /gate-approve|create-ticket/;

test("no model-invoked skill carries an approval command", () => {
  const offenders = skills()
    .filter(({ userInvoked, text }) => !userInvoked && APPROVAL.test(text))
    .map(({ name }) => name);
  assert.deepEqual(offenders, []);
});

// Each user-invoked orchestrator that runs the bounded loop hands the user's
// decisions to the user, so each carries the approval commands.
for (const name of ["review-resolve", "implement-reviewed", "review-resolve-spec"]) {
  test(`the user-invoked ${name} asks for each kind of approval`, () => {
    const { text, userInvoked } = skills().find((skill) => skill.name === name);
    assert.equal(userInvoked, true);
    for (const kind of ["waiver", "deferral", "extension"]) {
      assert.match(text, new RegExp(`gate-approve[^\\n]*--kind ${kind}`));
    }
  });
}

// Only the user may approve a new ticket, so the user-invoked review-resolve-spec
// asks for it, and the model-invoked skills never carry the command.
test("the user-invoked review-resolve-spec asks before it creates a ticket", () => {
  const { text, userInvoked } = skills().find((skill) => skill.name === "review-resolve-spec");
  assert.equal(userInvoked, true);
  assert.match(text, /create-ticket --run-dir[^\n]*--statement/);
});

test("the loop's skill tells the model it approves nothing", () => {
  const { text } = skills().find(({ name }) => name === "review-and-resolve");
  assert.match(text, /You approve nothing/);
});

const root = join(here, "..", "..", "skills");

/** Every skill of every bucket, upstream's included, with whether only the user can reach it. */
function allSkills() {
  return readdirSync(root, { withFileTypes: true })
    .filter((bucket) => bucket.isDirectory())
    .flatMap((bucket) =>
      readdirSync(join(root, bucket.name), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, bucket.name, entry.name, "SKILL.md"))
        .filter((path) => existsSync(path))
        .map((path) => {
          const meta = parse(readFileSync(path, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
          return { name: meta.name, userInvoked: meta["disable-model-invocation"] === true };
        }),
    );
}

/** The skills a skill's steps tell the model to call through the Skill tool. */
const skillCalls = (text) =>
  [...text.matchAll(/Skill tool (?:with|twice, for) [`"]([a-z-]+)[`"]/g)].map((match) => match[1]);

test("no skill tells the model to call a user-invoked skill, upstream's implement included", () => {
  const userInvoked = new Set(allSkills().filter((s) => s.userInvoked).map((s) => s.name));
  assert.ok(userInvoked.has("implement"), "upstream's implement should read as user-invoked");
  const offenders = skills().flatMap(({ name, text }) =>
    skillCalls(text)
      .filter((called) => userInvoked.has(called))
      .map((called) => `${name} calls ${called}`),
  );
  assert.deepEqual(offenders, []);
});

test("every skill a skill calls exists", () => {
  const known = new Set(allSkills().map((s) => s.name));
  const missing = skills().flatMap(({ name, text }) =>
    skillCalls(text)
      .filter((called) => !known.has(called))
      .map((called) => `${name} calls ${called}`),
  );
  assert.deepEqual(missing, []);
});

test("the implement-reviewed orchestrator runs the loop and the upstream skills it reuses", () => {
  const { text } = skills().find(({ name }) => name === "implement-reviewed");
  assert.deepEqual(
    [...new Set(skillCalls(text))].sort(),
    ["independent-review", "review-and-resolve", "tdd"].sort(),
  );
});

const CLI = join(enhanced, "independent-review", "scripts", "cli.mjs");

test("every spec command a skill names is one the helper CLI has", () => {
  const named = new Set(
    skills().flatMap(({ text }) =>
      [...text.matchAll(/`(prepare-spec|spec-status|reopen-spec|create-ticket|spec-repair-status|spec-close)[ `]/g)].map((m) => m[1]),
    ),
  );
  assert.deepEqual(
    [...named].sort(),
    ["create-ticket", "prepare-spec", "reopen-spec", "spec-close", "spec-repair-status", "spec-status"],
  );
  const unknown = [...named].filter((command) => {
    const { stdout } = spawnSync(process.execPath, [CLI, command], { encoding: "utf8" });
    return /unknown command/.test(JSON.parse(stdout).message);
  });
  assert.deepEqual(unknown, []);
});

test("every gate and implement command a skill names is one the helper CLI has", () => {
  const skillNames = new Set(allSkills().map((s) => s.name));
  const named = new Set(
    skills()
      .flatMap(({ text }) => [...text.matchAll(/`((?:gate|implement)-[a-z]+)[ `]/g)].map((m) => m[1]))
      .filter((word) => !skillNames.has(word)),
  );
  assert.ok(named.has("implement-begin") && named.has("implement-status"));
  const unknown = [...named].filter((command) => {
    // A known command asked for nothing says what it needs. An unknown one lists the commands.
    const { stdout } = spawnSync(process.execPath, [CLI, command], { encoding: "utf8" });
    return /unknown command/.test(JSON.parse(stdout).message);
  });
  assert.deepEqual(unknown, []);
});

test("the implement-spec-reviewed orchestrator calls only the supporting skills it needs", () => {
  const { text, userInvoked } = skills().find(({ name }) => name === "implement-spec-reviewed");
  assert.equal(userInvoked, true);
  assert.deepEqual(
    [...new Set(skillCalls(text))].sort(),
    ["domain-modeling", "independent-review", "review-and-resolve", "tdd", "ticket-lifecycle"],
  );
});

// The run is unattended and merges nothing, so the orchestrator carries no approval
// command, never merges a pull request, and drives scheduling only through the helper.
test("the implement-spec-reviewed orchestrator approves nothing and merges no pull request", () => {
  const { text } = skills().find(({ name }) => name === "implement-spec-reviewed");
  assert.doesNotMatch(text, /gate-approve|create-ticket --run-dir/);
  assert.doesNotMatch(text, /gh pr (merge|ready)|git push/);
  const commands = [
    "schedule-status",
    "schedule-start",
    "schedule-merge-begin",
    "schedule-merge-end",
    "schedule-block",
    "schedule-checkpoint",
    "schedule-repair-begin",
    "schedule-final",
    "schedule-cleanup",
  ];
  for (const command of commands) {
    assert.match(text, new RegExp(`\`${command} --spec`));
  }
});

test("every scheduling command a skill names is one the helper CLI has", () => {
  const named = new Set(
    skills().flatMap(({ text }) => [...text.matchAll(/`(schedule-[a-z-]+)[ `]/g)].map((m) => m[1])),
  );
  assert.deepEqual(
    [...named].sort(),
    [
      "schedule-block",
      "schedule-checkpoint",
      "schedule-cleanup",
      "schedule-final",
      "schedule-merge-begin",
      "schedule-merge-end",
      "schedule-repair-begin",
      "schedule-start",
      "schedule-status",
    ],
  );
  const unknown = [...named].filter((command) => {
    const { stdout } = spawnSync(process.execPath, [CLI, command], { encoding: "utf8" });
    return /unknown command/.test(JSON.parse(stdout).message);
  });
  assert.deepEqual(unknown, []);
});

test("every pre-flight command a skill names is one the helper CLI has", () => {
  const named = new Set(
    skills().flatMap(({ text }) => [...text.matchAll(/`(preflight|plan-write|plan-check)[ `]/g)].map((m) => m[1])),
  );
  assert.deepEqual([...named].sort(), ["plan-check", "plan-write", "preflight"]);
  const unknown = [...named].filter((command) => {
    const { stdout } = spawnSync(process.execPath, [CLI, command], { encoding: "utf8" });
    return /unknown command/.test(JSON.parse(stdout).message);
  });
  assert.deepEqual(unknown, []);
});
