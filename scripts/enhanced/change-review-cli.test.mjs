// Seam: the helper CLI, run as a process, for a change review: the two-axis
// review (Standards and Spec) of the diff between a pinned base and HEAD. Tests
// assert only on exit codes, JSON output and files.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  MOCK,
  TICKET,
  blocked,
  changeReport,
  cli,
  fixtureRepo,
  git,
  internal,
  ok,
  readJson,
  recorded,
  replyFor,
  tempDir,
  write,
} from "./fixtures/review-harness.mjs";

const REPAIRED = "export const greet = (name = 'stranger') => `Hello, ${name}`;\n";

/** A repository with a base commit, then a repair commit that fixes greet. */
function repairedRepo({ config } = {}) {
  const repo = fixtureRepo({ config });
  const base = git(repo, "rev-parse", "HEAD");
  write(repo, "src/greet.mjs", REPAIRED);
  write(repo, "src/greet.test.mjs", "// asserts the stranger greeting\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "fix: greet strangers");
  return { repo, base, head: git(repo, "rev-parse", "HEAD") };
}

const prepareChange = (repo, base, ...extra) =>
  cli(repo, "prepare-change", "--ticket", TICKET, "--base", base, ...extra);

function prepared(repo, base, ...extra) {
  const { status, json } = prepareChange(repo, base, ...extra);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.changeReview, true, JSON.stringify(json, null, 2));
  return json;
}

const review = (run, axis) => run.reviews.find((r) => r.axis === axis);

/** An adapters directory whose `mock` adapter replies with `reply`. */
function mockAdapters(reply) {
  const dir = tempDir();
  write(dir, "canned.json", typeof reply === "string" ? reply : JSON.stringify(reply));
  write(
    dir,
    "mock.json",
    JSON.stringify({ argv: [process.execPath, MOCK, "{request}", join(dir, "canned.json")] }),
  );
  return dir;
}

const finding = (id, kind, overrides = {}) => ({
  id,
  kind,
  severity: "major",
  blocking: true,
  location: { path: "src/greet.mjs", line: 1 },
  citation: "CLAUDE.md: no default parameters",
  evidence: "greet defaults its parameter.",
  remedy: "Handle the missing name in the body.",
  disposition: "OPEN",
  ...overrides,
});

function runReview(repo, run, axis, reply) {
  const { reviewId } = review(run, axis);
  return cli(
    repo,
    "run",
    "--run-dir",
    run.runDir,
    "--review",
    reviewId,
    "--adapters-dir",
    mockAdapters(reply),
  );
}

/** A change review of `axis`, in a run of its own, since a refused report spends the review's attempts. */
function runFresh(repo, base, axis, reply) {
  return runReview(repo, prepared(repo, base), axis, reply);
}

test("prepare-change pins the base, its merge-base and HEAD, with one review per axis", () => {
  const { repo, base, head } = repairedRepo();
  const run = prepared(repo, base);

  assert.equal(run.baseSha, base);
  assert.equal(run.mergeBase, base);
  assert.equal(run.targetSha, head);
  assert.equal(run.branch, "main");
  assert.deepEqual(
    run.reviews.map(({ axis, reviewId }) => [axis, reviewId]),
    [
      ["standards", "CHANGE-STD"],
      ["spec", "CHANGE-SPEC"],
    ],
  );
  assert.deepEqual(run.changedFiles, [
    { status: "M", path: "src/greet.mjs" },
    { status: "A", path: "src/greet.test.mjs" },
  ]);

  for (const { axis, requestPath, snapshotPath } of run.reviews) {
    const request = readJson(requestPath);
    assert.equal(request.operation, "change-review");
    assert.equal(request.axis, axis);
    assert.equal(request.baseSha, base);
    assert.equal(request.mergeBase, base);
    assert.equal(request.targetSha, head);
    assert.deepEqual(request.changedFiles, run.changedFiles);
    assert.equal(request.ticket.path, TICKET);
    assert.equal(git(snapshotPath, "rev-parse", "HEAD"), head);
    // The reviewer can diff in its own copy.
    assert.match(git(snapshotPath, "diff", "--name-only", `${base}...HEAD`), /greet\.mjs/);
  }
  // Each axis has its own snapshot and report file.
  const [standards, spec] = run.reviews;
  assert.notEqual(standards.snapshotPath, spec.snapshotPath);
  assert.notEqual(standards.reportPath, spec.reportPath);
});

test("the diff is three-dot: a base that moved on does not count against the change", () => {
  const repo = fixtureRepo();
  git(repo, "switch", "--quiet", "-c", "repair");
  write(repo, "src/greet.mjs", REPAIRED);
  git(repo, "commit", "--quiet", "-am", "fix");
  git(repo, "switch", "--quiet", "main");
  write(repo, "docs/other.md", "other work\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "unrelated work on main");
  git(repo, "switch", "--quiet", "repair");

  const run = prepared(repo, "main");
  assert.equal(run.mergeBase, git(repo, "rev-parse", "main~1"));
  assert.notEqual(run.baseSha, run.mergeBase);
  assert.deepEqual(run.changedFiles, [{ status: "M", path: "src/greet.mjs" }]);
});

test("an empty repair diff is reported as no change review, and creates no run", () => {
  const repo = fixtureRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const { status, json } = prepareChange(repo, head);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.ok, true);
  assert.equal(json.changeReview, false);
  assert.equal(json.reason, "empty-diff");
  assert.equal(json.targetSha, head);
  assert.equal(json.reviews, undefined);
  assert.equal(json.runDir, undefined);
});

test("a diff of review reports alone is empty, since reports are not implementation", () => {
  const { repo, head } = repairedRepo();
  write(repo, ".scratch/greeting/reviews/01-greet/earlier/AUDIT-001.json", "{}\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "docs: record the audit");
  const { json } = prepareChange(repo, head);
  assert.equal(json.changeReview, false);
  assert.equal(json.reason, "empty-diff");
});

test("--cumulative refuses a base that is not an ancestor of HEAD", () => {
  const repo = fixtureRepo();
  git(repo, "switch", "--quiet", "-c", "side");
  write(repo, "side.txt", "side\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "side");
  const side = git(repo, "rev-parse", "HEAD");
  git(repo, "switch", "--quiet", "main");
  write(repo, "main.txt", "main\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "main");

  blocked(prepareChange(repo, side, "--cumulative"), "base-not-ancestor");
  // Without it, the three-dot diff from the merge-base is what a branch review wants.
  assert.equal(prepared(repo, side).changeReview, true);
});

test("an unknown base is refused", () => {
  const { repo } = repairedRepo();
  blocked(prepareChange(repo, "no-such-ref"), "base-unresolved");
  const option = cli(repo, "prepare-change", "--ticket", TICKET, "--base=--upload-pack=x");
  blocked(option, "base-unresolved");
});

test("uncommitted work blocks a change review unless --isolate asks for HEAD alone", () => {
  const { repo, base } = repairedRepo();
  write(repo, "src/greet.mjs", `${REPAIRED}// uncommitted\n`);
  const refusal = prepareChange(repo, base);
  blocked(refusal, "dirty-tree");
  assert.deepEqual(refusal.json.details, ["src/greet.mjs"]);
  const run = prepared(repo, base, "--isolate");
  assert.deepEqual(run.excludedChanges, ["src/greet.mjs"]);
});

test("each axis's report is recorded apart, with its own findings and IDs", () => {
  const { repo, base, head } = repairedRepo();
  const run = prepared(repo, base);

  const standards = runReview(
    repo,
    run,
    "standards",
    changeReport("standards", {
      consulted: ["README.md"],
      findings: [finding("STD-001", "standard-violation")],
    }),
  );
  assert.equal(standards.status, 0, JSON.stringify(standards.json, null, 2));
  const spec = runReview(
    repo,
    run,
    "spec",
    changeReport("spec", { findings: [finding("SPEC-001", "missing", { blocking: false })] }),
  );
  assert.equal(spec.status, 0, JSON.stringify(spec.json, null, 2));

  const dir = join(repo, ".scratch/greeting/reviews/01-greet", run.runId);
  assert.equal(standards.json.reportJson, join(dir, "CHANGE-STD.json"));
  assert.equal(spec.json.reportJson, join(dir, "CHANGE-SPEC.json"));
  assert.deepEqual(standards.json.counts, { findings: 1, blocking: 1 });
  assert.deepEqual(spec.json.counts, { findings: 1, blocking: 0 });

  const record = readJson(standards.json.reportJson);
  assert.equal(record.operation, "change-review");
  assert.equal(record.axis, "standards");
  assert.equal(record.baseSha, base);
  assert.equal(record.mergeBase, base);
  assert.equal(record.targetSha, head);
  assert.deepEqual(
    record.changedFiles.map(({ path }) => path),
    ["src/greet.mjs", "src/greet.test.mjs"],
  );
  assert.deepEqual(
    record.report.findings.map(({ id }) => id),
    ["STD-001"],
  );
  assert.equal(readJson(spec.json.reportJson).report.findings[0].id, "SPEC-001");

  const markdown = readFileSync(standards.json.reportMarkdown, "utf8");
  for (const expected of [base, head, "standards", "STD-001", "src/greet.mjs:1", "CLAUDE.md"]) {
    assert.ok(markdown.includes(expected), `markdown lacks ${expected}`);
  }
  assert.ok(!markdown.includes("SPEC-001"), "the standards record carries no Spec finding");
  assert.equal(recorded(repo).length, 4);
});

test("a finding keeps the ID prefix of its own axis", () => {
  const { repo, base } = repairedRepo();
  const run = prepared(repo, base);
  const wrong = runReview(
    repo,
    run,
    "standards",
    changeReport("standards", { findings: [finding("SPEC-001", "standard-violation")] }),
  );
  blocked(wrong, "report-rules");
  assert.match(wrong.json.details.join("\n"), /SPEC-001/);
  assert.equal(recorded(repo).length, 0);
});

test("a finding's kind belongs to its axis, and a smell never blocks", () => {
  const { repo, base } = repairedRepo();
  const crossed = runFresh(
    repo,
    base,
    "standards",
    changeReport("standards", { findings: [finding("STD-001", "missing")] }),
  );
  blocked(crossed, "report-rules");

  const smell = runFresh(
    repo,
    base,
    "standards",
    changeReport("standards", { findings: [finding("STD-001", "smell", { blocking: true })] }),
  );
  blocked(smell, "report-rules");
  assert.match(smell.json.details.join("\n"), /smell/);
});

test("a finding must cite a file that exists at the reviewed commit, on a line it has", () => {
  const { repo, base } = repairedRepo();
  const missing = runFresh(
    repo,
    base,
    "spec",
    changeReport("spec", {
      findings: [finding("SPEC-001", "wrong", { location: { path: "src/ghost.mjs", line: 1 } })],
    }),
  );
  blocked(missing, "report-rules");
  assert.match(missing.json.details.join("\n"), /src\/ghost\.mjs/);
  const pastEnd = runFresh(
    repo,
    base,
    "spec",
    changeReport("spec", {
      findings: [finding("SPEC-001", "wrong", { location: { path: "src/greet.mjs", line: 99 } })],
    }),
  );
  blocked(pastEnd, "report-rules");
});

test("finding IDs are unique within a report", () => {
  const { repo, base } = repairedRepo();
  const run = prepared(repo, base);
  const twice = runReview(
    repo,
    run,
    "spec",
    changeReport("spec", {
      findings: [finding("SPEC-001", "missing"), finding("SPEC-001", "wrong")],
    }),
  );
  blocked(twice, "report-rules");
});

test("a report for another base, or another axis, is rejected", () => {
  const { repo, base } = repairedRepo();
  blocked(
    runFresh(repo, base, "spec", changeReport("spec", { baseSha: "0".repeat(40) })),
    "report-scope",
  );
  // The adapter replies with a standards report to the spec review.
  blocked(runFresh(repo, base, "spec", changeReport("standards")), "report-scope");
});

test("a reviewer that edits the snapshot is rejected, as in an audit", () => {
  const { repo, base } = repairedRepo();
  const run = prepared(repo, base);
  const dir = tempDir();
  const plan = {
    log: join(dir, "calls.log"),
    steps: [
      {
        write: { "src/greet.mjs": "export const greet = () => 'edited';\n" },
        reply: changeReport("spec"),
      },
    ],
  };
  write(dir, "plan.json", JSON.stringify(plan));
  write(
    dir,
    "mock.json",
    JSON.stringify({ argv: [process.execPath, MOCK, "{request}", join(dir, "plan.json")] }),
  );
  const result = cli(
    repo,
    "run",
    "--run-dir",
    run.runDir,
    "--review",
    "CHANGE-SPEC",
    "--adapters-dir",
    dir,
  );
  blocked(result, "source-changed");
  assert.equal(recorded(repo).length, 0);
});

test("an internal reviewer's change report is recorded from the file it wrote", () => {
  const { repo, base } = repairedRepo({ config: internal() });
  const run = prepared(repo, base);
  const { reportPath, reviewId } = review(run, "standards");
  writeFileSync(
    reportPath,
    replyFor(
      { ...run, reviewId },
      changeReport("standards", { findings: [finding("STD-001", "standard-violation")] }),
    ),
  );
  const { status, json } = cli(repo, "record", "--run-dir", run.runDir, "--review", reviewId);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  const record = readJson(json.reportJson);
  assert.equal(record.reviewer.modelEvidence, "requested-unverified");
  assert.equal(record.report.findings[0].id, "STD-001");
});

test("reopen applies an acceptance audit only, never a change review", () => {
  const { repo, base } = repairedRepo();
  const run = prepared(repo, base);
  runReview(repo, run, "standards", changeReport("standards"));
  runReview(repo, run, "spec", changeReport("spec"));
  const before = readFileSync(join(repo, TICKET), "utf8");
  blocked(cli(repo, "reopen", "--run-dir", run.runDir), "wrong-operation");
  assert.equal(readFileSync(join(repo, TICKET), "utf8"), before);
});

test("an acceptance audit still prepares and records as before", () => {
  const repo = fixtureRepo();
  const run = ok(repo, "prepare", "--ticket", TICKET);
  assert.equal(readJson(run.requestPath).operation, "acceptance-audit");
  assert.equal(existsSync(run.snapshotPath), true);
});
