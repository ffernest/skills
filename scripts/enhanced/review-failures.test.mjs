// Seam: the helper CLI, run as a process against fixture repositories. These
// tests cover a reviewer that cannot produce a report the run may use.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SOURCE,
  TICKET,
  blocked,
  cli,
  cliAt,
  external,
  fixtureRepo,
  git,
  internal,
  prepare,
  read,
  readJson,
  recorded,
  replyFor,
  report,
  runWith,
  scriptedAdapter,
  startCli,
  tempDir,
  write,
} from "./fixtures/review-harness.mjs";

test("a reviewer that never finishes is stopped at the timeout and BLOCKED (T03)", async () => {
  const repo = fixtureRepo({ config: external({ timeoutSeconds: 1 }) });
  const late = join(tempDir(), "late");
  const adapter = scriptedAdapter({ spawnLater: { path: late, afterMs: 5000 }, hang: true });

  const started = Date.now();
  blocked(runWith(repo, prepare(repo), adapter), "reviewer-timeout");
  assert.ok(Date.now() - started < 20_000, "the timeout is enforced");
  assert.deepEqual(recorded(repo), []);

  await sleep(5000);
  assert.equal(existsSync(late), false, "what the reviewer started is stopped with it");
});

test("interrupting the CLI stops the reviewer too", async () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const late = join(tempDir(), "late");
  const adapter = scriptedAdapter({ spawnLater: { path: late, afterMs: 4000 }, hang: true });

  const running = startCli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapter.dir);
  const ended = new Promise((resolve) => running.on("exit", (code, signal) => resolve(signal)));
  while (adapter.calls() === 0) await sleep(50);
  await sleep(500);
  running.kill("SIGTERM");
  assert.equal(await ended, "SIGTERM");
  await sleep(4500);
  assert.equal(existsSync(late), false);
});

test("what a reviewer leaves running is stopped before its report is recorded (T04)", async () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const adapter = scriptedAdapter({
    spawnLater: { path: "src/greet.mjs", afterMs: 5000 },
    reply: report(),
  });

  const { status, json } = runWith(repo, run, adapter);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  await sleep(5500);
  assert.equal(read(run.snapshotPath, "src/greet.mjs"), SOURCE);
});

test("a process that escapes the reviewer's group cannot hold the run open", () => {
  const repo = fixtureRepo();
  const late = join(tempDir(), "late");
  const adapter = scriptedAdapter({
    spawnLater: { path: late, afterMs: 15_000, escape: true },
    reply: report(),
  });

  const started = Date.now();
  assert.equal(runWith(repo, prepare(repo), adapter).status, 0);
  assert.ok(Date.now() - started < 12_000, "the run did not wait for it");
});

const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));

const reasons = (json) => json.attempts.map((attempt) => attempt.reason);

for (const [name, config, step, reason] of [
  ["times out", external({ timeoutSeconds: 1 }), { hang: true }, "reviewer-timeout"],
  ["replies with invalid JSON", external(), { reply: "{ not json" }, "report-not-json"],
  [
    "reports on another SHA",
    external(),
    { reply: report({ targetSha: "0".repeat(40) }) },
    "report-scope",
  ],
  ["reports on another axis", external(), { reply: report({ axis: "standards" }) }, "report-schema"],
  [
    "leaves out a mandatory field",
    external(),
    { reply: without(report(), "criteria") },
    "report-schema",
  ],
  ["breaks a report rule", external(), { reply: report({ criteria: [] }) }, "report-rules"],
  ["exits non-zero", external(), { reply: report(), exit: 7 }, "reviewer-failed"],
  [
    "does not have the configured model (T27)",
    external({ model: "reviewer-model-9" }),
    { models: ["reviewer-model-1"], reply: report() },
    "reviewer-failed",
  ],
]) {
  test(`a reviewer that ${name} is tried three times, then BLOCKED (T03)`, () => {
    const repo = fixtureRepo({ config });
    const run = prepare(repo);
    const adapter = scriptedAdapter(step);

    const result = runWith(repo, run, adapter);
    blocked(result, reason);
    assert.equal(adapter.calls(), 3);
    assert.deepEqual(reasons(result.json), [reason, reason, reason]);
    assert.equal(result.json.attemptsLeft, 0);
    assert.deepEqual(recorded(repo), []);

    // The bound holds however often the command is repeated.
    const again = runWith(repo, run, adapter);
    blocked(again, "run-closed");
    assert.deepEqual(reasons(again.json), [reason, reason, reason]);
    assert.equal(adapter.calls(), 3);
  });
}

test("a retry is another attempt at the same review, not a new review round", () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const adapter = scriptedAdapter({ exit: 1 }, { reply: "not json" }, { reply: report() });

  const { status, json } = runWith(repo, run, adapter);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(adapter.calls(), 3);
  const reviews = `01-greet/${run.runId}`;
  assert.deepEqual(recorded(repo), [`${reviews}/AUDIT-001.json`, `${reviews}/AUDIT-001.md`]);
  const record = readJson(json.reportJson);
  assert.equal(record.reviewId, "AUDIT-001");
  assert.equal(record.attempt, 3);
  assert.deepEqual(record.discardedAttempts, ["reviewer-failed", "report-not-json"]);
  assert.match(
    readFileSync(json.reportMarkdown, "utf8"),
    /Reviewer attempt: 3 \(discarded: reviewer-failed, report-not-json\)/,
  );
});

test("a first reply that is accepted discards nothing", () => {
  const repo = fixtureRepo();
  const { json } = runWith(repo, prepare(repo), scriptedAdapter({ reply: report() }));
  const record = readJson(json.reportJson);
  assert.equal(record.attempt, 1);
  assert.deepEqual(record.discardedAttempts, []);
});

for (const [name, definition] of [
  ["has no definition", null],
  ["names a missing executable (T27)", { argv: ["no-such-reviewer-binary"] }],
  ["names a program that is not executable", { argv: [tmpdir()] }],
  ["has a definition that is not JSON", "{nope"],
  ["has a definition with no argv", {}],
  ["has a definition with an empty argv", { argv: [] }],
  ["has a definition with an unknown field", { argv: ["node"], shell: true }],
  ["names a parser nothing provides", { argv: ["node"], parser: "toString" }],
]) {
  test(`an adapter that ${name} is BLOCKED without a retry`, () => {
    const repo = fixtureRepo();
    const run = prepare(repo);
    const dir = tempDir();
    if (definition !== null) {
      const text = typeof definition === "string" ? definition : JSON.stringify(definition);
      write(dir, "mock.json", text);
    }

    const result = runWith(repo, run, { dir });
    blocked(result, "reviewer-unavailable");
    assert.deepEqual(reasons(result.json), ["reviewer-unavailable"]);
    assert.equal(result.json.attemptsLeft, 0);
    assert.deepEqual(recorded(repo), []);
    blocked(runWith(repo, run, scriptedAdapter({ reply: report() })), "run-closed");
  });
}

const BROKEN = "export const greet = () => 'rewritten by the reviewer';\n";

const COMMIT = ["-c", "user.name=R", "-c", "user.email=r@example.invalid", "commit", "-qam", "fix"];

/** A reviewer that did this has not reviewed the code it was given. */
function mutationRejected(step, changed, { repo = fixtureRepo() } = {}) {
  const head = git(repo, "rev-parse", "HEAD");
  const run = prepare(repo);
  const adapter = scriptedAdapter(typeof step === "function" ? step(repo, run) : step);

  const result = runWith(repo, run, adapter);
  blocked(result, "source-changed");
  assert.ok(result.json.details.includes(changed), JSON.stringify(result.json.details));
  assert.equal(adapter.calls(), 1, "a reviewer that changed the source is not asked again");
  assert.equal(result.json.attemptsLeft, 0);
  assert.deepEqual(recorded(repo), []);
  blocked(runWith(repo, run, scriptedAdapter({ reply: report() })), "run-closed");
  return { repo, run, head };
}

for (const [name, step, changed] of [
  ["edits a file", { write: { "src/greet.mjs": BROKEN } }, "snapshot: src/greet.mjs"],
  ["deletes a file", { remove: ["src/greet.mjs"] }, "snapshot: src/greet.mjs"],
  ["adds a file", { write: { "src/fix.mjs": BROKEN } }, "snapshot: src/fix.mjs"],
  [
    "stages a new file",
    { write: { "src/fix.mjs": BROKEN }, git: [["add", "src/fix.mjs"]] },
    "snapshot: src/fix.mjs",
  ],
  [
    "commits its edit",
    { write: { "src/greet.mjs": BROKEN }, git: [COMMIT] },
    "snapshot: HEAD",
  ],
  [
    "hides its edit from git status",
    {
      git: [["update-index", "--assume-unchanged", "src/greet.mjs"]],
      write: { "src/greet.mjs": BROKEN },
    },
    "snapshot: src/greet.mjs",
  ],
  [
    "makes a file executable",
    { git: [["update-index", "--chmod=+x", "src/greet.mjs"]], chmod: ["src/greet.mjs"] },
    "snapshot: src/greet.mjs",
  ],
  ["destroys the snapshot's git data", { remove: [".git"] }, "snapshot: HEAD"],
  [
    "rewrites the requirements it was given",
    { write: { "../requirements/01-greet.md": "- [x] anything goes\n" } },
    "run: requirements/01-greet.md",
  ],
]) {
  test(`a reviewer that ${name} has its report rejected (T04)`, () => {
    const { repo, head } = mutationRejected({ ...step, reply: report() }, changed);
    assert.equal(read(repo, "src/greet.mjs"), SOURCE, "the original code is untouched");
    assert.equal(git(repo, "rev-parse", "HEAD"), head);
    assert.equal(git(repo, "status", "--porcelain"), "");
  });
}

test("a reviewer that edits the original repository is rejected, and nothing is reverted", () => {
  const step = (repo) => ({ write: { [join(repo, "src/greet.mjs")]: BROKEN }, reply: report() });
  const { repo } = mutationRejected(step, "repository: src/greet.mjs");
  assert.equal(read(repo, "src/greet.mjs"), BROKEN, "the CLI never discards a file's content");
});

// git status says nothing about a file with either flag set.
for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
  test(`an edit to the repository hidden by ${flag} is still rejected (T04)`, () => {
    const repo = fixtureRepo({ config: internal() });
    const run = prepare(repo);
    git(repo, "update-index", flag, "src/greet.mjs");
    write(repo, "src/greet.mjs", BROKEN);
    assert.equal(git(repo, "status", "--porcelain"), "", "git status is blind to the edit");

    const result = subagent(repo, run, replyFor(run));
    blocked(result, "source-changed");
    assert.deepEqual(result.json.details, ["repository: src/greet.mjs"]);
    assert.deepEqual(recorded(repo), []);
    assert.equal(read(repo, "src/greet.mjs"), BROKEN, "nothing is reverted");
  });
}

test("a reviewer that edits an uncommitted ticket is rejected", () => {
  const repo = fixtureRepo({ files: { ".gitignore": ".scratch/\n" } });
  const step = () => ({ write: { [join(repo, TICKET)]: "# 01\n" }, reply: report() });
  mutationRejected(step, `repository: ${TICKET}`, { repo });
});

test("a reviewer that discards uncommitted work in the repository is rejected", () => {
  const repo = fixtureRepo();
  write(repo, "src/greet.mjs", "export const greet = () => 'work in progress';\n");
  const run = prepare(repo, "--isolate");
  const adapter = scriptedAdapter({
    write: { [join(repo, "src/greet.mjs")]: SOURCE },
    reply: report(),
  });
  const result = runWith(repo, run, adapter);
  blocked(result, "source-changed");
  assert.deepEqual(result.json.details, ["repository: src/greet.mjs"]);
});

for (const [name, end] of [
  ["then fails", { exit: 1 }],
  ["then never finishes", { hang: true }],
]) {
  test(`a reviewer that edits a file, ${name} is not retried (T04)`, () => {
    const repo = fixtureRepo({ config: external({ timeoutSeconds: 1 }) });
    mutationRejected({ write: { "src/greet.mjs": BROKEN }, ...end }, "snapshot: src/greet.mjs", {
      repo,
    });
  });
}

test("a reviewer that plants a record of its own run is rejected", () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const planted = `.scratch/greeting/reviews/01-greet/${run.runId}`;
  const adapter = scriptedAdapter({
    write: { [join(repo, planted, "AUDIT-001.json")]: "{}" },
    exit: 1,
  });

  const result = runWith(repo, run, adapter);
  blocked(result, "source-changed");
  assert.deepEqual(result.json.details, [`repository: ${planted}/AUDIT-001.json`]);
  assert.equal(adapter.calls(), 1);
});

test("the CLI never writes through a link the reviewer left at the report path", () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const adapter = scriptedAdapter({
    link: { [run.reportPath]: join(repo, "src/greet.mjs") },
    reply: report(),
  });
  assert.equal(runWith(repo, run, adapter).status, 0);
  assert.equal(read(repo, "src/greet.mjs"), SOURCE);
});

// Whatever hides a new file from git must not be of the reviewer's making.
const HIDDEN = "snapshot: lib/new.js";

for (const [name, step] of [
  ["a new .gitignore that hides itself", { write: { "lib/.gitignore": "*\n" } }],
  ["its own .git/info/exclude", { write: { ".git/info/exclude": "lib/\n" } }],
  [
    "its own core.excludesFile",
    {
      write: { ".git/my-excludes": "lib/\n" },
      git: [["config", "core.excludesFile", ".git/my-excludes"]],
    },
  ],
]) {
  test(`a reviewer that hides a new file with ${name} has its report rejected (T04)`, () => {
    const files = { ...step.write, "lib/new.js": BROKEN };
    mutationRejected({ ...step, write: files, reply: report() }, HIDDEN);
  });
}

for (const [name, hide] of [
  ["a new .gitignore that hides itself", (repo) => write(repo, "lib/.gitignore", "*\n")],
  ["the repository's .git/info/exclude", (repo) => write(repo, ".git/info/exclude", "lib/\n")],
  [
    "the repository's core.excludesFile",
    (repo) => {
      write(repo, ".git/my-excludes", "lib/\n");
      git(repo, "config", "core.excludesFile", join(repo, ".git/my-excludes"));
    },
  ],
]) {
  test(`a new file in the repository hidden with ${name} is still rejected (T04)`, () => {
    const repo = fixtureRepo({ config: internal() });
    const run = prepare(repo);
    hide(repo);
    write(repo, "lib/new.js", BROKEN);
    assert.equal(git(repo, "status", "--porcelain"), "", "git status is blind to the file");

    const result = subagent(repo, run, replyFor(run));
    blocked(result, "source-changed");
    assert.ok(
      result.json.details.includes("repository: lib/new.js"),
      JSON.stringify(result.json.details),
    );
    assert.deepEqual(recorded(repo), []);
    assert.equal(read(repo, "lib/new.js"), BROKEN, "nothing is removed");
  });
}

test("the ignore rules in place at prepare still cover what is written later", () => {
  const excludes = tempDir();
  write(excludes, "ignore", "*.swp\n");
  const repo = fixtureRepo({
    config: internal(),
    files: {
      ".gitignore": "node_modules/\nbuild/*\n!build/keep\n",
      "src/.gitignore": "out/\n:odd name\n",
    },
  });
  write(repo, ".git/info/exclude", "local-notes/\n");
  git(repo, "config", "core.excludesFile", join(excludes, "ignore"));
  const run = prepare(repo);
  for (const path of [
    // A package's own ignore file, inside a directory that is already ignored.
    "node_modules/dep/.gitignore",
    "node_modules/dep/index.js",
    "build/app.js",
    "src/out/app.js",
    "src/:odd name",
    "local-notes/today.md",
    "src/.greet.mjs.swp",
  ]) {
    write(repo, path, "*\n");
  }
  for (const path of ["node_modules/dep/.gitignore", "build/app.js", "src/out/app.js"]) {
    write(run.snapshotPath, path, "*\n");
  }

  const { status, json } = subagent(repo, run, replyFor(run));
  assert.equal(status, 0, JSON.stringify(json, null, 2));
});

test("dependencies and test output that git ignores are not source changes", () => {
  const repo = fixtureRepo();
  const adapter = scriptedAdapter({
    write: { "node_modules/dep/index.js": "x", "coverage/lcov.info": "x" },
    reply: report(),
  });
  const { status, json } = runWith(repo, prepare(repo), adapter);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
});

test("a tree that changed before the reviewer started is not sent to it", () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  write(run.snapshotPath, "src/greet.mjs", BROKEN);
  const adapter = scriptedAdapter({ reply: report() });
  blocked(runWith(repo, run, adapter), "source-changed");
  assert.equal(adapter.calls(), 0);
});

/** Stands in for dispatching a native subagent: `reply` is the file it leaves. */
function subagent(repo, run, reply) {
  if (reply !== undefined) write(run.runDir, relative(run.runDir, run.reportPath), reply);
  return cli(repo, "record", "--run-dir", run.runDir);
}

for (const [name, reply, reason] of [
  ["writes no report, as one that timed out would", () => undefined, "report-missing"],
  ["writes invalid JSON", () => "{ not json", "report-not-json"],
  [
    "reports on another SHA",
    (run) => replyFor(run, report({ targetSha: "0".repeat(40) })),
    "report-scope",
  ],
  [
    "reports on another axis",
    (run) => replyFor(run, report({ axis: "standards" })),
    "report-schema",
  ],
  [
    "leaves out a mandatory field",
    (run) => replyFor(run, without(report(), "errors")),
    "report-schema",
  ],
]) {
  test(`an internal reviewer that ${name} gets three attempts, then BLOCKED`, () => {
    const repo = fixtureRepo({ config: internal() });
    const run = prepare(repo);
    for (const left of [2, 1, 0]) {
      const result = subagent(repo, run, reply(run));
      blocked(result, reason);
      assert.equal(result.json.attemptsLeft, left);
      assert.equal(result.json.attempts.length, 3 - left);
    }
    blocked(subagent(repo, run, replyFor(run)), "run-closed");
    assert.deepEqual(recorded(repo), []);
  });
}

test("a rejected report is set aside, so only a new subagent's report can follow it", () => {
  const repo = fixtureRepo({ config: internal() });
  const run = prepare(repo);
  blocked(subagent(repo, run, "{ not json"), "report-not-json");
  assert.equal(existsSync(run.reportPath), false);
  blocked(subagent(repo, run), "report-missing");

  const { status, json } = subagent(repo, run, replyFor(run));
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  const record = readJson(json.reportJson);
  assert.equal(record.reviewId, "AUDIT-001");
  assert.equal(record.attempt, 3);
  assert.deepEqual(record.discardedAttempts, ["report-not-json", "report-missing"]);
  assert.equal(recorded(repo).length, 2, "one review: its JSON and its Markdown");
});

for (const [name, path, changed] of [
  ["the snapshot", (run) => join(run.snapshotPath, "src/greet.mjs"), "snapshot: src/greet.mjs"],
  ["the repository", (run, repo) => join(repo, "src/greet.mjs"), "repository: src/greet.mjs"],
]) {
  test(`an internal reviewer that edits ${name} is rejected with no retry (T04)`, () => {
    const repo = fixtureRepo({ config: internal() });
    const run = prepare(repo);
    writeFileSync(path(run, repo), "export const greet = () => 'rewritten';\n");

    const result = subagent(repo, run, replyFor(run));
    blocked(result, "source-changed");
    assert.deepEqual(result.json.details, [changed]);
    assert.equal(result.json.attemptsLeft, 0);
    assert.deepEqual(recorded(repo), []);
    blocked(subagent(repo, run, replyFor(run)), "run-closed");
  });
}

test("a configured external reviewer that fails is never replaced by another (T27)", () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const selfReview = () => subagent(repo, run, replyFor(run));

  blocked(selfReview(), "wrong-reviewer-mode");
  blocked(runWith(repo, run, { dir: tempDir() }), "reviewer-unavailable");
  blocked(selfReview(), "wrong-reviewer-mode");
  // The run keeps the reviewer it was prepared with, whatever the config says now.
  write(repo, "docs/agents/review-config.json", JSON.stringify(internal()));
  blocked(selfReview(), "wrong-reviewer-mode");
  assert.deepEqual(recorded(repo), []);
  // With nothing recorded, the failed run cannot touch the ticket either.
  const ticket = read(repo, TICKET);
  blocked(cli(repo, "reopen", "--run-dir", run.runDir), "report-missing");
  assert.equal(read(repo, TICKET), ticket);
});

test("an adapter the skill does not ship is BLOCKED (T27)", () => {
  const config = { ...external({ adapter: "not-shipped" }), authorizedAdapters: ["not-shipped"] };
  const repo = fixtureRepo({ config });
  const run = prepare(repo);
  blocked(cli(repo, "run", "--run-dir", run.runDir), "reviewer-unavailable");
});

test("an installed bundle with a missing reviewer executable is BLOCKED (T27)", () => {
  const bundle = join(tempDir(), "bundle");
  const script = join(dirname(fileURLToPath(import.meta.url)), "build-bundle.mjs");
  const build = spawnSync(process.execPath, [script, "--out", bundle], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const repo = fixtureRepo();
  const run = prepare(repo);
  const adapters = tempDir();
  write(adapters, "mock.json", JSON.stringify({ argv: ["no-such-reviewer-binary"] }));
  const installed = join(bundle, "skills/enhanced/independent-review/scripts/cli.mjs");
  const args = ["run", "--run-dir", run.runDir, "--adapters-dir", adapters];
  blocked(cliAt(installed, repo, ...args), "reviewer-unavailable");
  assert.deepEqual(recorded(repo), []);
});

for (const [name, config, detail] of [
  ["a timeout of zero", external({ timeoutSeconds: 0 }), /at least 1/],
  ["a timeout beyond a day", external({ timeoutSeconds: 86_401 }), /at most 86400/],
  ["a timeout that is not a whole number", external({ timeoutSeconds: 1.5 }), /integer/],
  [
    "a timeout in internal mode, where the CLI cannot enforce it",
    internal({ timeoutSeconds: 60 }),
    /timeoutSeconds/,
  ],
]) {
  test(`${name} is refused as config`, () => {
    const result = cli(fixtureRepo({ config }), "prepare", "--ticket", TICKET);
    blocked(result, "config-invalid");
    assert.match(result.json.details.join("\n"), detail);
  });
}
