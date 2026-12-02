// Seam: the merge rehearsal, run as a process against fixture git repositories.
// Tests assert only on exit codes, the JSON report and the repository's refs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { advanceUpstream, cleanup, commit, git, makeRepo, write } from "./fixtures/git-fixture.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "rehearse-merge.mjs");
const temps = [];
after(() => cleanup(temps));

function rehearse(repo, ...extra) {
  const result = spawnSync(
    process.execPath,
    [script, "--repo", repo, "--into", "develop", "--from", "upstream-sync", "--upstream", "upstream-main", ...extra],
    { encoding: "utf8" },
  );
  return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
}

const check = (report, name) => report.checks.find((entry) => entry.name === name);
const refs = (repo) => git(repo, "for-each-ref", "--format=%(refname) %(objectname)");

test("a newer upstream merges cleanly, keeps both parents, and leaves the repository's refs alone", () => {
  const repo = makeRepo(temps);
  const newer = advanceUpstream(repo, { "README.md": "upstream readme, newer\n" });
  const before = refs(repo);
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 0, JSON.stringify(report));
  assert.equal(report.ok, true);
  assert.equal(report.alreadyMerged, false);
  assert.equal(report.mirrorCurrent, true);
  assert.equal(report.fromSha, newer);
  assert.equal(report.intoSha, git(repo, "rev-parse", "develop"));
  for (const name of ["mirror-clean", "merge", "ancestry", "additive-only", "upstream-skills-intact", "source-untouched"]) {
    assert.equal(check(report, name)?.ok, true, `${name}: ${JSON.stringify(check(report, name))}`);
  }
  assert.equal(refs(repo), before);
});

test("a downstream edit to a file upstream also changed is reported as a conflict, and nothing else runs", () => {
  const repo = makeRepo(temps);
  // Downstream edits an upstream file, then upstream edits it too.
  write(repo, "README.md", "downstream readme\n");
  commit(repo, "downstream: edit readme");
  advanceUpstream(repo, { "README.md": "upstream readme, newer\n" });
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 1);
  assert.deepEqual(check(report, "merge").detail.conflicts, ["README.md"]);
  assert.equal(check(report, "ancestry"), undefined);
});

test("a downstream edit that merges without conflict still fails additive-only, naming the file", () => {
  const repo = makeRepo(temps);
  write(repo, "README.md", "downstream readme\n");
  commit(repo, "downstream: edit readme");
  advanceUpstream(repo, { "docs/new.md": "new upstream doc\n" });
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 1);
  assert.equal(check(report, "merge").ok, true);
  assert.deepEqual(check(report, "additive-only").detail.touched, ["M README.md"]);
});

test("a mirror that holds a commit upstream never had fails mirror-clean", () => {
  const repo = makeRepo(temps);
  git(repo, "switch", "-q", "upstream-sync");
  write(repo, "stray.md", "downstream commit on the mirror\n");
  commit(repo, "oops");
  git(repo, "switch", "-q", "develop");
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 1);
  assert.equal(check(report, "mirror-clean").ok, false);
});

test("a downstream file added inside an upstream skill makes the bundle differ from upstream", () => {
  const repo = makeRepo(temps);
  write(repo, "skills/engineering/tdd/extra.md", "downstream file in an upstream skill\n");
  commit(repo, "downstream: pollute tdd");
  advanceUpstream(repo, { "docs/new.md": "new upstream doc\n" });
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 1);
  assert.equal(check(report, "additive-only").ok, true);
  assert.deepEqual(check(report, "upstream-skills-intact").detail.differing, ["skills/engineering/tdd/extra.md"]);
});

test("upstream's own change to a skill reaches the bundle and counts as intact", () => {
  const repo = makeRepo(temps);
  advanceUpstream(repo, {
    "skills/engineering/tdd/SKILL.md": "---\nname: tdd\ndescription: Fixture skill.\n---\n\nReworded upstream.\n",
  });
  const { status, report } = rehearse(repo, "--no-gates");
  assert.equal(status, 0, JSON.stringify(report));
  assert.equal(check(report, "upstream-skills-intact").ok, true);
});

test("an upstream already merged still rehearses, as already merged, and still runs the gates", () => {
  const repo = makeRepo(temps);
  const { status, report } = rehearse(repo, "--gate", "marker=test -f skills/enhanced/mine/SKILL.md");
  assert.equal(status, 0, JSON.stringify(report));
  assert.equal(report.alreadyMerged, true);
  assert.equal(report.mergeSha, report.intoSha);
  assert.equal(check(report, "marker").ok, true);
});

test("gates run in the merged tree and a failing gate fails the rehearsal", () => {
  const repo = makeRepo(temps);
  advanceUpstream(repo, { "docs/new.md": "new upstream doc\n" });
  const pass = rehearse(
    repo,
    "--gate", "sees-upstream=test -f docs/new.md",
    "--gate", "sees-downstream=test -f skills/enhanced/mine/SKILL.md",
    "--gate", "has-bundle=test -f \"$REHEARSAL_BUNDLE/skills/enhanced/mine/SKILL.md\"",
  );
  assert.equal(pass.status, 0, JSON.stringify(pass.report));
  const fail = rehearse(repo, "--gate", "breaks=echo broken >&2; exit 3");
  assert.equal(fail.status, 1);
  const gate = check(fail.report, "breaks");
  assert.equal(gate.ok, false);
  assert.equal(gate.detail.status, 3);
  assert.match(gate.detail.output, /broken/);
});

test("a missing ref is a usage error", () => {
  const repo = makeRepo(temps);
  const result = spawnSync(process.execPath, [script, "--repo", repo, "--into", "nope", "--from", "upstream-sync", "--upstream", "upstream-main"], { encoding: "utf8" });
  assert.equal(result.status, 2);
});

test("a relative --repo works from any directory", () => {
  const repo = makeRepo(temps);
  advanceUpstream(repo, { "docs/new.md": "new upstream doc\n" });
  const result = spawnSync(
    process.execPath,
    [script, "--repo", basename(repo), "--into", "develop", "--from", "upstream-sync", "--upstream", "upstream-main", "--no-gates"],
    { encoding: "utf8", cwd: dirname(repo) },
  );
  assert.equal(result.status, 0, result.stdout);
});

test("a mirror that exists only as a remote-tracking ref, as in a CI checkout, can be merged", () => {
  const repo = makeRepo(temps);
  const newer = advanceUpstream(repo, { "docs/new.md": "new upstream doc\n" });
  git(repo, "update-ref", "refs/remotes/origin/upstream-sync", newer);
  git(repo, "branch", "-D", "upstream-sync");
  const result = spawnSync(
    process.execPath,
    [script, "--repo", repo, "--into", "develop", "--from", "origin/upstream-sync", "--upstream", "upstream-main", "--no-gates"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stdout);
});
