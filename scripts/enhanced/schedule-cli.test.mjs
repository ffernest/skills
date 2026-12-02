// Seam: the helper CLI, run as a process, for the gated scheduling of
// `implement-spec-reviewed`: the frontier under gate results, the one lane that
// serialises merges, and the merge records a gate reviews from. Tests assert only
// on exit codes, JSON output and files. Real gates are driven through the CLI
// (internal reviewers, played by writing the reports a subagent would write).
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  blocked,
  changeReport,
  cli,
  cliAsync,
  fixtureRepo,
  git,
  internal,
  ok,
  read,
  readJson,
  replyFor,
  report,
  tempDir,
  write,
} from "./fixtures/review-harness.mjs";

const SPEC = ".scratch/greeting/spec.md";
const SCHEDULE = ".scratch/greeting/reviews/spec/schedule.json";
const ANSWERS = "answers.json";

const ticket = (number, { blockedBy = "None", status = "ready-for-agent", box = " " } = {}) =>
  `# ${number}: Ticket ${number}

**What to build:** Something.

**Blocked by:** ${blockedBy}

**Status:** ${status}

- [${box}] Criterion of ${number}
`;

const path = (name) => `.scratch/greeting/issues/${name}.md`;

/** 01 -> 02 -> 04, and 03 on its own. */
const feature = (overrides = {}) => ({
  [path("01-one")]: ticket("01"),
  [path("02-two")]: ticket("02", { blockedBy: "01" }),
  [path("03-three")]: ticket("03"),
  [path("04-four")]: ticket("04", { blockedBy: "02" }),
  ...overrides,
});

const answers = (ids) => ({
  schemaVersion: 1,
  tickets: ids.map((id) => ({ ticket: id, seams: `Seams of ${id}.` })),
  reviewers: ["internal"],
  reviewerBudget: 30,
  checkpoints: { kind: "end" },
  checks: [],
  decisions: [],
});

const IDS = ["01-one", "02-two", "03-three", "04-four"];

const preflight = (repo, ids = IDS) => {
  write(repo, ANSWERS, JSON.stringify(answers(ids)));
  ok(repo, "plan-write", "--spec", SPEC, "--answers", ANSWERS);
};

/** A repository with a valid run plan. Pre-flight leaves the plan and the answers uncommitted, so they are committed. */
function planned(files = feature(), ids = IDS) {
  const repo = fixtureRepo({ config: { ...internal(), qualityGates: ["true"] }, files: { [path("01-greet")]: null, ...files } });
  preflight(repo, ids);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "pre-flight");
  return repo;
}

const spec = ["--spec", SPEC];
const status = (repo) => ok(repo, "schedule-status", ...spec);
const states = (repo) => Object.fromEntries(status(repo).tickets.map(({ ticket: id, state }) => [id, state]));
const call = (repo, command, id, ...extra) => cli(repo, command, ...spec, "--ticket", id, ...extra);
const callOk = (repo, command, id, ...extra) => ok(repo, command, ...spec, "--ticket", id, ...extra);

/** A fresh worktree directory outside the repository, which does not exist yet. */
const newWorktree = () => join(tempDir(), "worktree");

/** Starts a ticket and does the work the implementer would, committed in its own worktree. */
function implement(repo, id, file = `src/${id}.mjs`) {
  const started = callOk(repo, "schedule-start", id, "--worktree", newWorktree());
  git(repo, ...started.create.split(" ").slice(1));
  write(started.worktree, file, `export const ${id.replace(/\W/g, "_")} = 1;\n`);
  git(started.worktree, "add", "--", file);
  git(started.worktree, "commit", "--quiet", "-m", `implement ${id}`);
  return started;
}

/** Opens the lane, merges the branch, and closes the merge: what the orchestrator does. */
function merge(repo, id, branch) {
  const begun = callOk(repo, "schedule-merge-begin", id);
  git(repo, "merge", "--no-ff", "--quiet", "-m", `merge ${id}`, branch);
  return { begun, ended: callOk(repo, "schedule-merge-end", id) };
}

const ticketPath = (id) => path(id);

/** One recorded audit of the checked-out HEAD for the ticket, where its one criterion gets `result`. */
function auditOf(repo, id, result = "PASS") {
  const run = ok(repo, "prepare", "--ticket", ticketPath(id), "--isolate");
  const base = report().criteria[0];
  const body = report({ criteria: [{ ...base, result, tests: [{ command: "node --test", outcome: result === "PASS" ? "passed" : "failed", detail: "asserts it" }] }], findings: result === "PASS" ? [] : [{ id: "AUD-001", criterionId: "AC1", severity: "major", blocking: true, location: "src/greet.mjs:1", citation: "AC1", evidence: "it fails", remedy: "fix it", disposition: "OPEN" }] });
  writeFileSync(run.reportPath, replyFor(run, body));
  ok(repo, "record", "--run-dir", run.runDir);
  return run;
}

/** The two-axis change review of everything since `base`, clean, recorded. */
function changeOf(repo, id, base) {
  const run = ok(repo, "prepare-change", "--ticket", ticketPath(id), "--base", base, "--cumulative", "--isolate");
  if (run.changeReview === false) return null;
  for (const review of run.reviews) {
    writeFileSync(review.reportPath, replyFor({ ...run, ...review }, changeReport(review.axis)));
    ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
  }
  return run;
}

/** Takes in one round at the current HEAD and closes the ticket's gate, as `review-and-resolve` does. */
function gate(repo, id, base, result = "PASS") {
  const audit = auditOf(repo, id, result);
  const change = changeOf(repo, id, base);
  ok(repo, "gate-round", "--ticket", ticketPath(id), "--audit", audit.runDir, ...(change ? ["--change", change.runDir] : []));
  return cli(repo, "gate-close", "--ticket", ticketPath(id));
}

/** A gate that skips the change review, or reviews from the wrong base, and still resolves the ticket. */
function misreviewedGate(repo, id, { skipChange = false, base }) {
  const audit = auditOf(repo, id);
  const change = skipChange ? null : changeOf(repo, id, base);
  ok(repo, "gate-round", "--ticket", ticketPath(id), "--audit", audit.runDir, ...(change ? ["--change", change.runDir] : []));
  return cli(repo, "gate-close", "--ticket", ticketPath(id));
}

/** The tracker write a resolving gate leaves: the ticket file, committed by name. */
function commitTicket(repo, id) {
  git(repo, "add", "--", ticketPath(id));
  git(repo, "commit", "--quiet", "-m", `resolve ${id}`);
}

/** Runs a ticket from start to a resolving gate, with its tracker write committed. */
function deliver(repo, id) {
  const started = implement(repo, id);
  const { ended } = merge(repo, id, started.branch);
  const closed = gate(repo, id, ended.before);
  assert.equal(closed.status, 0, JSON.stringify(closed.json, null, 2));
  commitTicket(repo, id);
  return { started, ended };
}

test("a ticket whose blockers have not passed is off the frontier, and may not start", () => {
  const repo = planned();
  const now = status(repo);
  assert.deepEqual(now.frontier, ["01-one", "03-three"]);
  assert.deepEqual(states(repo), {
    "01-one": "ready",
    "02-two": "pending",
    "03-three": "ready",
    "04-four": "pending",
  });
  const refusal = call(repo, "schedule-start", "02-two", "--worktree", newWorktree());
  blocked(refusal, "not-on-frontier");
  assert.match(refusal.json.details.join("\n"), /waits for 01-one/);
  assert.equal(existsSync(join(repo, SCHEDULE)), false, "a refused start records nothing");
});

test("a ticket resolved before pre-flight has passed, so what waits for it is on the frontier", () => {
  const repo = planned(feature({ [path("01-one")]: ticket("01", { status: "resolved", box: "x" }) }), ["02-two", "03-three", "04-four"]);
  assert.deepEqual(status(repo).frontier, ["02-two", "03-three"]);
  assert.equal(states(repo)["01-one"], "passed");
});

test("starting a ticket records its base and branch, and prints the worktree command and its seams", () => {
  const repo = planned();
  const head = git(repo, "rev-parse", "HEAD");
  const started = callOk(repo, "schedule-start", "01-one", "--worktree", newWorktree());
  assert.equal(started.baseSha, head);
  assert.equal(started.branch, "enhanced/greeting/01-one");
  assert.equal(started.seams, "Seams of 01-one.");
  assert.match(started.create, /^git worktree add -b enhanced\/greeting\/01-one /);
  assert.equal(readJson(join(repo, SCHEDULE)).tickets[0].started.baseSha, head);
  assert.equal(states(repo)["01-one"], "implementing");
  assert.deepEqual(status(repo).frontier, ["03-three"]);
  // A start whose worktree was never made (the git command failed) may be made again.
  const again = callOk(repo, "schedule-start", "01-one", "--worktree", newWorktree());
  assert.equal(again.baseSha, head);
  // Once the worktree exists, starting it again is a second implementer for the same ticket.
  git(repo, ...again.create.split(" ").slice(1));
  blocked(call(repo, "schedule-start", "01-one", "--worktree", newWorktree()), "not-on-frontier");
});

test("a worktree inside the repository, or one that exists, is refused", () => {
  const repo = planned();
  blocked(call(repo, "schedule-start", "01-one", "--worktree", join(repo, "wt")), "worktree-inside-repository");
  blocked(call(repo, "schedule-start", "01-one", "--worktree", tempDir()), "worktree-exists");
  assert.equal(existsSync(join(repo, SCHEDULE)), false);
});

test("the schedule needs a valid run plan, and a stale plan refuses it", () => {
  const repo = planned();
  write(repo, path("03-three"), ticket("03").replace("Something.", "Something else."));
  const result = cli(repo, "schedule-status", ...spec);
  blocked(result, "plan-stale");
  assert.match(result.json.details.join("\n"), /03-three changed since pre-flight/);
});

test("a merge records the HEAD before and after, and the gate reviews only that merged diff", () => {
  const repo = planned();
  deliver(repo, "03-three");
  const { started, ended } = (() => {
    const s = implement(repo, "01-one");
    return { started: s, ended: merge(repo, "01-one", s.branch).ended };
  })();

  assert.equal(ended.before, git(repo, "rev-parse", "HEAD~1"));
  assert.equal(ended.after, git(repo, "rev-parse", "HEAD"));
  assert.deepEqual(ended.gate, { base: ended.before, mergedHead: ended.after });
  const record = readJson(join(repo, SCHEDULE)).tickets.find((t) => t.ticket === "01-one");
  assert.equal(record.merge.before, ended.before);
  assert.equal(record.merge.after, ended.after);
  assert.equal(record.merge.tip, git(started.worktree, "rev-parse", "HEAD"));

  // From the HEAD before this merge, ticket 03's earlier work is not in the diff.
  const review = ok(repo, "prepare-change", "--ticket", ticketPath("01-one"), "--base", ended.before, "--cumulative", "--isolate");
  assert.deepEqual(review.reviews[0] && readJson(review.reviews[0].requestPath).changedFiles.map((f) => f.path), ["src/01-one.mjs"]);
});

test("the lane is held from the merge until the gate closes, so merges never overlap", () => {
  const repo = planned();
  const one = implement(repo, "01-one");
  const three = implement(repo, "03-three");

  callOk(repo, "schedule-merge-begin", "01-one");
  assert.equal(status(repo).lane.ticket, "01-one");
  assert.equal(status(repo).lane.phase, "merge");
  const second = call(repo, "schedule-merge-begin", "03-three");
  blocked(second, "lane-busy");
  assert.match(second.json.details.join("\n"), /01-one is in its merge/);

  git(repo, "merge", "--no-ff", "--quiet", "-m", "merge 01", one.branch);
  const ended = callOk(repo, "schedule-merge-end", "01-one");
  // Still held: its gate pins this HEAD, and another merge would make its reviews stale.
  assert.equal(status(repo).lane.phase, "gate");
  blocked(call(repo, "schedule-merge-begin", "03-three"), "lane-busy");

  const closed = gate(repo, "01-one", ended.before);
  assert.equal(closed.status, 0, JSON.stringify(closed.json, null, 2));
  // The gate wrote the ticket, and the tracker write is committed before the next merge.
  blocked(call(repo, "schedule-merge-begin", "03-three"), "dirty-tree");
  commitTicket(repo, "01-one");
  assert.equal(status(repo).lane, null);
  callOk(repo, "schedule-merge-begin", "03-three");
  assert.equal(three.branch, "enhanced/greeting/03-three");
});

test("two merges begun at once never both take the lane", async () => {
  const repo = planned();
  implement(repo, "01-one");
  implement(repo, "03-three");
  const results = await Promise.all([
    cliAsync(repo, "schedule-merge-begin", ...spec, "--ticket", "01-one"),
    cliAsync(repo, "schedule-merge-begin", ...spec, "--ticket", "03-three"),
  ]);
  assert.deepEqual(results.map(({ status: code }) => code).sort(), [0, 3]);
  const refused = results.find(({ status: code }) => code === 3).json;
  assert.ok(["lane-busy", "schedule-locked"].includes(refused.reason), refused.reason);
});

test("a ticket enters the frontier only after the gate resolved what it waits for", () => {
  const repo = planned();
  const one = implement(repo, "01-one");
  const { ended } = merge(repo, "01-one", one.branch);
  // Merged, not gated: 02 still waits.
  assert.equal(states(repo)["01-one"], "gating");
  assert.equal(states(repo)["02-two"], "pending");
  blocked(call(repo, "schedule-start", "02-two", "--worktree", newWorktree()), "not-on-frontier");

  assert.equal(gate(repo, "01-one", ended.before).status, 0);
  commitTicket(repo, "01-one");
  assert.equal(states(repo)["01-one"], "passed");
  assert.deepEqual(status(repo).frontier, ["02-two", "03-three"]);
});

test("a gate that ends BLOCKED pauses its transitive dependants only, and unrelated tickets continue", () => {
  const repo = planned();
  const one = implement(repo, "01-one");
  const { ended } = merge(repo, "01-one", one.branch);
  const closed = gate(repo, "01-one", ended.before, "FAIL");
  assert.equal(closed.status, 3, JSON.stringify(closed.json, null, 2));
  assert.equal(closed.json.outcome, "BLOCKED");

  const now = status(repo);
  assert.deepEqual(now.blocked.map(({ ticket: id }) => id), ["01-one"]);
  assert.match(now.blocked[0].why, /its gate ended BLOCKED/);
  assert.deepEqual(now.paused, [
    { ticket: "02-two", pausedBy: ["01-one"] },
    { ticket: "04-four", pausedBy: ["01-one"] },
  ]);
  assert.deepEqual(now.frontier, ["03-three"]);
  assert.equal(now.lane, null, "a closed gate releases the lane even when it blocked");

  // The unrelated ticket goes through the lane and its own gate.
  deliver(repo, "03-three");
  assert.equal(states(repo)["03-three"], "passed");
  assert.equal(states(repo)["04-four"], "paused");
  blocked(call(repo, "schedule-start", "02-two", "--worktree", newWorktree()), "not-on-frontier");
});

test("a ticket resolved by anything but its gate has not passed, so nothing is built on it", () => {
  const repo = planned();
  write(repo, path("01-one"), ticket("01", { status: "resolved", box: "x" }));
  const now = status(repo);
  assert.equal(states(repo)["01-one"], "unverified");
  assert.match(now.blocked[0].why, /not by a gate this run took/);
  assert.deepEqual(now.frontier, ["03-three"]);
  assert.equal(states(repo)["02-two"], "paused");
});

test("a decision that surfaces mid-run blocks its ticket and its dependants, and is never guessed", () => {
  const repo = planned();
  implement(repo, "01-one");
  const result = callOk(repo, "schedule-block", "01-one", "--question", "Should a greeting end with a full stop?");
  assert.equal(result.blocked, "Should a greeting end with a full stop?");
  const now = status(repo);
  assert.equal(states(repo)["01-one"], "blocked");
  assert.match(now.blocked[0].why, /full stop/);
  assert.deepEqual(now.paused.map(({ ticket: id }) => id), ["02-two", "04-four"]);
  assert.deepEqual(now.frontier, ["03-three"]);
  blocked(call(repo, "schedule-block", "01-one", "--question", "again"), "already-blocked");
  blocked(call(repo, "schedule-merge-begin", "01-one"), "not-implementing");

  // The developer's answer is a new pre-flight, which clears a block recorded before it.
  preflight(repo);
  assert.equal(states(repo)["01-one"], "implementing");
});

test("a merge that is abandoned gives the lane up", () => {
  const repo = planned();
  implement(repo, "01-one");
  implement(repo, "03-three");
  callOk(repo, "schedule-merge-begin", "01-one");
  const head = git(repo, "rev-parse", "HEAD");
  // A merge left in the tree is not an abort.
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "stray");
  blocked(call(repo, "schedule-merge-end", "01-one", "--abort"), "merge-in-tree");
  git(repo, "reset", "--quiet", "--hard", head);
  callOk(repo, "schedule-merge-end", "01-one", "--abort");
  assert.equal(status(repo).lane, null);
  assert.equal(states(repo)["01-one"], "implementing");
  callOk(repo, "schedule-merge-begin", "03-three");
});

test("a merge cannot be closed before the ticket's work is in HEAD", () => {
  const repo = planned();
  implement(repo, "01-one");
  callOk(repo, "schedule-merge-begin", "01-one");
  blocked(call(repo, "schedule-merge-end", "01-one"), "not-merged");
  assert.equal(status(repo).lane.phase, "merge");
});

test("an implementer's uncommitted work, or a wrong branch, stops its merge", () => {
  const repo = planned();
  const one = implement(repo, "01-one");
  write(one.worktree, "src/loose.mjs", "export {};\n");
  blocked(call(repo, "schedule-merge-begin", "01-one"), "worktree-dirty");
  git(one.worktree, "add", "--", "src/loose.mjs");
  git(one.worktree, "checkout", "--quiet", "-b", "elsewhere");
  blocked(call(repo, "schedule-merge-begin", "01-one"), "worktree-branch");
  assert.equal(status(repo).lane, null, "a refused merge takes no lane");
});

test("a ticket that was never started has no merge", () => {
  const repo = planned();
  blocked(call(repo, "schedule-merge-begin", "01-one"), "not-implementing");
  blocked(call(repo, "schedule-start", "09-nine", "--worktree", newWorktree()), "unknown-ticket");
});

test("a finished spec reports done, and its tickets are resolved by their gates", () => {
  const repo = planned();
  for (const id of ["01-one", "02-two", "03-three", "04-four"]) {
    assert.deepEqual(status(repo).frontier.includes(id), true, `${id} should be on the frontier in turn`);
    deliver(repo, id);
  }
  const now = status(repo);
  assert.equal(now.done, true);
  assert.deepEqual(now.passed, IDS);
  for (const id of IDS) assert.match(read(repo, path(id)), /\*\*Status:\*\* resolved/);
});

test("a schedule that is not one this CLI wrote is refused", () => {
  const repo = planned();
  write(repo, SCHEDULE, '{"schemaVersion": 1}');
  blocked(cli(repo, "schedule-status", ...spec), "schedule-invalid");
});

test("a gate that resolved a ticket without reviewing its merged diff does not unblock its dependants", () => {
  for (const [name, options] of [
    ["audit alone", () => ({ skipChange: true })],
    ["a base before the merge", (repo, ended) => ({ base: git(repo, "rev-parse", `${ended.before}~1`) })],
  ]) {
    const repo = planned();
    const one = implement(repo, "01-one");
    const { ended } = merge(repo, "01-one", one.branch);
    const closed = misreviewedGate(repo, "01-one", options(repo, ended));
    assert.equal(closed.status, 0, `${name}: ${JSON.stringify(closed.json, null, 2)}`);
    commitTicket(repo, "01-one");
    assert.equal(states(repo)["01-one"], "unverified", name);
    assert.match(status(repo).blocked[0].why, /the gate resolved it, but its (first round|round 1)/, name);
    assert.deepEqual(status(repo).frontier, ["03-three"], `${name}: 02 must keep waiting`);
  }
});
