#!/usr/bin/env node
// Checks a published release from the outside (ADR 1008; design test T30, and
// the install criteria of ticket 18).
//
//   node scripts/enhanced/verify-release.mjs --remote <url|path> --version X.Y.Z
//       [--repo <path>] [--install [--install-source <http(s) git url>]]
//
// Structure, always: the tag is annotated and points at a commit on `dist`;
// `dist` is one linear history from an orphan root that shares nothing with the
// source; the commit's RELEASE.json and the tag's notes record the source SHA,
// the upstream baseline, the hosts and the gates; and rebuilding the bundle from
// that recorded source SHA gives exactly the commit's files.
//
// --install also installs from the real `dist` branch and from the release tag:
// Claude Code and Codex (smoke-install.mjs) and Cursor through skills.sh
// (smoke-native.mjs cursor-published). Installers need an http(s) git URL. When
// --remote is a local path it is served over localhost for the run; otherwise
// --remote itself (or --install-source) is used.
//
// Prints one JSON report. Exit 0 all passed, 1 a check failed, 2 usage.
import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { serveGit } from "./fixtures/git-http-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    remote: { type: "string" },
    version: { type: "string" },
    repo: { type: "string", default: "." },
    install: { type: "boolean", default: false },
    "install-source": { type: "string" },
  },
});
if (!values.remote || !values.version) {
  console.error("--remote and --version are required");
  process.exit(2);
}
const tag = `enhanced-v${values.version}`;
const repo = resolve(values.repo);
const remote = existsSync(values.remote) ? resolve(values.remote) : values.remote;

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  return ok;
};

const scratch = mkdtempSync(join(tmpdir(), "verify-release-"));
let server;
async function finish() {
  server?.close();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  const ok = checks.every((entry) => entry.ok);
  console.log(JSON.stringify({ ok, tag, remote, checks }, null, 2));
  const failed = checks.filter((entry) => !entry.ok).map((entry) => entry.name);
  console.error(ok ? `${tag} verified.` : `${tag} failed: ${failed.join(", ")}.`);
  process.exit(ok ? 0 : 1);
}

// Everything the remote holds under dist and the tag, in a scratch repository.
const local = join(scratch, "remote-copy");
mkdirSync(local);
git(local, "init", "--quiet");
const fetched = git(local, "fetch", "--quiet", remote, "refs/heads/dist:refs/heads/dist", `refs/tags/${tag}:refs/tags/${tag}`);
if (!record("fetched", fetched.ok, fetched.ok ? undefined : fetched.err)) await finish();

record("tag-annotated", git(local, "cat-file", "-t", `refs/tags/${tag}`).out === "tag");
const commit = git(local, "rev-parse", `refs/tags/${tag}^{commit}`).out;
record("tag-on-dist", git(local, "merge-base", "--is-ancestor", commit, "dist").ok);

const merges = git(local, "rev-list", "--merges", "dist").out;
const roots = git(local, "rev-list", "--max-parents=0", "dist").out.split("\n").filter(Boolean);
record("dist-history", merges === "" && roots.length === 1, { merges: merges.split("\n").filter(Boolean), roots });

const releaseText = git(local, "show", `${commit}:RELEASE.json`);
let release = {};
try {
  release = JSON.parse(releaseText.out);
} catch {
  /* reported below */
}
const complete =
  release.version === values.version &&
  release.tag === tag &&
  /^[0-9a-f]{40}$/.test(release.sourceSha ?? "") &&
  /^[0-9a-f]{40}$/.test(release.upstreamBaseline?.sha ?? "") &&
  Array.isArray(release.hostsGated) &&
  release.hostsGated.length > 0 &&
  Array.isArray(release.hostsNotGated) &&
  Object.keys(release.hosts ?? {}).length > 0 &&
  (release.gates ?? []).length > 0;
record("release-record", complete, complete ? undefined : "RELEASE.json is missing, or lacks the version, tag, source SHA, upstream baseline, gated hosts, hosts or gates");
const message = git(local, "log", "-1", "--format=%B", commit).out;
const tagNotes = git(local, "cat-file", "-p", `refs/tags/${tag}`).out;
record(
  "notes",
  complete && message.includes(release.sourceSha) && tagNotes.includes(release.sourceSha) && tagNotes.includes(release.upstreamBaseline.sha) && tagNotes.includes("## Host capabilities"),
  complete ? undefined : "no release record to check the notes against",
);

const sourceKnown = complete && git(repo, "cat-file", "-e", `${release.sourceSha}^{commit}`).ok;
record("source-known", sourceKnown, sourceKnown ? undefined : `${repo} does not hold the recorded source commit`);
if (!sourceKnown) await finish();

// dist shares no history with the source: it can never be merged into or from it.
const fetchedSource = git(local, "fetch", "--quiet", repo, "+refs/*:refs/source/*").ok && git(local, "cat-file", "-e", `${release.sourceSha}^{commit}`).ok;
record(
  "separate-history",
  fetchedSource && !git(local, "merge-base", commit, release.sourceSha).ok,
  fetchedSource ? undefined : "the source commit could not be fetched, so sharing no history with it cannot be shown",
);

// Rebuild from the recorded source and compare file by file with the commit.
const checkout = join(scratch, "source");
git(scratch, "clone", "--quiet", "--no-checkout", repo, checkout);
git(checkout, "checkout", "--quiet", "--detach", release.sourceSha);
const modules = join(here, "..", "..", "node_modules");
if (existsSync(modules) && !existsSync(join(checkout, "node_modules"))) symlinkSync(modules, join(checkout, "node_modules"));
const rebuilt = join(scratch, "rebuilt");
const build = spawnSync(process.execPath, [join(here, "build-bundle.mjs"), "--root", checkout, "--out", rebuilt, "--version", values.version], { encoding: "utf8" });
if (!record("rebuild", build.status === 0, build.status === 0 ? undefined : build.stderr.trim())) await finish();
const published = new Map(
  git(local, "ls-tree", "-r", commit).out.split("\n").filter(Boolean).map((line) => {
    const [meta, file] = line.split("\t");
    return [file, meta.split(" ")[2]];
  }),
);
published.delete("RELEASE.json");
published.delete("RELEASE.md");
const built = new Map(
  readdirSync(rebuilt, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const full = join(entry.parentPath, entry.name);
      return [full.slice(rebuilt.length + 1), git(checkout, "hash-object", full).out];
    }),
);
const differing = [...new Set([...published.keys(), ...built.keys()])].filter((file) => published.get(file) !== built.get(file)).sort();
record("reproducible", differing.length === 0, differing.length === 0 ? undefined : { differing });

if (values.install && checks.every((entry) => entry.ok)) {
  let source = values["install-source"] ?? (/^https?:\/\//.test(remote) ? remote : undefined);
  if (!source) {
    server = await serveGit(dirname(remote));
    source = `${server.url}/${basename(remote)}`;
  }
  const exec = promisify(execFile);
  // Only the hosts the release says it gated: the rest made no claim to check.
  const gated = (...names) => names.filter((name) => release.hostsGated.includes(name));
  const installers = (ref) => [
    ...(gated("claude", "codex").length > 0
      ? [["claude-codex", process.execPath, [join(here, "smoke-install.mjs"), ...gated("claude", "codex"), "--source", source, "--ref", ref]]]
      : []),
    ...(gated("cursor").length > 0
      ? [["cursor", process.execPath, [join(here, "smoke-native.mjs"), "cursor-published", "--source", source, "--ref", ref]]]
      : []),
  ];
  for (const ref of ["dist", tag]) {
    for (const [name, command, args] of installers(ref)) {
      const pending = exec(command, args, { env: process.env, timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 }).then(
        ({ stdout }) => ({ ok: true, detail: stdout.trim() }),
        (error) => ({ ok: false, detail: `${error.stdout ?? ""}${error.stderr ?? ""}`.slice(-2000) }),
      );
      pending.then(() => {});
      const outcome = await pending;
      record(`install-${name}-from-${ref}`, outcome.ok, outcome.detail);
    }
  }
}
await finish();
