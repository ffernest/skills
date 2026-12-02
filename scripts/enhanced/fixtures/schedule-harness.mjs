// Fixtures shared by the schedule and checkpoint CLI tests: a four-ticket spec
// with a valid run plan, and drivers that play the orchestrator (start, merge,
// gate and commit a ticket) through the helper CLI. Real gates run through the
// CLI too, with internal reviewers played by writing the reports a subagent would.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  changeReport,
  cli,
  fixtureRepo,
  git,
  internal,
  ok,
  replyFor,
  report,
  tempDir,
  write,
} from "./review-harness.mjs";
import { FAIL, PASS, SPEC_TEXT, specReport, ticketReport } from "./spec-harness.mjs";

export const SPEC = ".scratch/greeting/spec.md";
export const SCHEDULE = ".scratch/greeting/reviews/spec/schedule.json";
export const ANSWERS = "answers.json";

export const ticket = (number, { blockedBy = "None", status = "ready-for-agent", box = " " } = {}) =>
  `# ${number}: Ticket ${number}

**What to build:** Something.

**Blocked by:** ${blockedBy}

**Status:** ${status}

- [${box}] Criterion of ${number}
`;

export const path = (name) => `.scratch/greeting/issues/${name}.md`;

/** 01 -> 02 -> 04, and 03 on its own. */
export const feature = (overrides = {}) => ({
  [path("01-one")]: ticket("01"),
  [path("02-two")]: ticket("02", { blockedBy: "01" }),
  [path("03-three")]: ticket("03"),
  [path("04-four")]: ticket("04", { blockedBy: "02" }),
  ...overrides,
});

export const answers = (ids, checkpoints = { kind: "end" }) => ({
  schemaVersion: 1,
  tickets: ids.map((id) => ({ ticket: id, seams: `Seams of ${id}.` })),
  reviewers: ["internal"],
  reviewerBudget: 30,
  checkpoints,
  checks: [],
  decisions: [],
});

export const IDS = ["01-one", "02-two", "03-three", "04-four"];

export const preflight = (repo, ids = IDS, checkpoints) => {
  write(repo, ANSWERS, JSON.stringify(answers(ids, checkpoints)));
  ok(repo, "plan-write", "--spec", SPEC, "--answers", ANSWERS);
};

/** A repository with a valid run plan. Pre-flight leaves the plan and the answers uncommitted, so they are committed. */
export function planned(files = feature(), ids = IDS, { checkpoints } = {}) {
  const repo = fixtureRepo({ config: { ...internal(), qualityGates: ["true"] }, files: { [path("01-greet")]: null, ...files } });
  preflight(repo, ids, checkpoints);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "pre-flight");
  return repo;
}

export const spec = ["--spec", SPEC];
export const status = (repo) => ok(repo, "schedule-status", ...spec);
export const states = (repo) => Object.fromEntries(status(repo).tickets.map(({ ticket: id, state }) => [id, state]));
export const call = (repo, command, id, ...extra) => cli(repo, command, ...spec, "--ticket", id, ...extra);
export const callOk = (repo, command, id, ...extra) => ok(repo, command, ...spec, "--ticket", id, ...extra);

/** A fresh worktree directory outside the repository, which does not exist yet. */
export const newWorktree = () => join(tempDir(), "worktree");

/** Starts a ticket and does the work the implementer would, committed in its own worktree. */
export function implement(repo, id, file = `src/${id}.mjs`) {
  const started = callOk(repo, "schedule-start", id, "--worktree", newWorktree());
  git(repo, ...started.create.split(" ").slice(1));
  write(started.worktree, file, `export const ${id.replace(/\W/g, "_")} = 1;\n`);
  git(started.worktree, "add", "--", file);
  git(started.worktree, "commit", "--quiet", "-m", `implement ${id}`);
  return started;
}

/** Opens the lane, merges the branch, and closes the merge: what the orchestrator does. */
export function merge(repo, id, branch) {
  const begun = callOk(repo, "schedule-merge-begin", id);
  git(repo, "merge", "--no-ff", "--quiet", "-m", `merge ${id}`, branch);
  return { begun, ended: callOk(repo, "schedule-merge-end", id) };
}

export const ticketPath = (id) => path(id);

/** One recorded audit of the checked-out HEAD for the ticket, where its one criterion gets `result`. */
export function auditOf(repo, id, result = "PASS") {
  const run = ok(repo, "prepare", "--ticket", ticketPath(id), "--isolate");
  const base = report().criteria[0];
  const body = report({ criteria: [{ ...base, result, tests: [{ command: "node --test", outcome: result === "PASS" ? "passed" : "failed", detail: "asserts it" }] }], findings: result === "PASS" ? [] : [{ id: "AUD-001", criterionId: "AC1", severity: "major", blocking: true, location: "src/greet.mjs:1", citation: "AC1", evidence: "it fails", remedy: "fix it", disposition: "OPEN" }] });
  writeFileSync(run.reportPath, replyFor(run, body));
  ok(repo, "record", "--run-dir", run.runDir);
  return run;
}

/** The two-axis change review of everything since `base`, clean, recorded. */
export function changeOf(repo, id, base) {
  const run = ok(repo, "prepare-change", "--ticket", ticketPath(id), "--base", base, "--cumulative", "--isolate");
  if (run.changeReview === false) return null;
  for (const review of run.reviews) {
    writeFileSync(review.reportPath, replyFor({ ...run, ...review }, changeReport(review.axis)));
    ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
  }
  return run;
}

/** Takes in one round at the current HEAD and closes the ticket's gate, as `review-and-resolve` does. */
export function gate(repo, id, base, result = "PASS") {
  const audit = auditOf(repo, id, result);
  const change = changeOf(repo, id, base);
  ok(repo, "gate-round", "--ticket", ticketPath(id), "--audit", audit.runDir, ...(change ? ["--change", change.runDir] : []));
  return cli(repo, "gate-close", "--ticket", ticketPath(id));
}

/** A gate that skips the change review, or reviews from the wrong base, and still resolves the ticket. */
export function misreviewedGate(repo, id, { skipChange = false, base }) {
  const audit = auditOf(repo, id);
  const change = skipChange ? null : changeOf(repo, id, base);
  ok(repo, "gate-round", "--ticket", ticketPath(id), "--audit", audit.runDir, ...(change ? ["--change", change.runDir] : []));
  return cli(repo, "gate-close", "--ticket", ticketPath(id));
}

/** The tracker write a resolving gate leaves: the ticket file, committed by name. */
export function commitTicket(repo, id) {
  git(repo, "add", "--", ticketPath(id));
  git(repo, "commit", "--quiet", "-m", `resolve ${id}`);
}

/** Runs a ticket from start to a resolving gate, with its tracker write committed. */
export function deliver(repo, id) {
  const started = implement(repo, id);
  const { ended } = merge(repo, id, started.branch);
  const closed = gate(repo, id, ended.before);
  assert.equal(closed.status, 0, JSON.stringify(closed.json, null, 2));
  commitTicket(repo, id);
  return { started, ended };
}


/** The feature's files with a spec that has requirements to cover. */
export const withSpec = (files = feature()) => ({ [SPEC]: SPEC_TEXT, ...files });

const COVERED = "Greeting people by name is the heart of the product.";

/**
 * A recorded spec audit of the checked-out HEAD. `results` maps a ticket to
 * "FAIL" (its one criterion fails) and every other audited ticket passes.
 */
export function specAuditOf(repo, results = {}, { gaps = [], args = [], covers = "01-one" } = {}) {
  const run = ok(repo, "prepare-spec", "--spec", SPEC, ...args);
  for (const review of run.reviews) {
    const ids = { runId: run.runId, reviewId: review.reviewId, targetSha: run.targetSha };
    const body =
      review.reviewId === "SPEC-AUDIT"
        ? { ...specReport(gaps), coverage: [{ requirement: COVERED, tickets: [covers], status: "COVERED" }] }
        : ticketReport(run, review, [results[review.ticket] === "FAIL" ? FAIL : PASS]);
    writeFileSync(review.reportPath, replyFor(ids, body));
    ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
  }
  return run;
}
