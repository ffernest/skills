#!/usr/bin/env node
// Publishes a release of the enhanced bundle (ADR 1000 "bundle ref", ADR 1008).
//
//   node scripts/enhanced/publish-release.mjs --version X.Y.Z
//       --upstream-sync <ref> --upstream <ref>
//       [--source <rev>] [--repo <path>] [--remote <name|url>]
//       [--hosts claude,codex,...] [--gates <file>] [--zip-dir <dir>] [--log-dir <dir>] [--dry-run]
//
// Nothing is published unless, for the source commit (default HEAD):
//   1. the tag `enhanced-vX.Y.Z` exists nowhere yet (a tag never moves),
//   2. the upstream merge rehearsal's git checks pass (T29),
//   3. every host the release declares (--hosts, default every host in the gate
//      file) has at least one gate, its version command runs, and every gate
//      passes in a fresh clone of that commit. A host left out is not required
//      to be installed, and the release notes say it was not gated.
// The bundle built from that clone then becomes ONE new commit on the orphan
// `dist` branch (a child of the remote's current `dist`, never a rewrite),
// recording the source SHA, and an annotated tag points at that commit. Both go
// out in one `git push --atomic`, with no force. There is no waiver flag: a
// gate that cannot run stops the release.
//
// --dry-run does everything but the push. Exit 0 published, 1 refused or
// failed, 2 usage error.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    version: { type: "string" },
    "upstream-sync": { type: "string" },
    upstream: { type: "string" },
    source: { type: "string", default: "HEAD" },
    repo: { type: "string", default: "." },
    remote: { type: "string", default: "origin" },
    hosts: { type: "string" },
    gates: { type: "string", default: join(here, "release-gates.json") },
    "zip-dir": { type: "string" },
    "log-dir": { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});

function usage(message) {
  console.error(message);
  process.exit(2);
}
function refuse(message) {
  console.error(`Not published: ${message}`);
  process.exit(1);
}

const version = values.version;
if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) usage("--version X.Y.Z is required");
for (const option of ["upstream-sync", "upstream"]) if (!values[option]) usage(`--${option} is required`);
const tag = `enhanced-v${version}`;
const repo = resolvePath(values.repo);
const GATE_TIMEOUT_MS = 30 * 60 * 1000;

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}
function mustGit(cwd, ...args) {
  const result = git(cwd, ...args);
  if (!result.ok) refuse(`git ${args.join(" ")} failed: ${result.err}`);
  return result.out;
}
function commitOf(ref) {
  const result = git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  if (!result.ok) usage(`${ref} is not a commit in ${repo}`);
  return result.out;
}

const sourceSha = commitOf(values.source);
const upstreamSyncSha = commitOf(values["upstream-sync"]);

// Where it goes. A configured remote name is looked up, anything else is a URL or path.
const configuredUrl = git(repo, "remote", "get-url", values.remote).out;
const remoteUrl = configuredUrl || (existsSync(values.remote) ? resolvePath(values.remote) : values.remote);

// 1. A tag never moves: refuse if it exists on the remote or in this repository.
if (git(repo, "rev-parse", "--verify", "--quiet", `refs/tags/${tag}`).ok) refuse(`${tag} already exists in ${repo}`);
const remoteTag = git(repo, "ls-remote", "--tags", remoteUrl, `refs/tags/${tag}`);
if (!remoteTag.ok) refuse(`cannot read ${remoteUrl}: ${remoteTag.err}`);
if (remoteTag.out) refuse(`${tag} already exists on ${remoteUrl}. A release tag never moves: pick a new version.`);

const identity = {
  name: git(repo, "config", "user.name").out,
  email: git(repo, "config", "user.email").out,
};
if (!identity.name || !identity.email) refuse("set user.name and user.email: the dist commit needs an author");

// 2. The upstream merge rehearsal's git checks, against the source commit.
const rehearsal = spawnSync(
  process.execPath,
  [join(here, "rehearse-merge.mjs"), "--repo", repo, "--into", sourceSha, "--from", upstreamSyncSha, "--upstream", values.upstream, "--no-gates"],
  { encoding: "utf8" },
);
if (rehearsal.status !== 0) {
  refuse(`the upstream merge rehearsal failed (T29):\n${rehearsal.stdout}${rehearsal.stderr}`);
}
const baselineSha = mustGit(repo, "merge-base", sourceSha, upstreamSyncSha);
const baselineManifest = git(repo, "show", `${baselineSha}:.claude-plugin/plugin.json`);
const baselinePluginVersion = baselineManifest.ok ? JSON.parse(baselineManifest.out).version : "unknown";

// 3. Every supported host needs a gate and a version, before any gate runs.
const gateFile = JSON.parse(readFileSync(values.gates, "utf8"));
const knownHosts = gateFile.hosts;
for (const gate of gateFile.gates) {
  if (gate.harness !== "all" && !(gate.harness in knownHosts)) refuse(`gate ${gate.id} names the unknown host ${gate.harness}`);
}
// A release gates the hosts it declares and says which it did not.
const hostsGated = values.hosts === undefined ? Object.keys(knownHosts) : values.hosts.split(",").map((host) => host.trim()).filter(Boolean);
if (hostsGated.length === 0) refuse("a release gates at least one host: --hosts names none");
for (const host of hostsGated) if (!(host in knownHosts)) refuse(`unknown host ${host}; the gate file knows ${Object.keys(knownHosts).join(", ")}`);
const hostsNotGated = Object.keys(knownHosts).filter((host) => !hostsGated.includes(host));
const hosts = Object.fromEntries(hostsGated.map((host) => [host, knownHosts[host]]));
const gates = gateFile.gates.filter((gate) => gate.harness === "all" || hostsGated.includes(gate.harness));
for (const host of hostsGated) {
  if (!gates.some((gate) => gate.harness === host)) refuse(`no gate covers the host ${host}`);
}

const scratch = mkdtempSync(join(tmpdir(), "publish-"));
const logDir = values["log-dir"] ?? join(scratch, "logs");
mkdirSync(logDir, { recursive: true });
let keepScratch = false;
process.on("exit", () => {
  if (!keepScratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
});

const hostVersions = {};
for (const [host, command] of Object.entries(hosts)) {
  const ran = spawnSync("sh", ["-c", command], { encoding: "utf8", timeout: 60_000 });
  if (ran.status !== 0) refuse(`the host ${host} cannot report a version (\`${command}\`): it is not installed or not usable, so its gates cannot count`);
  hostVersions[host] = ran.stdout.trim().split("\n")[0];
}

// A fresh clone of exactly the source commit, with this checkout's dependencies.
const checkout = join(scratch, "source");
mustGit(scratch, "clone", "--quiet", "--no-checkout", repo, checkout);
mustGit(checkout, "checkout", "--quiet", "--detach", sourceSha);
const modules = join(here, "..", "..", "node_modules");
if (existsSync(modules) && !existsSync(join(checkout, "node_modules"))) symlinkSync(modules, join(checkout, "node_modules"));

const bundle = join(scratch, "bundle");
const zipArgs = values["zip-dir"] ? ["--zip-dir", values["zip-dir"]] : [];
const built = spawnSync(process.execPath, [join(here, "build-bundle.mjs"), "--root", checkout, "--out", bundle, "--version", version, ...zipArgs], { encoding: "utf8" });
if (built.status !== 0) refuse(`the bundle does not build:\n${built.stderr}`);

const passed = [];
for (const gate of gates) {
  const started = Date.now();
  const ran = spawnSync("sh", ["-c", gate.command], {
    cwd: checkout,
    env: { ...process.env, RELEASE_VERSION: version, RELEASE_SOURCE_SHA: sourceSha, RELEASE_BUNDLE: bundle },
    encoding: "utf8",
    timeout: GATE_TIMEOUT_MS,
    maxBuffer: 256 * 1024 * 1024,
  });
  const output = `${ran.stdout}${ran.stderr}`;
  writeFileSync(join(logDir, `${gate.id}.log`), output);
  if (ran.status !== 0) {
    keepScratch = true;
    refuse(`gate ${gate.id} (${gate.harness}) failed with status ${ran.status}. Log: ${join(logDir, `${gate.id}.log`)}\n${output.split("\n").slice(-30).join("\n")}`);
  }
  passed.push({ id: gate.id, harness: gate.harness, command: gate.command, seconds: Math.round((Date.now() - started) / 1000) });
}

// The matrix is the record of what each host can do: a release without it has
// nothing to say about capabilities (T30).
const matrixPath = join(checkout, "docs", "enhanced-compatibility-matrix.md");
if (!existsSync(matrixPath)) refuse("docs/enhanced-compatibility-matrix.md is missing from the source commit");

const zipName = `enhanced-engineering-skills-${version}.zip`;
const zipDigest =
  values["zip-dir"] && existsSync(join(values["zip-dir"], `${zipName}.sha256`))
    ? readFileSync(join(values["zip-dir"], `${zipName}.sha256`), "utf8").split(/\s+/)[0]
    : undefined;

const release = {
  version,
  tag,
  sourceSha,
  upstreamBaseline: { sha: baselineSha, pluginVersion: baselinePluginVersion },
  hostsGated,
  hostsNotGated,
  hosts: hostVersions,
  gates: passed,
  ...(zipDigest ? { zip: { name: zipName, sha256: zipDigest } } : {}),
};
const notes = [
  `# enhanced-engineering-skills ${version}`,
  "",
  `Built from source commit \`${sourceSha}\`, after every gate below passed on that commit.`,
  "",
  `Upstream baseline: mattpocock/skills \`${baselineSha}\` (plugin version ${baselinePluginVersion}).`,
  "",
  "## Hosts gated",
  "",
  ...Object.entries(hostVersions).map(([host, text]) => `- ${host}: ${text}`),
  "",
  "## Not gated in this release",
  "",
  ...(hostsNotGated.length === 0
    ? ["None."]
    : [...hostsNotGated.map((host) => `- ${host}`), "", "These hosts' installs were not tested for this release, so it makes no claim about them."]),
  "",
  "## Gates passed",
  "",
  ...passed.map((gate) => `- ${gate.id} (${gate.harness})`),
  "",
  ...(zipDigest ? [`Release zip \`${zipName}\`: sha256 \`${zipDigest}\`.`, ""] : []),
  "## Host capabilities",
  "",
  readFileSync(matrixPath, "utf8").trim(),
  "",
].join("\n");

// The commit on dist: the remote's current dist (if any) as its parent, a tree
// of exactly the bundle plus the release record.
const dist = join(scratch, "dist");
mkdirSync(dist);
mustGit(dist, "init", "--quiet");
const remoteDist = git(dist, "ls-remote", remoteUrl, "refs/heads/dist");
if (!remoteDist.ok) refuse(`cannot read ${remoteUrl}: ${remoteDist.err}`);
if (remoteDist.out) {
  mustGit(dist, "fetch", "--quiet", remoteUrl, "refs/heads/dist:refs/heads/dist");
  mustGit(dist, "symbolic-ref", "HEAD", "refs/heads/dist");
  mustGit(dist, "read-tree", "--reset", "dist");
  for (const entry of readdirSync(dist)) if (entry !== ".git") rmSync(join(dist, entry), { recursive: true, force: true });
} else {
  mustGit(dist, "symbolic-ref", "HEAD", "refs/heads/dist");
}
for (const entry of readdirSync(bundle)) cpSync(join(bundle, entry), join(dist, entry), { recursive: true });
writeFileSync(join(dist, "RELEASE.json"), `${JSON.stringify(release, null, 2)}\n`);
writeFileSync(join(dist, "RELEASE.md"), notes);
mustGit(dist, "add", "--all", "--force");
const message = `enhanced-v${version}: build of ${sourceSha}\n\nSource commit: ${sourceSha}\nUpstream baseline: ${baselineSha} (plugin ${baselinePluginVersion})\n`;
const author = ["-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`, "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
mustGit(dist, ...author, "commit", "--quiet", "-m", message);
writeFileSync(join(scratch, "notes.md"), notes);
mustGit(dist, ...author, "tag", "-a", "--cleanup=verbatim", tag, "-F", join(scratch, "notes.md"));
const distCommit = mustGit(dist, "rev-parse", "HEAD");

const summary = { published: false, version, tag, remote: remoteUrl, sourceSha, distCommit, upstreamBaseline: release.upstreamBaseline, logDir };
if (values["dry-run"]) {
  console.log(JSON.stringify(summary, null, 2));
  console.error("Dry run: gates passed and the dist commit was built, nothing was pushed.");
  process.exit(0);
}

// One push, no force. --atomic means a rejected ref stops the other too.
const pushed = git(dist, "push", "--atomic", remoteUrl, "refs/heads/dist:refs/heads/dist", `refs/tags/${tag}:refs/tags/${tag}`);
if (!pushed.ok) refuse(`the push was rejected, so neither dist nor ${tag} moved: ${pushed.err}`);

const landed = git(dist, "ls-remote", remoteUrl, "refs/heads/dist", `refs/tags/${tag}^{}`);
if (!landed.out.includes(distCommit)) refuse(`pushed, but ${remoteUrl} does not show ${distCommit} on dist and ${tag}`);
summary.published = true;
console.log(JSON.stringify(summary, null, 2));
