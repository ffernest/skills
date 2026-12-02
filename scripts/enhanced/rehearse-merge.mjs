#!/usr/bin/env node
// Rehearses merging the upstream mirror into the downstream branch, in a
// throwaway clone, and checks what a real merge would have to keep true
// (ADR 1008; design tests T20 and T29). Nothing in the repository is changed.
//
//   node scripts/enhanced/rehearse-merge.mjs --into <ref> --from <ref> --upstream <ref>
//       [--repo <path>] [--gate <name>=<command>]... [--no-gates]
//
//   --into      the downstream branch the merge would land on (develop)
//   --from      the upstream mirror to merge (upstream-sync)
//   --upstream  the real upstream tip, only to prove --from is a clean mirror
//   --gate      a command to run in the merged tree, repeatable. With none given
//               the default gates run. `$REHEARSAL_BUNDLE` names the bundle
//               built from the merged tree. --no-gates runs none.
//
// Prints one JSON report. Exit 0 when every check passed, 1 when one failed,
// 2 for a usage error. A ref must be reachable from a branch or tag.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    repo: { type: "string", default: "." },
    into: { type: "string" },
    from: { type: "string" },
    upstream: { type: "string" },
    gate: { type: "string", multiple: true, default: [] },
    "no-gates": { type: "boolean", default: false },
  },
});
for (const option of ["into", "from", "upstream"]) {
  if (!values[option]) {
    console.error(`--${option} is required`);
    process.exit(2);
  }
}
if (values["no-gates"] && values.gate.length > 0) {
  console.error("--gate and --no-gates contradict each other");
  process.exit(2);
}

const DEFAULT_GATES = [
  ["frontmatter", "node scripts/check-frontmatter.mjs"],
  ["upstream-contract", "node scripts/enhanced/upstream-contract.mjs check"],
  ["downstream-tests", "node --test scripts/enhanced/*.test.mjs"],
  ["validate-bundle", 'claude plugin validate "$REHEARSAL_BUNDLE" --strict'],
  ["smoke-install", "node scripts/enhanced/smoke-install.mjs"],
];
const GATE_TIMEOUT_MS = 20 * 60 * 1000;
const repo = resolvePath(values.repo);

function git(cwd, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=Rehearsal", "-c", "user.email=rehearsal@localhost", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return { ok: result.status === 0, out: result.stdout.trim(), err: result.stderr.trim() };
}

function resolve(ref) {
  const result = git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  if (!result.ok) {
    console.error(`${ref} is not a commit in ${repo}`);
    process.exit(2);
  }
  return result.out;
}

const intoSha = resolve(values.into);
const fromSha = resolve(values.from);
const upstreamSha = resolve(values.upstream);
const refsBefore = git(repo, "for-each-ref", "--format=%(refname) %(objectname)").out;

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });
  return ok;
}
const isAncestor = (cwd, older, newer) => git(cwd, "merge-base", "--is-ancestor", older, newer).ok;

const scratch = mkdtempSync(join(tmpdir(), "rehearsal-"));
// The mirror lagging upstream is worth saying, but it is the maintainer's to advance, not a failure.
const report = { into: values.into, from: values.from, intoSha, fromSha, upstreamSha, mirrorCurrent: fromSha === upstreamSha };

function finish() {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  const refsAfter = git(repo, "for-each-ref", "--format=%(refname) %(objectname)").out;
  record("source-untouched", refsAfter === refsBefore);
  report.ok = checks.every((entry) => entry.ok);
  report.checks = checks;
  console.log(JSON.stringify(report, null, 2));
  const failed = checks.filter((entry) => !entry.ok).map((entry) => entry.name);
  console.error(failed.length === 0 ? "Merge rehearsal passed." : `Merge rehearsal failed: ${failed.join(", ")}.`);
  process.exit(report.ok ? 0 : 1);
}

// The mirror must be upstream's own history: nothing downstream was ever put on it.
record(
  "mirror-clean",
  isAncestor(repo, fromSha, upstreamSha),
  isAncestor(repo, fromSha, upstreamSha) ? undefined : `${values.from} holds commits that are not in ${values.upstream}`,
);

const clone = join(scratch, "merged");
const cloned = git(scratch, "clone", "--quiet", "--no-checkout", repo, clone);
if (!cloned.ok) {
  record("merge", false, cloned.err);
  finish();
}
git(clone, "checkout", "--quiet", "--detach", intoSha);

report.alreadyMerged = isAncestor(clone, fromSha, intoSha);
let mergeSha = intoSha;
if (!report.alreadyMerged) {
  const merged = git(clone, "merge", "--no-ff", "--no-edit", fromSha);
  if (!merged.ok) {
    const conflicts = git(clone, "diff", "--name-only", "--diff-filter=U").out.split("\n").filter(Boolean);
    record("merge", false, { conflicts, message: merged.err || merged.out });
    finish();
  }
  mergeSha = git(clone, "rev-parse", "HEAD").out;
}
record("merge", true);
report.mergeSha = mergeSha;

// Both histories survive: the merge commit descends from each, and a real merge
// (not a squash) has exactly the two as parents.
const parents = git(clone, "rev-list", "--parents", "-n", "1", mergeSha).out.split(" ").slice(1);
record(
  "ancestry",
  isAncestor(clone, intoSha, mergeSha) &&
    isAncestor(clone, fromSha, mergeSha) &&
    (report.alreadyMerged || (parents.length === 2 && parents[0] === intoSha && parents[1] === fromSha)),
  { parents },
);

// Downstream only adds files (spec story 91), so against the mirror the merged
// tree has nothing modified, deleted or renamed.
const touched = git(clone, "diff", "--name-status", "--no-renames", fromSha, mergeSha)
  .out.split("\n")
  .filter((line) => line && !line.startsWith("A\t"))
  .map((line) => line.replace("\t", " "));
record("additive-only", touched.length === 0, touched.length === 0 ? undefined : { touched });

// Tooling comes from the merged tree, with this checkout's dependencies.
const modules = join(here, "..", "..", "node_modules");
if (existsSync(modules) && !existsSync(join(clone, "node_modules"))) {
  symlinkSync(modules, join(clone, "node_modules"));
}

const bundle = join(scratch, "bundle");
const built = spawnSync(process.execPath, [join(here, "build-bundle.mjs"), "--root", clone, "--out", bundle], {
  encoding: "utf8",
});
if (!record("bundle-builds", built.status === 0, built.status === 0 ? undefined : built.stderr.trim())) finish();

// T20: each upstream skill in the bundle is exactly what the mirror ships.
const upstreamManifest = git(clone, "show", `${fromSha}:.claude-plugin/plugin.json`);
const differing = [];
for (const entry of upstreamManifest.ok ? JSON.parse(upstreamManifest.out).skills : []) {
  const path = entry.replace(/^\.\//, "");
  const expected = new Map(
    git(clone, "ls-tree", "-r", fromSha, "--", path)
      .out.split("\n")
      .filter(Boolean)
      .map((line) => {
        const [meta, file] = line.split("\t");
        return [file, meta.split(" ")[2]];
      }),
  );
  const actual = new Map();
  if (existsSync(join(bundle, path))) {
    for (const file of readdirSync(join(bundle, path), { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      const full = join(file.parentPath, file.name);
      actual.set(full.slice(bundle.length + 1), git(clone, "hash-object", full).out);
    }
  }
  for (const file of new Set([...expected.keys(), ...actual.keys()])) {
    if (expected.get(file) !== actual.get(file)) differing.push(file);
  }
}
record("upstream-skills-intact", differing.length === 0, differing.length === 0 ? undefined : { differing });

const gates = values["no-gates"] ? [] : values.gate.length > 0 ? values.gate.map((gate) => {
  const at = gate.indexOf("=");
  return at < 1 ? [gate, gate] : [gate.slice(0, at), gate.slice(at + 1)];
}) : DEFAULT_GATES;
for (const [name, command] of gates) {
  const ran = spawnSync("sh", ["-c", command], {
    cwd: clone,
    env: { ...process.env, REHEARSAL_BUNDLE: bundle },
    encoding: "utf8",
    timeout: GATE_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  record(name, ran.status === 0, ran.status === 0 ? undefined : { command, status: ran.status, output: `${ran.stdout}${ran.stderr}`.slice(-2000) });
}

finish();
