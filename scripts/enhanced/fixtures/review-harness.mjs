// Fixture repositories and a CLI driver for the helper CLI tests.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "../../../skills/enhanced/independent-review/scripts/cli.mjs");
export const MOCK = join(here, "mock-adapter.mjs");

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

export function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "review-failure-test-")));
  temps.push(dir);
  return dir;
}

/** Run directories land here, so they are removed with everything else. */
export const scratch = tempDir();

const ENV = {
  PATH: process.env.PATH,
  HOME: scratch,
  TMPDIR: scratch,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

export function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export const read = (root, path) => readFileSync(join(root, path), "utf8");
export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

export function git(repo, ...args) {
  const result = spawnSync("git", args, { cwd: repo, env: ENV, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export const TICKET = ".scratch/greeting/issues/01-greet.md";
export const SOURCE = "export const greet = (name) => `Hello, ${name}`;\n";

const TICKET_BODY = `# 01: Greet by name

**Status:** resolved

- [x] greet("Ada") returns "Hello, Ada"
`;

export const external = (reviewer = {}) => ({
  version: 1,
  authorizedAdapters: ["mock"],
  reviewer: { mode: "external-cli", adapter: "mock", model: "reviewer-model-1", ...reviewer },
});

export const internal = (reviewer = {}) => ({
  version: 1,
  reviewer: { mode: "internal", model: "reviewer-model-1", ...reviewer },
});

/** One commit of a small project. A `config` or a file that is null is left out. */
export function fixtureRepo({ config = external(), files = {}, message = "fixture" } = {}) {
  const repo = tempDir();
  const all = {
    "src/greet.mjs": SOURCE,
    ".gitignore": "node_modules/\ncoverage/\n",
    ".scratch/greeting/spec.md": "# Spec: Greeting\n\nGreet people.\n",
    [TICKET]: TICKET_BODY,
    "docs/agents/review-config.json": config && `${JSON.stringify(config, null, 2)}\n`,
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    if (content !== null) write(repo, path, content);
  }
  git(repo, "init", "--quiet", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", message);
  return repo;
}

export const cli = (repo, ...args) => cliAt(CLI, repo, ...args);

/** The CLI, or the copy at `path`, with some environment variables changed. */
export const cliWith = (env, repo, ...args) => cliAtWith(CLI, env, repo, ...args);

export const cliAtWith = (path, env, repo, ...args) => runCli(path, { ...ENV, ...env }, repo, args);

/** Runs the CLI at `path`, such as the copy in a built bundle. */
export const cliAt = (path, repo, ...args) => runCli(path, ENV, repo, args);

function runCli(path, env, repo, args) {
  const result = spawnSync(process.execPath, [path, ...args], {
    cwd: repo,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    assert.fail(`not JSON on stdout (exit ${result.status}): ${result.stdout}${result.stderr}`);
  }
  return { status: result.status, json };
}

/** A CLI call that must succeed. */
export function ok(repo, ...args) {
  const { status, json } = cli(repo, ...args);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.ok, true);
  return json;
}

/** The CLI started without waiting, for commands that must overlap. */
export function cliAsync(repo, ...args) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: repo, env: ENV });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, json: JSON.parse(stdout) }));
  });
}

/** The CLI started but not waited for, so a test can signal it. */
export const startCli = (repo, ...args) =>
  spawn(process.execPath, [CLI, ...args], { cwd: repo, env: ENV, stdio: "ignore" });

export function prepare(repo, ...extra) {
  const { status, json } = cli(repo, "prepare", "--ticket", TICKET, ...extra);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  return json;
}

export function report(overrides = {}) {
  return {
    schemaVersion: 1,
    runId: "$RUN_ID",
    reviewId: "$REVIEW_ID",
    operation: "acceptance-audit",
    axis: "acceptance",
    targetSha: "$TARGET_SHA",
    selfReportedModel: "mock-model",
    criteria: [
      {
        id: "AC1",
        result: "PASS",
        codeLocations: [{ path: "src/greet.mjs", line: 1 }],
        tests: [{ command: "node --test", outcome: "passed", detail: "asserts the text" }],
        evidence: "greet builds the greeting from its argument.",
        limitations: [],
        supersededBy: null,
        ambiguity: null,
      },
    ],
    findings: [],
    limitations: [],
    errors: [],
    ...overrides,
  };
}

/** A report as a native subagent would write it, with the run filled in. */
export function replyFor(run, reply = report()) {
  return JSON.stringify(reply)
    .replaceAll("$RUN_ID", run.runId)
    .replaceAll("$REVIEW_ID", run.reviewId)
    .replaceAll("$TARGET_SHA", run.targetSha)
    .replaceAll("$BASE_SHA", run.baseSha ?? "");
}

/** A change review report for one axis ("standards" or "spec"), with no findings. */
export function changeReport(axis, overrides = {}) {
  return {
    schemaVersion: 1,
    runId: "$RUN_ID",
    reviewId: "$REVIEW_ID",
    operation: "change-review",
    axis,
    targetSha: "$TARGET_SHA",
    baseSha: "$BASE_SHA",
    selfReportedModel: "mock-model",
    consulted: [],
    findings: [],
    limitations: [],
    errors: [],
    ...overrides,
  };
}

/**
 * An adapters directory whose `mock` adapter follows `steps`, one per attempt,
 * repeating the last. mock-adapter.mjs says what a step may do. `calls()`
 * counts how often the adapter ran.
 */
export function scriptedAdapter(...steps) {
  const dir = tempDir();
  const log = join(dir, "calls.log");
  write(dir, "plan.json", JSON.stringify({ log, steps }));
  write(
    dir,
    "mock.json",
    JSON.stringify({
      argv: [process.execPath, MOCK, "{request}", join(dir, "plan.json"), "{model}"],
    }),
  );
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0);
  return { dir, calls };
}

export const runWith = (repo, run, adapter) =>
  cli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapter.dir);

export function blocked({ status, json }, reason) {
  assert.equal(status, 3, JSON.stringify(json, null, 2));
  assert.equal(json.ok, false);
  assert.equal(json.outcome, "BLOCKED");
  assert.equal(json.reason, reason, JSON.stringify(json, null, 2));
}

/** Every review record file in the repository. */
export function recorded(repo) {
  const reviews = join(repo, ".scratch/greeting/reviews");
  if (!existsSync(reviews)) return [];
  return readdirSync(reviews, { recursive: true })
    .filter((path) => /\.(json|md)$/.test(path))
    .sort();
}

/** One recorded audit of the checked-out HEAD. `build` gets the request. */
export function audit(repo, build = () => report()) {
  const run = ok(repo, "prepare", "--ticket", TICKET);
  const request = readJson(run.requestPath);
  writeFileSync(run.reportPath, replyFor(run, build(request)));
  ok(repo, "record", "--run-dir", run.runDir);
  return { ...run, request };
}

export function commit(repo, message, files = { "src/greet.mjs": `export const greet = () => "${message}";\n` }) {
  for (const [path, text] of Object.entries(files)) write(repo, path, text);
  // By name: the reports and the ledger are not part of anyone's commit here.
  git(repo, "add", "--", ...Object.keys(files));
  git(repo, "commit", "--quiet", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/** A change review of everything since `base`, both axes clean, recorded. */
export function changeReview(repo, base) {
  const run = ok(repo, "prepare-change", "--ticket", TICKET, "--base", base, "--cumulative");
  for (const review of run.reviews) {
    const clean = changeReport(review.axis);
    writeFileSync(review.reportPath, replyFor({ ...run, ...review }, clean));
    ok(repo, "record", "--run-dir", run.runDir, "--review", review.reviewId);
  }
  return run;
}
