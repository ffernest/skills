// Seam: the release verifier, run as a process against a remote that the real
// publisher filled, and against remotes that were tampered with by hand.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, git, makeRepo, write } from "./fixtures/git-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const temps = [];
after(() => cleanup(temps));

function published(version = "0.1.0") {
  const repo = makeRepo(temps);
  const remote = mkdtempSync(join(tmpdir(), "remote-"));
  temps.push(remote);
  git(remote, "init", "-q", "--bare", "-b", "main");
  const gates = join(mkdtempSync(join(tmpdir(), "gates-")), "gates.json");
  temps.push(dirname(gates));
  const hosts = { claude: "echo c 1", codex: "echo x 2", cursor: "echo u 3", antigravity: "echo a 4" };
  writeFileSync(gates, JSON.stringify({ hosts, gates: Object.keys(hosts).map((h) => ({ id: h, harness: h, command: "true" })) }));
  const run = spawnSync(process.execPath, [join(here, "publish-release.mjs"), "--repo", repo, "--remote", remote, "--version", version, "--upstream-sync", "upstream-sync", "--upstream", "upstream-main", "--gates", gates], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return { repo, remote };
}

function verify(repo, remote, version) {
  const result = spawnSync(process.execPath, [join(here, "verify-release.mjs"), "--repo", repo, "--remote", remote, "--version", version], { encoding: "utf8" });
  return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
}
const check = (report, name) => report.checks.find((entry) => entry.name === name);

test("a release the publisher made verifies: annotated tag on dist, one orphan history, record, notes, reproducible build", () => {
  const { repo, remote } = published();
  const { status, report } = verify(repo, remote, "0.1.0");
  assert.equal(status, 0, JSON.stringify(report));
  for (const name of ["tag-annotated", "tag-on-dist", "dist-history", "release-record", "notes", "source-known", "separate-history", "reproducible"]) {
    assert.equal(check(report, name)?.ok, true, `${name}: ${JSON.stringify(check(report, name))}`);
  }
});

/** Hand-adds a version to the remote: dist plus an extra file, a record that claims `version`, a tag. */
function tamper(remote, version, { annotated = true, omit = [] } = {}) {
  const work = mkdtempSync(join(tmpdir(), "tamper-"));
  temps.push(work);
  git(work, "clone", "-q", "--branch", "dist", remote, ".");
  const record = JSON.parse(git(work, "show", "HEAD:RELEASE.json"));
  const edited = { ...record, version, tag: `enhanced-v${version}` };
  for (const key of omit) delete edited[key];
  write(work, "RELEASE.json", JSON.stringify(edited));
  write(work, "extra.txt", "not from the build\n");
  git(work, "add", "-A");
  git(work, "commit", "-q", "-m", `hand-made ${version}`);
  git(work, ...(annotated ? ["tag", "-a", "-m", "notes", `enhanced-v${version}`] : ["tag", `enhanced-v${version}`]));
  git(work, "push", "-q", "origin", "dist", `enhanced-v${version}`);
}

test("a dist commit with a file the build did not make fails the reproducibility check, naming the file", () => {
  const { repo, remote } = published();
  tamper(remote, "0.2.0");
  const { status, report } = verify(repo, remote, "0.2.0");
  assert.equal(status, 1);
  assert.ok(check(report, "reproducible").detail.differing.includes("extra.txt"));
});

test("a lightweight tag is not a release", () => {
  const { repo, remote } = published();
  tamper(remote, "0.3.0", { annotated: false });
  const { status, report } = verify(repo, remote, "0.3.0");
  assert.equal(status, 1);
  assert.equal(check(report, "tag-annotated").ok, false);
});

test("a version that was never published fails", () => {
  const { repo, remote } = published();
  assert.equal(verify(repo, remote, "9.9.9").status, 1);
});

test("a release record that does not say which hosts were gated is incomplete", () => {
  const { repo, remote } = published();
  tamper(remote, "0.4.0", { omit: ["hostsGated"] });
  const { status, report } = verify(repo, remote, "0.4.0");
  assert.equal(status, 1);
  assert.equal(check(report, "release-record").ok, false);
});
