// Seam: the helper CLI, run as a process, for the run state that lets
// `implement-reviewed` resume after an interruption without redoing work
// (design scenario T19). Tests assert only on exit codes, JSON output and
// files. Reviewers are internal, so each test plays the reviewer by writing the
// report a subagent would.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  TICKET,
  audit,
  blocked,
  changeReview,
  cli,
  commit,
  fixtureRepo,
  git,
  internal,
  ok,
  read,
  readJson,
  report,
  write,
} from "./fixtures/review-harness.mjs";

const OPEN_TICKET = `# 01: Greet by name

**Status:** ready-for-agent

- [ ] greet("Ada") returns "Hello, Ada"
`;

const STATE_FILE = ".scratch/greeting/reviews/01-greet/implement.json";
const SEAMS = "Test greet through its exported function only.";

const repoWith = (ticket = OPEN_TICKET) =>
  fixtureRepo({ config: internal(), files: { [TICKET]: ticket } });

const begin = (repo, ...extra) =>
  cli(repo, "implement-begin", "--ticket", TICKET, "--seams", SEAMS, ...extra);
const beginOk = (repo, ...extra) => {
  const result = begin(repo, ...extra);
  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
  return result.json;
};
const status = (repo) => ok(repo, "implement-status", "--ticket", TICKET);

const FINDING = {
  id: "AUD-001",
  criterionId: "AC1",
  severity: "major",
  blocking: true,
  location: "src/greet.mjs:1",
  citation: "AC1",
  evidence: "greet ignores a missing name.",
  remedy: "Default the name.",
  disposition: "OPEN",
};

const failing = () =>
  report({
    criteria: [{ ...report().criteria[0], result: "FAIL" }],
    findings: [FINDING],
  });

const round = (repo, build, base) => {
  const auditRun = audit(repo, build);
  const change = commitsSince(repo, base) ? changeReview(repo, base) : null;
  return ok(
    repo,
    "gate-round",
    "--ticket",
    TICKET,
    "--audit",
    auditRun.runDir,
    ...(change ? ["--change", change.runDir] : []),
  );
};

const commitsSince = (repo, base) => git(repo, "rev-list", `${base}..HEAD`) !== "";

test("a fresh start records the branch, the base HEAD, the seams and the checks", () => {
  const repo = repoWith();
  const head = git(repo, "rev-parse", "HEAD");

  const json = beginOk(repo, "--check", "npm test", "--check", "npm run typecheck");

  assert.equal(json.resumed, false);
  assert.equal(json.branch, "main");
  assert.equal(json.baseSha, head);
  assert.equal(json.seams, SEAMS);
  assert.deepEqual(json.checks, ["npm test", "npm run typecheck"]);
  assert.deepEqual(readJson(join(repo, STATE_FILE)), {
    schemaVersion: 1,
    ticket: TICKET,
    branch: "main",
    baseSha: head,
    roundsBefore: 0,
    seams: SEAMS,
    checks: ["npm test", "npm run typecheck"],
    startedAt: readJson(join(repo, STATE_FILE)).startedAt,
    previousRuns: [],
  });
});

test("a start needs the seams the user agreed", () => {
  const repo = repoWith();
  const { status: code, json } = cli(repo, "implement-begin", "--ticket", TICKET);
  assert.equal(code, 2);
  assert.equal(json.reason, "usage");
  assert.equal(existsSync(join(repo, STATE_FILE)), false);
});

test("seams that hold a credential are refused and nothing is written", () => {
  const repo = repoWith();
  const key = ["sk", "ant", "api03", "A".repeat(40)].join("-");
  const result = cli(repo, "implement-begin", "--ticket", TICKET, "--seams", `use ${key}`);
  assert.equal(result.status, 3, JSON.stringify(result.json));
  assert.equal(existsSync(join(repo, STATE_FILE)), false);
});

test("a ticket that is not ready for an agent is refused, resolved or not", () => {
  for (const [value, reason] of [
    ["resolved", "ticket-resolved"],
    ["needs-info", "ticket-not-ready"],
    ["needs-triage", "ticket-not-ready"],
    ["ready-for-human", "ticket-not-ready"],
    ["wontfix", "ticket-not-ready"],
  ]) {
    const repo = repoWith(OPEN_TICKET.replace("ready-for-agent", value));
    blocked(begin(repo), reason);
    assert.equal(existsSync(join(repo, STATE_FILE)), false, value);
  }
});

test("a start on a tree with uncommitted work is refused, so the base holds none of it", () => {
  const repo = repoWith();
  write(repo, "src/greet.mjs", "export const greet = () => 'half done';\n");
  const result = begin(repo);
  blocked(result, "dirty-tree");
  assert.deepEqual(result.json.details, ["src/greet.mjs"]);
  assert.equal(existsSync(join(repo, STATE_FILE)), false);
});

test("a reopened ticket, left uncommitted by the reopen, does not make the tree dirty", () => {
  const repo = repoWith();
  write(repo, TICKET, OPEN_TICKET.replace("greet(", "greet( "));
  beginOk(repo);
});

test("a detached HEAD is refused", () => {
  const repo = repoWith();
  git(repo, "checkout", "--quiet", "--detach");
  blocked(begin(repo), "detached-head");
});

test("a second start resumes: the base, seams and checks stay, and the commits show", () => {
  const repo = repoWith();
  const first = beginOk(repo, "--check", "npm test");
  const sha = commit(repo, "greet by name");
  const before = read(repo, STATE_FILE);

  const again = cli(repo, "implement-begin", "--ticket", TICKET, "--seams", "other seams", "--check", "other");
  assert.equal(again.status, 0, JSON.stringify(again.json));
  assert.equal(again.json.resumed, true);
  assert.equal(again.json.baseSha, first.baseSha);
  assert.equal(again.json.seams, SEAMS);
  assert.deepEqual(again.json.checks, ["npm test"]);
  assert.deepEqual(again.json.commits, [{ sha, subject: "greet by name" }]);
  assert.equal(read(repo, STATE_FILE), before);
});

test("a resume refuses another branch, and a base the branch no longer holds", () => {
  const repo = repoWith();
  beginOk(repo);
  git(repo, "checkout", "--quiet", "-b", "elsewhere");
  blocked(begin(repo), "branch-changed");

  git(repo, "checkout", "--quiet", "main");
  commit(repo, "one");
  git(repo, "checkout", "--quiet", "--orphan", "rewritten");
  git(repo, "commit", "--quiet", "--allow-empty", "-m", "history rewritten");
  git(repo, "branch", "-M", "rewritten", "main");
  blocked(begin(repo), "base-not-ancestor");
});

test("before any start, the status says so and changes nothing", () => {
  const repo = repoWith();
  const json = status(repo);
  assert.equal(json.phase, "not-begun");
  assert.equal(json.begun, false);
  assert.equal(json.ticketStatus, "ready-for-agent");
  assert.equal(existsSync(join(repo, STATE_FILE)), false);
});

test("a started run with no work yet is at the implement phase", () => {
  const repo = repoWith();
  beginOk(repo);
  const json = status(repo);
  assert.equal(json.phase, "implement");
  assert.deepEqual(json.commits, []);
  assert.deepEqual(json.uncommitted, []);
});

test("work left uncommitted by an interruption is reported, not redone (T19)", () => {
  const repo = repoWith();
  beginOk(repo);
  write(repo, "src/greet.mjs", "export const greet = () => 'half done';\n");
  const json = status(repo);
  assert.equal(json.phase, "uncommitted");
  assert.deepEqual(json.uncommitted, ["src/greet.mjs"]);
});

test("commits made since the base, and not reviewed yet, send the run to review (T19)", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  const sha = commit(repo, "greet by name");
  const json = status(repo);
  assert.equal(json.phase, "review");
  assert.deepEqual(json.commits, [{ sha, subject: "greet by name" }]);
  assert.equal(json.baseSha, baseSha);
  assert.equal(json.rounds, 0);
});

test("a commit that holds only review reports is not implementation", () => {
  const repo = repoWith();
  beginOk(repo);
  write(repo, ".scratch/greeting/reviews/01-greet/note.md", "a report\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "docs: record reports");
  const json = status(repo);
  assert.equal(json.phase, "implement");
  assert.deepEqual(json.commits, []);
});

test("a round whose finding awaits an answer sends the run to remediation", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, failing, baseSha);

  const json = status(repo);
  assert.equal(json.phase, "remediate");
  assert.equal(json.rounds, 1);
  assert.equal(json.roundsLeft, 2);
  assert.deepEqual(json.awaiting, [{ key: "1.AUD-001", awaiting: "disposition" }]);
});

test("a fix committed after the last review sends the run back to review", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, failing, baseSha);
  ok(repo, "gate-disposition", "--ticket", TICKET, "--finding", "1.AUD-001", "--as", "accepted");
  const fix = commit(repo, "fix 1.AUD-001", { "src/greet.mjs": "export const greet = (n = 'you') => n;\n" });
  ok(repo, "gate-disposition", "--ticket", TICKET, "--finding", "1.AUD-001", "--as", "fixed", "--commit", fix);

  const json = status(repo);
  assert.equal(json.phase, "review");
  assert.deepEqual(json.awaiting, []);
  assert.deepEqual(json.commits.map((c) => c.subject), ["greet by name", "fix 1.AUD-001"]);
});

test("a reviewed HEAD with nothing owed is ready for the gate to close", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, () => report(), baseSha);

  const json = status(repo);
  assert.equal(json.phase, "close");
  assert.equal(json.closed, null);
});

test("a ticket the gate resolved is done, and a repeat run changes nothing (T19)", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, () => report(), baseSha);
  assert.equal(cli(repo, "gate-close", "--ticket", TICKET, "--check", "true").status, 0);
  const ledger = read(repo, ".scratch/greeting/reviews/01-greet/gate.json");

  const json = status(repo);
  assert.equal(json.phase, "done");
  assert.equal(json.ticketStatus, "resolved");
  assert.equal(json.closed.outcome, "COMPLETE");
  assert.equal(read(repo, ".scratch/greeting/reviews/01-greet/gate.json"), ledger);
});

test("a gate that ended BLOCKED leaves the run at close, with the work in place", () => {
  const repo = repoWith();
  const { baseSha } = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, failing, baseSha);
  ok(repo, "gate-disposition", "--ticket", TICKET, "--finding", "1.AUD-001", "--as", "escalated", "--question", "Which?");
  assert.equal(cli(repo, "gate-close", "--ticket", TICKET).status, 3);

  const json = status(repo);
  assert.equal(json.phase, "close");
  assert.equal(json.closed.outcome, "BLOCKED");
  assert.equal(json.ticketStatus, "ready-for-agent");
  assert.equal(json.commits.length, 1);
});

test("a ticket reopened after a finished run starts a new run from the current HEAD", () => {
  const repo = repoWith();
  const first = beginOk(repo);
  commit(repo, "greet by name");
  round(repo, () => report(), first.baseSha);
  assert.equal(cli(repo, "gate-close", "--ticket", TICKET, "--check", "true").status, 0);

  // The user (or review-resolve) reopens it and commits that.
  write(repo, TICKET, read(repo, TICKET).replace("resolved", "ready-for-agent").replace("[x]", "[ ]"));
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "reopen");
  const head = git(repo, "rev-parse", "HEAD");

  const json = beginOk(repo);
  assert.equal(json.resumed, false);
  assert.equal(json.baseSha, head);
  assert.deepEqual(json.commits, []);
  assert.deepEqual(readJson(join(repo, STATE_FILE)).previousRuns, [
    { baseSha: first.baseSha, endedBy: "COMPLETE" },
  ]);

  // The old run's round and outcome are not this run's: the code is inspected first.
  assert.equal(json.phase, "implement");
  assert.equal(json.rounds, 0);
  assert.equal(json.closed, null);
  assert.equal(status(repo).phase, "implement");

  // Once this run has commits, its first round is owed, whatever the old ledger says.
  commit(repo, "repair greet", { "src/greet.mjs": "export const greet = (n) => `Hello, ${n}`;\n" });
  assert.equal(status(repo).phase, "review");
});

test("a state file that breaks its schema is refused", () => {
  const repo = repoWith();
  beginOk(repo);
  write(repo, STATE_FILE, `${JSON.stringify({ schemaVersion: 1, ticket: TICKET })}\n`);
  blocked(cli(repo, "implement-status", "--ticket", TICKET), "implement-state-invalid");
  rmSync(join(repo, STATE_FILE));
  assert.equal(status(repo).phase, "not-begun");
});

test("the CLI never writes outside the reviews area or touches the ticket", () => {
  const repo = repoWith();
  const before = git(repo, "status", "--porcelain");
  beginOk(repo);
  assert.equal(readFileSync(join(repo, TICKET), "utf8"), OPEN_TICKET);
  const after = git(repo, "status", "--porcelain", "--untracked-files=all");
  assert.equal(before, "");
  assert.equal(after, "?? .scratch/greeting/reviews/01-greet/implement.json");
});
