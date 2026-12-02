// Seam: the release publisher, run as a process against fixture repositories and
// a local bare remote that refuses non-fast-forward pushes and deletions.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cleanup, commit, git, makeRepo, skill, write } from "./fixtures/git-fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "publish-release.mjs");
const temps = [];
after(() => cleanup(temps));

const HOSTS = { claude: "echo claude 9.9.9", codex: "echo codex 8.8.8", cursor: "echo cursor 7.7.7", antigravity: "echo agy 6.6.6" };

/** One gate per host, each of which proves it ran in the tested commit's checkout. */
function gatesFile(overrides = {}) {
  const gates = [
    { id: "in-tested-commit", harness: "all", command: 'test "$(git rev-parse HEAD)" = "$RELEASE_SOURCE_SHA"' },
    { id: "bundle-built", harness: "all", command: 'test -f "$RELEASE_BUNDLE/.cursor-plugin/plugin.json"' },
    ...["claude", "codex", "cursor", "antigravity"].map((harness) => ({ id: `${harness}-gate`, harness, command: "true" })),
  ];
  const path = join(mkdtempSync(join(tmpdir(), "gates-")), "gates.json");
  temps.push(dirname(path));
  writeFileSync(path, JSON.stringify({ hosts: HOSTS, gates, ...overrides }));
  return path;
}

function bareRemote() {
  const dir = mkdtempSync(join(tmpdir(), "remote-"));
  temps.push(dir);
  git(dir, "init", "-q", "--bare", "-b", "main");
  git(dir, "config", "receive.denyNonFastForwards", "true");
  git(dir, "config", "receive.denyDeletes", "true");
  return dir;
}

function publish(repo, remote, version, { gates = gatesFile(), extra = [] } = {}) {
  const result = spawnSync(
    process.execPath,
    [script, "--repo", repo, "--remote", remote, "--version", version, "--upstream-sync", "upstream-sync", "--upstream", "upstream-main", "--gates", gates, ...extra],
    { encoding: "utf8" },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const remoteRefs = (remote) => git(remote, "for-each-ref", "--format=%(refname) %(objectname)");

test("the first publish adds one orphan commit to dist, built from the tested commit, and an annotated tag on it", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const source = git(repo, "rev-parse", "develop");
  const { status, stderr } = publish(repo, remote, "0.1.0");
  assert.equal(status, 0, stderr);

  assert.equal(git(remote, "rev-list", "--count", "dist"), "1");
  assert.equal(git(remote, "rev-list", "--parents", "-n", "1", "dist").split(" ").length, 1, "dist's first commit has no parent");
  const tagged = git(remote, "rev-parse", "enhanced-v0.1.0^{commit}");
  assert.equal(tagged, git(remote, "rev-parse", "dist"));
  assert.equal(git(remote, "cat-file", "-t", "enhanced-v0.1.0"), "tag");

  const release = JSON.parse(git(remote, "show", "dist:RELEASE.json"));
  assert.equal(release.sourceSha, source);
  assert.equal(release.version, "0.1.0");
  assert.match(git(remote, "log", "-1", "--format=%B", "dist"), new RegExp(source));
  // The tree is the bundle for this version, plus the release record.
  const files = git(remote, "ls-tree", "-r", "--name-only", "dist").split("\n");
  for (const expected of [".claude-plugin/marketplace.json", ".cursor-plugin/plugin.json", "skills/enhanced/mine/SKILL.md", "skills/engineering/tdd/SKILL.md", "RELEASE.json", "RELEASE.md"]) {
    assert.ok(files.includes(expected), `${expected} is missing from dist`);
  }
  assert.ok(!files.some((file) => file.startsWith("scripts/") || file.startsWith("docs/")), "source files leaked into dist");
});

test("the tag's notes record the upstream baseline, each host's version, the gates and the capability matrix", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  publish(repo, remote, "0.1.0");
  const notes = git(remote, "cat-file", "-p", "enhanced-v0.1.0");
  assert.match(notes, new RegExp(git(repo, "rev-parse", "upstream-sync")));
  assert.match(notes, /plugin version 1\.0\.0/);
  for (const text of ["claude: claude 9.9.9", "codex: codex 8.8.8", "cursor: cursor 7.7.7", "antigravity: agy 6.6.6", "## Host capabilities", "# enhanced-engineering-skills 0.1.0", "claude-gate", "Claude Code: verified install."]) {
    assert.ok(notes.includes(text), `the notes lack ${text}`);
  }
  assert.ok(git(remote, "show", "dist:RELEASE.md").includes("Upstream baseline: mattpocock/skills"));
});

test("a second release is a child of the first, leaves the first tag where it was, and drops files the bundle no longer has", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  skill(repo, "skills/enhanced/kept", "kept");
  commit(repo, "downstream: add kept");
  publish(repo, remote, "0.1.0");
  const firstDist = git(remote, "rev-parse", "dist");
  const firstTag = git(remote, "rev-parse", "enhanced-v0.1.0");

  git(repo, "rm", "-q", "-r", "skills/enhanced/mine");
  const second = commit(repo, "downstream: drop mine");
  const { status, stderr } = publish(repo, remote, "0.1.1");
  assert.equal(status, 0, stderr);

  assert.equal(git(remote, "rev-parse", "dist^"), firstDist);
  assert.equal(git(remote, "rev-parse", "enhanced-v0.1.0"), firstTag);
  assert.equal(git(remote, "rev-parse", "enhanced-v0.1.1^{commit}"), git(remote, "rev-parse", "dist"));
  assert.equal(JSON.parse(git(remote, "show", "dist:RELEASE.json")).sourceSha, second);
  assert.ok(!git(remote, "ls-tree", "-r", "--name-only", "dist").includes("skills/enhanced/mine/SKILL.md"));
});

test("an existing version is refused and nothing on the remote moves", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  publish(repo, remote, "0.1.0");
  const before = remoteRefs(remote);
  git(repo, "commit", "-q", "--allow-empty", "-m", "later");
  const { status, stderr } = publish(repo, remote, "0.1.0");
  assert.equal(status, 1);
  assert.match(stderr, /already exists/);
  assert.equal(remoteRefs(remote), before);
});

test("a failing gate stops the release before anything reaches the remote", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const gates = gatesFile({
    gates: [
      { id: "claude-gate", harness: "claude", command: "true" },
      { id: "codex-gate", harness: "codex", command: "echo codex broke >&2; exit 4" },
      { id: "cursor-gate", harness: "cursor", command: "true" },
      { id: "antigravity-gate", harness: "antigravity", command: "true" },
    ],
  });
  const { status, stderr } = publish(repo, remote, "0.1.0", { gates });
  assert.equal(status, 1);
  assert.match(stderr, /gate codex-gate \(codex\) failed with status 4/);
  assert.equal(remoteRefs(remote), "");
});

test("a supported host with no gate, or one that cannot report a version, stops the release before any gate runs", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const marker = join(mkdtempSync(join(tmpdir(), "marker-")), "ran");
  temps.push(dirname(marker));
  const noCursor = gatesFile({
    gates: [
      { id: "ran", harness: "all", command: `touch ${marker}` },
      { id: "claude-gate", harness: "claude", command: "true" },
      { id: "codex-gate", harness: "codex", command: "true" },
      { id: "antigravity-gate", harness: "antigravity", command: "true" },
    ],
  });
  const missing = publish(repo, remote, "0.1.0", { gates: noCursor });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no gate covers the host cursor/);

  const noHost = gatesFile({ hosts: { ...HOSTS, antigravity: "exit 127" } });
  const absent = publish(repo, remote, "0.1.0", { gates: noHost });
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /host antigravity cannot report a version/);
  assert.equal(existsSync(marker), false);
  assert.equal(remoteRefs(remote), "");
});

test("a rejected tag takes the dist update down with it (one atomic push)", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const hook = join(remote, "hooks", "update");
  writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/tags/*) echo "no tags" >&2; exit 1;; esac\nexit 0\n');
  chmodSync(hook, 0o755);
  const { status, stderr } = publish(repo, remote, "0.1.0");
  assert.equal(status, 1);
  assert.match(stderr, /neither dist nor enhanced-v0.1.0 moved/);
  assert.equal(remoteRefs(remote), "");
});

test("a dirty mirror stops the release: the rehearsal's git checks are a gate", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  git(repo, "switch", "-q", "upstream-sync");
  write(repo, "stray.md", "downstream commit on the mirror\n");
  commit(repo, "oops");
  git(repo, "switch", "-q", "develop");
  const { status, stderr } = publish(repo, remote, "0.1.0");
  assert.equal(status, 1);
  assert.match(stderr, /merge rehearsal failed/);
  assert.equal(remoteRefs(remote), "");
});

test("a dry run runs the gates and builds the commit but pushes nothing", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const { status, stdout } = publish(repo, remote, "0.1.0", { extra: ["--dry-run"] });
  assert.equal(status, 0);
  assert.equal(JSON.parse(stdout).published, false);
  assert.equal(remoteRefs(remote), "");
});

test("the shipped gate list covers every supported host", () => {
  const { hosts, gates } = JSON.parse(readFileSync(join(here, "release-gates.json"), "utf8"));
  assert.deepEqual(Object.keys(hosts).sort(), ["antigravity", "claude", "codex", "cursor"]);
  for (const host of Object.keys(hosts)) assert.ok(gates.some((gate) => gate.harness === host), `${host} has no gate`);
});

test("a relative --repo and --remote work from any directory", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const ok = spawnSync(
    process.execPath,
    [script, "--repo", basename(repo), "--remote", basename(remote), "--version", "0.1.0", "--upstream-sync", "upstream-sync", "--upstream", "upstream-main", "--gates", gatesFile()],
    { encoding: "utf8", cwd: dirname(repo) },
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(git(remote, "rev-parse", "enhanced-v0.1.0^{commit}"), git(remote, "rev-parse", "dist"));
});

test("--hosts gates only the hosts a release declares, and the notes and record say which were not gated", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const gates = gatesFile({
    gates: [
      { id: "claude-gate", harness: "claude", command: "true" },
      { id: "codex-gate", harness: "codex", command: "true" },
      { id: "cursor-gate", harness: "cursor", command: "true" },
      // Never runs: antigravity is not declared, so this failing gate must not stop the release.
      { id: "antigravity-gate", harness: "antigravity", command: "exit 9" },
    ],
  });
  const { status, stderr } = publish(repo, remote, "0.1.0", { gates, extra: ["--hosts", "claude,codex,cursor"] });
  assert.equal(status, 0, stderr);
  const release = JSON.parse(git(remote, "show", "dist:RELEASE.json"));
  assert.deepEqual(release.hostsGated, ["claude", "codex", "cursor"]);
  assert.deepEqual(release.hostsNotGated, ["antigravity"]);
  assert.deepEqual(Object.keys(release.hosts), ["claude", "codex", "cursor"]);
  assert.ok(!release.gates.some((gate) => gate.harness === "antigravity"));
  const notes = git(remote, "cat-file", "-p", "enhanced-v0.1.0");
  assert.match(notes, /## Not gated in this release\n\n- antigravity/);
});

test("a host that is not declared is not required to be installed", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const gates = gatesFile({ hosts: { ...HOSTS, antigravity: "exit 127" } });
  const { status, stderr } = publish(repo, remote, "0.1.0", { gates, extra: ["--hosts", "claude,codex,cursor"] });
  assert.equal(status, 0, stderr);
});

test("with no --hosts every host in the gate file is gated, and the notes say none were skipped", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  publish(repo, remote, "0.1.0");
  const release = JSON.parse(git(remote, "show", "dist:RELEASE.json"));
  assert.deepEqual(release.hostsGated, ["claude", "codex", "cursor", "antigravity"]);
  assert.deepEqual(release.hostsNotGated, []);
  assert.match(git(remote, "cat-file", "-p", "enhanced-v0.1.0"), /## Not gated in this release\n\nNone\./);
});

test("--hosts naming an unknown host, or no host at all, is refused before anything runs", () => {
  const repo = makeRepo(temps);
  const remote = bareRemote();
  const unknown = publish(repo, remote, "0.1.0", { extra: ["--hosts", "claude,emacs"] });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown host emacs/);
  const none = publish(repo, remote, "0.1.0", { extra: ["--hosts", ""] });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /at least one host/);
  assert.equal(remoteRefs(remote), "");
});
