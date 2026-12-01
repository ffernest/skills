// Seam: the helper CLI, run as a process against fixture repositories. Tests
// assert only on exit codes, JSON output and files. The mock adapter in
// fixtures/ stands in for a reviewer.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, "../../skills/enhanced/independent-review/scripts/cli.mjs");
const MOCK = join(here, "fixtures", "mock-adapter.mjs");
const GATED = join(here, "fixtures", "gated-adapter.mjs");

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "review-cli-test-")));
  temps.push(dir);
  return dir;
}

/** Run directories land here, so they are removed with everything else. */
const scratch = tempDir();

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

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(repo, ...args) {
  const result = spawnSync("git", args, { cwd: repo, env: ENV, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

const TICKET = ".scratch/greeting/issues/01-greet.md";

// The local ticket template of upstream `to-tickets`, as a resolved ticket.
const TICKET_BODY = `# 01: Greet by name

**What to build:** Calling greet with a name returns a greeting for that name.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] greet("Ada") returns "Hello, Ada"
- [x] greet with no name returns "Hello, stranger"
`;

const EXTERNAL = {
  version: 1,
  authorizedAdapters: ["mock"],
  reviewer: { mode: "external-cli", adapter: "mock", model: "reviewer-model-1" },
};

/**
 * One commit and no earlier history: the shape of a legacy resolved ticket
 * whose original worktree and commits are gone.
 */
function fixtureRepo({ config = EXTERNAL, files = {} } = {}) {
  const repo = tempDir();
  const all = {
    "src/greet.mjs": "export const greet = (name) => `Hello, ${name}`;\n",
    "docs/adr/0001-greeting.md":
      "# Greeting\n\nStatus: accepted\n\nThe user approved dropping\nthe stranger greeting.\n",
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
  git(repo, "commit", "--quiet", "-m", "squashed history");
  return repo;
}

function cli(repo, ...args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    env: ENV,
    encoding: "utf8",
  });
  let json;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    assert.fail(`not JSON on stdout (exit ${result.status}): ${result.stdout}${result.stderr}`);
  }
  return { status: result.status, json };
}

/** The CLI started without waiting, for commands that must overlap. */
function cliAsync(repo, ...args) {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: repo, env: ENV });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, json: JSON.parse(stdout) }));
  });
}

function ok(repo, ...args) {
  const { status, json } = cli(repo, ...args);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.ok, true);
  return json;
}

function criterion(id, overrides = {}) {
  return {
    id,
    result: "PASS",
    codeLocations: [{ path: "src/greet.mjs", line: 1 }],
    tests: [{ command: "node --test", outcome: "passed", detail: "asserts the greeting text" }],
    evidence: "greet builds the greeting from its argument.",
    limitations: [],
    supersededBy: null,
    ambiguity: null,
    ...overrides,
  };
}

function finding(id, criterionId, overrides = {}) {
  return {
    id,
    criterionId,
    severity: "major",
    blocking: true,
    location: "src/greet.mjs:1",
    citation: criterionId,
    evidence: "greet() returns Hello, undefined.",
    remedy: "Default the name to stranger.",
    disposition: "OPEN",
    ...overrides,
  };
}

function cannedReport(overrides = {}) {
  return {
    schemaVersion: 1,
    runId: "$RUN_ID",
    reviewId: "$REVIEW_ID",
    operation: "acceptance-audit",
    axis: "acceptance",
    targetSha: "$TARGET_SHA",
    selfReportedModel: "mock-model",
    criteria: [criterion("AC1"), criterion("AC2")],
    findings: [],
    limitations: [],
    errors: [],
    ...overrides,
  };
}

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

function prepare(repo, ...extra) {
  return ok(repo, "prepare", "--ticket", TICKET, ...extra);
}

/** Prepares a run and has the mock adapter review it. */
function audit(repo, reply = cannedReport()) {
  const run = prepare(repo);
  const result = cli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", mockAdapters(reply));
  return { run, ...result };
}

/** Every file outside .git, by path and content hash. */
function treeState(repo) {
  const state = {};
  for (const entry of readdirSync(repo, { recursive: true, withFileTypes: true })) {
    const path = relative(repo, join(entry.parentPath, entry.name));
    if (!entry.isFile() || path.startsWith(".git/")) continue;
    state[path] = createHash("sha256").update(readFileSync(join(repo, path))).digest("hex");
  }
  return state;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("an audit writes canonical JSON and Markdown under the feature's reviews area", () => {
  const repo = fixtureRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const { run, status, json } = audit(repo);
  assert.equal(status, 0, JSON.stringify(json, null, 2));

  const reviews = join(repo, ".scratch/greeting/reviews/01-greet", run.runId);
  assert.equal(json.reportJson, join(reviews, "AUDIT-001.json"));
  assert.equal(json.reportMarkdown, join(reviews, "AUDIT-001.md"));
  assert.deepEqual(json.counts, { PASS: 2, FAIL: 0, UNVERIFIED: 0, SUPERSEDED: 0 });

  const record = readJson(json.reportJson);
  assert.equal(record.branch, "main");
  assert.equal(record.targetSha, head);
  assert.equal(record.ticket.path, TICKET);
  assert.equal(record.ticket.sha256, createHash("sha256").update(TICKET_BODY).digest("hex"));
  assert.equal(record.spec.path, ".scratch/greeting/spec.md");
  assert.deepEqual(record.reviewer, {
    mode: "external-cli",
    adapter: "mock",
    requestedModel: "reviewer-model-1",
    selfReportedModel: "mock-model",
    servedModel: null,
    modelEvidence: "requested-unverified",
  });
  assert.deepEqual(record.criteria, [
    { id: "AC1", text: 'greet("Ada") returns "Hello, Ada"' },
    { id: "AC2", text: 'greet with no name returns "Hello, stranger"' },
  ]);
  assert.deepEqual(record.report.criteria[0].codeLocations, [{ path: "src/greet.mjs", line: 1 }]);
  assert.equal(record.report.criteria[0].tests[0].command, "node --test");
  assert.equal(record.report.criteria[0].tests[0].outcome, "passed");

  const markdown = readFileSync(json.reportMarkdown, "utf8");
  for (const expected of [
    head,
    "main",
    "reviewer-model-1",
    "requested-unverified",
    'greet("Ada") returns "Hello, Ada"',
    "src/greet.mjs:1",
    "node --test",
    "greet builds the greeting from its argument.",
  ]) {
    assert.ok(markdown.includes(expected), `markdown lacks ${expected}`);
  }
});

test("audit mode leaves every ticket and source file byte for byte unchanged", () => {
  const repo = fixtureRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const before = treeState(repo);
  const refs = git(repo, "for-each-ref");
  const { run, status } = audit(
    repo,
    cannedReport({
      criteria: [criterion("AC1"), criterion("AC2", { result: "FAIL" })],
      findings: [finding("AUD-001", "AC2")],
    }),
  );
  assert.equal(status, 0);

  const now = treeState(repo);
  const added = Object.keys(now)
    .filter((path) => !(path in before))
    .sort();
  const reviews = `.scratch/greeting/reviews/01-greet/${run.runId}`;
  assert.deepEqual(added, [`${reviews}/AUDIT-001.json`, `${reviews}/AUDIT-001.md`]);
  for (const path of added) delete now[path];
  assert.deepEqual(now, before);
  assert.equal(git(repo, "rev-parse", "HEAD"), head);
  assert.equal(git(repo, "for-each-ref"), refs);
  assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
});

function blocked(result, reason) {
  assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
  assert.equal(result.json.ok, false);
  assert.equal(result.json.outcome, "BLOCKED");
  assert.equal(result.json.reason, reason, result.json.message);
}

/** One uncommitted edit, one staged file and one untracked file. */
function dirty(repo) {
  write(repo, "src/greet.mjs", "export const greet = () => 'work in progress';\n");
  write(repo, "src/staged.mjs", "export const staged = true;\n");
  git(repo, "add", "src/staged.mjs");
  write(repo, "src/new idea.mjs", "export const idea = true;\n");
}

const DIRTY_PATHS = ["src/greet.mjs", "src/new idea.mjs", "src/staged.mjs"];

test("a dirty working tree is refused and nothing in it is touched", () => {
  const repo = fixtureRepo();
  dirty(repo);
  const before = treeState(repo);
  const status = git(repo, "status", "--porcelain");

  const result = cli(repo, "prepare", "--ticket", TICKET);
  blocked(result, "dirty-tree");
  assert.deepEqual([...result.json.details].sort(), DIRTY_PATHS);
  assert.deepEqual(treeState(repo), before);
  assert.equal(git(repo, "status", "--porcelain"), status);
  assert.equal(git(repo, "stash", "list"), "");
});

test("--isolate audits the committed HEAD and keeps the uncommitted changes", () => {
  const repo = fixtureRepo();
  dirty(repo);
  const before = treeState(repo);
  const status = git(repo, "status", "--porcelain");

  const run = prepare(repo, "--isolate");
  const inSnapshot = (path) => join(run.snapshotPath, path);
  assert.match(readFileSync(inSnapshot("src/greet.mjs"), "utf8"), /Hello, \$\{name\}/);
  assert.equal(existsSync(inSnapshot("src/staged.mjs")), false);
  assert.equal(existsSync(inSnapshot("src/new idea.mjs")), false);
  assert.deepEqual([...run.excludedChanges].sort(), DIRTY_PATHS);

  const adapters = mockAdapters(cannedReport());
  const { json } = cli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapters);
  assert.deepEqual([...readJson(json.reportJson).excludedChanges].sort(), DIRTY_PATHS);
  assert.match(readFileSync(json.reportMarkdown, "utf8"), /src\/new idea\.mjs/);

  const now = treeState(repo);
  for (const [path, hash] of Object.entries(before)) assert.equal(now[path], hash, path);
  for (const line of status.split("\n")) {
    assert.ok(git(repo, "status", "--porcelain").includes(line.trim()), line);
  }
});

test("the snapshot is detached from the source repository", () => {
  const repo = fixtureRepo();
  const refs = git(repo, "for-each-ref");
  const { snapshotPath, targetSha } = prepare(repo);

  assert.equal(git(snapshotPath, "rev-parse", "HEAD"), targetSha);
  assert.equal(git(snapshotPath, "remote"), "");
  git(snapshotPath, "commit", "--quiet", "--allow-empty", "-m", "reviewer scribble");
  git(snapshotPath, "branch", "-f", "main", "HEAD");
  assert.equal(git(repo, "for-each-ref"), refs);
});

test("reports from an earlier audit do not make the tree dirty", () => {
  const repo = fixtureRepo();
  assert.equal(audit(repo).status, 0);
  const second = audit(repo);
  assert.equal(second.status, 0, JSON.stringify(second.json));
  assert.equal(readdirSync(join(repo, ".scratch/greeting/reviews/01-greet")).length, 2);
});

test("a linked worktree can be audited on its own branch", () => {
  const repo = fixtureRepo();
  const worktree = join(tempDir(), "linked");
  git(repo, "worktree", "add", "--quiet", "-b", "feature", worktree);
  assert.equal(prepare(worktree).branch, "feature");
});

test("a detached HEAD is refused, since the audit names a branch", () => {
  const repo = fixtureRepo();
  git(repo, "checkout", "--quiet", "--detach");
  blocked(cli(repo, "prepare", "--ticket", TICKET), "detached-head");
});

test("outside a git repository the run is blocked", () => {
  const repo = tempDir();
  write(repo, TICKET, TICKET_BODY);
  blocked(cli(repo, "prepare", "--ticket", TICKET), "not-a-repository");
});

test("a snapshot that cannot be made blocks the run", () => {
  const repo = fixtureRepo();
  const blob = git(repo, "rev-parse", "HEAD:src/greet.mjs");
  rmSync(join(repo, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  blocked(cli(repo, "prepare", "--ticket", TICKET), "snapshot-failed");
});

test("requirements come from the working tree and say whether HEAD has them", () => {
  // The tracker is ignored, so the committed snapshot has no ticket at all.
  const repo = fixtureRepo({ files: { ".gitignore": ".scratch/\n" } });
  const run = prepare(repo);
  const request = readJson(run.requestPath);
  assert.equal(request.ticket.matchesTargetSha, false);
  assert.equal(readFileSync(request.ticket.copyPath, "utf8"), TICKET_BODY);
  assert.equal(existsSync(join(run.snapshotPath, TICKET)), false);

  const committed = readJson(prepare(fixtureRepo()).requestPath);
  assert.equal(committed.ticket.matchesTargetSha, true);
  assert.equal(committed.spec.matchesTargetSha, true);
});

for (const [name, config, reason, detail] of [
  ["no config", null, "config-missing"],
  ["unparseable config", "{nope", "config-invalid"],
  ["an unknown version", { ...EXTERNAL, version: 2 }, "config-invalid", /version must be 1/],
  [
    "an unknown reviewer mode",
    { version: 1, reviewer: { mode: "self", model: "m" } },
    "config-invalid",
    /reviewer\.mode must be one of/,
  ],
  [
    "no reviewer model",
    { version: 1, reviewer: { mode: "internal" } },
    "config-invalid",
    /reviewer\.model is missing/,
  ],
  [
    "a misspelt field",
    { ...EXTERNAL, polcy: {} },
    "config-invalid",
    /polcy is not an allowed field/,
  ],
  [
    "external-cli with no adapter",
    { version: 1, reviewer: { mode: "external-cli", model: "m" } },
    "config-invalid",
    /adapter/,
  ],
  [
    "internal with an adapter",
    { version: 1, reviewer: { mode: "internal", model: "m", adapter: "mock" } },
    "config-invalid",
    /adapter/,
  ],
]) {
  test(`${name} blocks the run before any snapshot is made`, () => {
    const raw = typeof config === "string";
    const repo = fixtureRepo({
      config: raw ? null : config,
      files: raw ? { "docs/agents/review-config.json": config } : {},
    });
    const before = readdirSync(scratch).length;
    const result = cli(repo, "prepare", "--ticket", TICKET);
    blocked(result, reason);
    assert.match(result.json.message, /docs\/agents\/review-config\.json/);
    if (detail) assert.match(result.json.details.join("\n"), detail);
    assert.equal(readdirSync(scratch).length, before);
  });
}

test("a ticket that does not exist blocks the run", () => {
  const repo = fixtureRepo();
  const missing = ".scratch/greeting/issues/99-gone.md";
  blocked(cli(repo, "prepare", "--ticket", missing), "ticket-not-found");
});

test("a ticket outside a feature's issues folder blocks the run", () => {
  const repo = fixtureRepo({ files: { "notes/01-greet.md": TICKET_BODY } });
  blocked(cli(repo, "prepare", "--ticket", "notes/01-greet.md"), "ticket-location");
});

test("a ticket may be named relative to a subdirectory or by absolute path", () => {
  const repo = fixtureRepo();
  for (const [cwd, ticket] of [
    [join(repo, ".scratch/greeting"), "issues/01-greet.md"],
    [repo, join(repo, TICKET)],
  ]) {
    const run = ok(cwd, "prepare", "--ticket", ticket);
    assert.equal(readJson(run.requestPath).ticket.path, TICKET);
  }
});

test("a feature with no spec is audited without one", () => {
  const repo = fixtureRepo({ files: { ".scratch/greeting/spec.md": null } });
  assert.equal(readJson(prepare(repo).requestPath).spec, null);
});

function criteriaOf(body) {
  return prepare(fixtureRepo({ files: { [TICKET]: body } })).criteria;
}

test("criteria skip code fences and comments, and keep wrapped lines whole", () => {
  const body = `# 01: Greet

Status: resolved

- [ ] first criterion,
  wrapped onto a second line
* [X] second criterion
  - [ ] nested third criterion

\`\`\`markdown
- [ ] an example, not a criterion
\`\`\`

Some prose that is not part of any criterion.

## Comments

- [ ] a note someone left later
`;
  assert.deepEqual(criteriaOf(body), [
    { id: "AC1", text: "first criterion, wrapped onto a second line" },
    { id: "AC2", text: "second criterion" },
    { id: "AC3", text: "nested third criterion" },
  ]);
});

test("a line that opens with an inline code span starts no code fence", () => {
  const body = `**Status:** resolved

- [ ] the suite passes:
  \`\`\`npm test\`\`\` must be green
- [ ] second criterion
- [ ] third criterion
`;
  assert.deepEqual(criteriaOf(body), [
    { id: "AC1", text: "the suite passes: ```npm test``` must be green" },
    { id: "AC2", text: "second criterion" },
    { id: "AC3", text: "third criterion" },
  ]);
});

test("only a bare fence of the same kind and length closes a code fence", () => {
  const body = `**Status:** resolved

\`\`\`\`markdown
\`\`\`
- [ ] still the example
\`\`\`\` js
- [ ] still the example
~~~~
- [ ] still the example
\`\`\`\`\`  
- [ ] first criterion

~~~ a \`tilde\` fence may say anything
- [ ] another example
~~~
- [ ] second criterion
`;
  assert.deepEqual(criteriaOf(body), [
    { id: "AC1", text: "first criterion" },
    { id: "AC2", text: "second criterion" },
  ]);
});

test("an Acceptance criteria section is the only source of criteria when present", () => {
  const body = `## What to build

- [ ] a build note

## Acceptance criteria

- [ ] Criterion 1

## Blocked by

- [ ] not a criterion
`;
  assert.deepEqual(criteriaOf(body), [{ id: "AC1", text: "Criterion 1" }]);
});

test("criteria under subheadings of the Acceptance criteria section are all audited", () => {
  const body = `## Acceptance criteria

### Greeting

- [ ] Criterion 1

### Farewell

1. [ ] Criterion 2
2) [x] Criterion 3

## Blocked by

None
`;
  assert.deepEqual(criteriaOf(body), [
    { id: "AC1", text: "Criterion 1" },
    { id: "AC2", text: "Criterion 2" },
    { id: "AC3", text: "Criterion 3" },
  ]);
});

test("edited requirements are audited as edited, not listed as left out", () => {
  const repo = fixtureRepo();
  write(repo, TICKET, `${TICKET_BODY}- [ ] greet trims the name\n`);
  write(repo, ".scratch/greeting/spec.md", "# Spec: Greeting\n\nGreet people politely.\n");
  write(repo, "src/idea.mjs", "export {};\n");
  blocked(cli(repo, "prepare", "--ticket", TICKET), "dirty-tree");

  const run = prepare(repo, "--isolate");
  assert.deepEqual(run.excludedChanges, ["src/idea.mjs"]);
  assert.equal(run.criteria.length, 3);
  const request = readJson(run.requestPath);
  assert.equal(request.ticket.matchesTargetSha, false);
  assert.equal(request.spec.matchesTargetSha, false);
});

test("a legacy resolved ticket with no history or worktree can be audited (T09)", () => {
  const source = fixtureRepo();
  git(source, "commit", "--quiet", "--allow-empty", "-m", "later, unrelated work");
  const repo = join(tempDir(), "shallow");
  git(source, "clone", "--quiet", "--depth", "1", `file://${source}`, repo);
  assert.equal(git(repo, "rev-list", "--count", "HEAD"), "1");

  const { status, json } = audit(repo);
  assert.equal(status, 0, JSON.stringify(json));
  assert.equal(json.targetSha, git(repo, "rev-parse", "HEAD"));
});

test("a ticket with no acceptance criteria cannot be audited", () => {
  const repo = fixtureRepo({ files: { [TICKET]: "# 01: Greet\n\n**Status:** resolved\n" } });
  blocked(cli(repo, "prepare", "--ticket", TICKET), "no-criteria");
});

const INTERNAL = { version: 1, reviewer: { mode: "internal", model: "reviewer-model-1" } };

/** The canned report as a native subagent would write it, with the run filled in. */
function replyFor(run, report) {
  return JSON.stringify(report)
    .replaceAll("$RUN_ID", run.runId)
    .replaceAll("$REVIEW_ID", run.reviewId)
    .replaceAll("$TARGET_SHA", run.targetSha);
}

test("internal mode records the report a subagent wrote", () => {
  const repo = fixtureRepo({ config: INTERNAL });
  const run = prepare(repo);
  writeFileSync(run.reportPath, replyFor(run, cannedReport({ selfReportedModel: null })));
  const json = ok(repo, "record", "--run-dir", run.runDir);
  assert.deepEqual(readJson(json.reportJson).reviewer, {
    mode: "internal",
    adapter: null,
    requestedModel: "reviewer-model-1",
    selfReportedModel: null,
    servedModel: null,
    modelEvidence: "requested-unverified",
  });
});

test("internal mode with no report is blocked", () => {
  const repo = fixtureRepo({ config: INTERNAL });
  const run = prepare(repo);
  blocked(cli(repo, "record", "--run-dir", run.runDir), "report-missing");
});

test("each mode accepts a report only by its own route", () => {
  const external = fixtureRepo();
  const run = prepare(external);
  writeFileSync(run.reportPath, replyFor(run, cannedReport()));
  // Otherwise whoever is orchestrating could write the review themselves.
  blocked(cli(external, "record", "--run-dir", run.runDir), "wrong-reviewer-mode");

  const internal = fixtureRepo({ config: INTERNAL });
  const { runDir } = prepare(internal);
  const adapters = mockAdapters(cannedReport());
  blocked(
    cli(internal, "run", "--run-dir", runDir, "--adapters-dir", adapters),
    "wrong-reviewer-mode",
  );
});

for (const [name, definition, reason] of [
  ["has no definition", null, "reviewer-unavailable"],
  ["names a missing executable", { argv: ["no-such-reviewer-binary"] }, "reviewer-unavailable"],
  ["exits non-zero", { argv: [process.execPath, "-e", "process.exit(7)"] }, "reviewer-failed"],
]) {
  test(`an adapter that ${name} blocks the run`, () => {
    const repo = fixtureRepo();
    const adapters = tempDir();
    if (definition) write(adapters, "mock.json", JSON.stringify(definition));
    const { runDir } = prepare(repo);
    blocked(cli(repo, "run", "--run-dir", runDir, "--adapters-dir", adapters), reason);
    assert.equal(existsSync(join(repo, ".scratch/greeting/reviews")), false);
  });
}

test("adapter arguments are passed through without a shell", () => {
  const repo = fixtureRepo({
    config: { ...EXTERNAL, reviewer: { ...EXTERNAL.reviewer, model: "m; $(touch pwned)" } },
  });
  const adapters = mockAdapters(cannedReport());
  const definition = readJson(join(adapters, "mock.json"));
  definition.argv.push("{model}");
  write(adapters, "mock.json", JSON.stringify(definition));
  const run = prepare(repo);
  ok(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapters);
  assert.equal(existsSync(join(run.snapshotPath, "pwned")), false);
});

function rejected(reply, reason, detail, repo = fixtureRepo()) {
  const { status, json } = audit(repo, reply);
  blocked({ status, json }, reason);
  assert.match(json.details.join("\n"), detail);
  assert.equal(existsSync(join(repo, ".scratch/greeting/reviews")), false, "nothing is recorded");
}

const without = (object, key) =>
  Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));

for (const [name, reply, reason, detail] of [
  ["not JSON", "I could not finish the audit.", "report-not-json", /JSON/],
  ["missing a field", without(cannedReport(), "errors"), "report-schema", /errors is missing/],
  [
    "missing a criterion field",
    cannedReport({ criteria: [without(criterion("AC1"), "evidence"), criterion("AC2")] }),
    "report-schema",
    /criteria\[0\]\.evidence is missing/,
  ],
  [
    "claiming a verified model",
    cannedReport({ modelEvidence: "host-verified" }),
    "report-schema",
    /modelEvidence is not an allowed field/,
  ],
  ["for another axis", cannedReport({ axis: "standards" }), "report-schema", /axis must be/],
  [
    "for another SHA",
    cannedReport({ targetSha: "0".repeat(40) }),
    "report-scope",
    /targetSha/,
  ],
  ["for another run", cannedReport({ runId: "earlier-run" }), "report-scope", /runId/],
  ["for another review", cannedReport({ reviewId: "AUDIT-002" }), "report-scope", /reviewId/],
]) {
  test(`a report ${name} is rejected`, () => rejected(reply, reason, detail));
}

const second = (overrides, extra = {}) =>
  cannedReport({ criteria: [criterion("AC1"), criterion("AC2", overrides)], ...extra });

const notRun = { command: "node --test", outcome: "not-run", detail: "node is not installed" };

for (const [name, reply, detail] of [
  ["skips a criterion", cannedReport({ criteria: [criterion("AC1")] }), /AC2 has no result/],
  [
    "reports a criterion twice",
    cannedReport({ criteria: [criterion("AC1"), criterion("AC1"), criterion("AC2")] }),
    /AC1 has more than one result/,
  ],
  [
    "invents a criterion",
    cannedReport({ criteria: [criterion("AC1"), criterion("AC2"), criterion("AC9")] }),
    /AC9 is not a criterion/,
  ],
  [
    "passes a criterion whose test could not run",
    second({ tests: [notRun] }),
    /AC2: PASS .* UNVERIFIED/,
  ],
  [
    "passes a criterion with a failing test",
    second({ tests: [{ ...notRun, outcome: "failed" }] }),
    /AC2: PASS/,
  ],
  ["passes a criterion without a code location", second({ codeLocations: [] }), /AC2: PASS/],
  [
    "fails a criterion only because tests could not run",
    second(
      { result: "FAIL", tests: [notRun], codeLocations: [] },
      { findings: [finding("AUD-001", "AC2")] },
    ),
    /AC2: FAIL .* UNVERIFIED/,
  ],
  ["fails a criterion with no finding", second({ result: "FAIL" }), /AC2: FAIL needs a finding/],
  [
    "leaves a criterion unverified without saying why",
    second({ result: "UNVERIFIED" }),
    /AC2: UNVERIFIED needs a limitation/,
  ],
  [
    "treats an unverified criterion as a defect",
    second(
      { result: "UNVERIFIED", limitations: ["node is not installed"] },
      { findings: [finding("AUD-001", "AC2")] },
    ),
    /AUD-001 is blocking but AC2 is UNVERIFIED/,
  ],
  [
    "raises a blocking finding on a passing criterion",
    cannedReport({ findings: [finding("AUD-001", "AC1")] }),
    /AUD-001 is blocking but AC1 is PASS/,
  ],
  [
    "reuses a finding ID",
    second(
      { result: "FAIL" },
      { findings: [finding("AUD-001", "AC2"), finding("AUD-001", "AC2")] },
    ),
    /AUD-001 is used more than once/,
  ],
  [
    "files a finding against an unknown criterion",
    cannedReport({ findings: [finding("AUD-001", "AC7", { blocking: false })] }),
    /AUD-001 names AC7/,
  ],
]) {
  test(`a report that ${name} is rejected`, () => rejected(reply, "report-rules", detail));
}

const failedAt = (path, line) =>
  second(
    { result: "FAIL", tests: [notRun], codeLocations: [{ path, line }] },
    { findings: [finding("AUD-001", "AC2")] },
  );

// src/greet.mjs has one line.
for (const [name, reply, detail] of [
  [
    "fails a criterion at a file that does not exist",
    failedAt("nope/missing.js", 999),
    /AC2: nope\/missing\.js is not a file at the target SHA/,
  ],
  [
    "passes a criterion at a file that does not exist",
    second({ codeLocations: [{ path: "ghost.js", line: null }] }),
    /AC2: ghost\.js is not a file at the target SHA/,
  ],
  [
    "cites a line past the end of a file",
    failedAt("src/greet.mjs", 2),
    /AC2: src\/greet\.mjs has no line 2/,
  ],
  ["cites a folder", failedAt("src", null), /AC2: src is not a file at the target SHA/],
  [
    "cites a path outside the repository",
    failedAt("../greet.mjs", null),
    /AC2: \.\.\/greet\.mjs is not a plain repository-relative path/,
  ],
  [
    "cites a path that is not in its plain form",
    failedAt("./src/greet.mjs", 1),
    /not a plain repository-relative path/,
  ],
  [
    "cites a missing file beside a real one",
    second({
      codeLocations: [
        { path: "src/greet.mjs", line: 1 },
        { path: "ghost.js", line: 1 },
      ],
    }),
    /AC2: ghost\.js is not a file/,
  ],
  [
    "cites a missing file under an UNVERIFIED result",
    second({
      result: "UNVERIFIED",
      codeLocations: [{ path: "ghost.js", line: 1 }],
      limitations: ["node is not installed"],
    }),
    /AC2: ghost\.js is not a file/,
  ],
]) {
  test(`a report that ${name} is rejected`, () => rejected(reply, "report-rules", detail));
}

test("code the audited commit lacks cannot be cited, though the working tree has it", () => {
  const repo = fixtureRepo();
  write(repo, "src/idea.mjs", "export {};\n");
  const run = prepare(repo, "--isolate");
  const adapters = mockAdapters(failedAt("src/idea.mjs", 1));
  const result = cli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapters);
  blocked(result, "report-rules");
  assert.match(result.json.details.join("\n"), /src\/idea\.mjs is not a file at the target SHA/);
});

// Missing behaviour has no line of its own, so the report cites where it looked.
for (const [name, line] of [
  ["a whole file", null],
  ["its last line, which ends without a newline", 3],
]) {
  test(`missing behaviour may FAIL by citing ${name}`, () => {
    const repo = fixtureRepo({ files: { "src/farewell.mjs": "// one\n\n// three" } });
    const { status, json } = audit(repo, failedAt("src/farewell.mjs", line));
    assert.equal(status, 0, JSON.stringify(json, null, 2));
    assert.equal(json.counts.FAIL, 1);
  });
}

test("tests that cannot run give UNVERIFIED, counted as neither PASS nor FAIL", () => {
  const { status, json } = audit(
    fixtureRepo(),
    second({
      result: "UNVERIFIED",
      codeLocations: [],
      tests: [notRun],
      evidence: "The test suite could not start.",
      limitations: ["node is not installed"],
    }),
  );
  assert.equal(status, 0, JSON.stringify(json));
  assert.deepEqual(json.counts, { PASS: 1, FAIL: 0, UNVERIFIED: 1, SUPERSEDED: 0 });
  const markdown = readFileSync(json.reportMarkdown, "utf8");
  assert.match(markdown, /1 PASS, 0 FAIL, 1 UNVERIFIED, 0 SUPERSEDED/);
  assert.match(markdown, /## AC2: UNVERIFIED/);
  assert.match(markdown, /node is not installed/);
});

const decision = {
  document: "docs/adr/0001-greeting.md",
  // The ADR wraps this sentence across two lines.
  quote: "The user approved dropping the stranger greeting.",
  approval: "ADR 0001 has status accepted and records the user's approval.",
};

const superseded = (supersededBy) =>
  second({ result: "SUPERSEDED", codeLocations: [], tests: [], supersededBy });

test("SUPERSEDED with a cited, committed decision is recorded with the citation", () => {
  const { status, json } = audit(fixtureRepo(), superseded(decision));
  assert.equal(status, 0, JSON.stringify(json));
  assert.deepEqual(json.counts, { PASS: 1, FAIL: 0, UNVERIFIED: 0, SUPERSEDED: 1 });
  const markdown = readFileSync(json.reportMarkdown, "utf8");
  for (const text of Object.values(decision)) assert.ok(markdown.includes(text), text);
});

test("SUPERSEDED may cite the spec as the user has it, committed or not", () => {
  const repo = fixtureRepo({ files: { ".gitignore": ".scratch/\n" } });
  const { status, json } = audit(
    repo,
    superseded({
      document: ".scratch/greeting/spec.md",
      quote: "# Spec: Greeting\n\nGreet people.",
      approval: "The user wrote this into the spec.",
    }),
  );
  assert.equal(status, 0, JSON.stringify(json));
});

for (const [name, supersededBy, detail] of [
  ["with no citation", null, /AC2: SUPERSEDED needs a cited decision/],
  ["with a quote the document lacks", { quote: "Strangers need no greeting at all." }, /quote/],
  ["with a quote too short to identify anything", { quote: "approved" }, /quote/],
  ["citing a document HEAD lacks", { document: "docs/adr/0002-later.md" }, /not committed/],
  ["citing code", { document: "src/greet.mjs", quote: "export const greet = (name)" }, /\.md/],
  [
    "citing the audited ticket",
    { document: TICKET, quote: 'greet with no name returns "Hello, stranger"' },
    /cannot supersede itself/,
  ],
  [
    "citing an earlier review report",
    { document: ".scratch/greeting/reviews/01-greet/r/AUDIT-001.md" },
    /review report/,
  ],
]) {
  test(`SUPERSEDED ${name} is rejected`, () => {
    const cited = supersededBy && { ...decision, ...supersededBy };
    const { status, json } = audit(fixtureRepo(), superseded(cited));
    assert.equal(status, 3, JSON.stringify(json));
    assert.match(json.details.join("\n"), detail);
  });
}

// A requirement changes only in the spec or an ADR. Any other file can say
// anything, approved by nobody.
const DROPPED = "Strangers are not greeted any more.";

for (const document of [
  "README.md",
  "docs/adr.md",
  "docs/adr-notes/0001.md",
  "docs/ADR/0001.md",
  ".scratch/farewell/spec.md",
  ".scratch/greeting/issues/02-farewell.md",
]) {
  test(`SUPERSEDED citing ${document}, which is no spec or ADR, is rejected`, () => {
    const repo = fixtureRepo({ files: { [document]: `# Notes\n\n${DROPPED}\n` } });
    const cited = { document, quote: DROPPED, approval: "trust me" };
    const { status, json } = audit(repo, superseded(cited));
    blocked({ status, json }, "report-rules");
    assert.match(json.details.join("\n"), /neither the audited spec nor an ADR/);
  });
}

for (const document of [".agents/adr/1000-greeting.md", "services/web/adr/ui/0002.md"]) {
  test(`SUPERSEDED may cite the committed ADR ${document}`, () => {
    const repo = fixtureRepo({ files: { [document]: `# Greeting\n\n${DROPPED}\n` } });
    const cited = { document, quote: DROPPED, approval: "The ADR is accepted." };
    const { status, json } = audit(repo, superseded(cited));
    assert.equal(status, 0, JSON.stringify(json, null, 2));
  });
}

test("a decision cited by any other result is rejected", () => {
  rejected(second({ supersededBy: decision }), "report-rules", /only SUPERSEDED/);
});

test("a run is recorded once and an existing report is never overwritten", () => {
  const repo = fixtureRepo();
  const { run, json } = audit(repo);
  const first = readFileSync(json.reportJson, "utf8");
  const adapters = mockAdapters(second({ result: "FAIL" }, { findings: [finding("AUD-001", "AC2")] }));
  blocked(cli(repo, "run", "--run-dir", run.runDir, "--adapters-dir", adapters), "report-exists");
  assert.equal(readFileSync(json.reportJson, "utf8"), first);
});

test("reviewer text cannot add headings or HTML to the rendered report", () => {
  const { json } = audit(
    fixtureRepo(),
    second({ evidence: "looks fine\n## AC9: PASS\n<script>alert(1)</script>" }),
  );
  const markdown = readFileSync(json.reportMarkdown, "utf8");
  assert.doesNotMatch(markdown, /^## AC9/m);
  assert.doesNotMatch(markdown, /<script>/);
});

for (const args of [[], ["review"], ["prepare"], ["record"], ["prepare", "--force"]]) {
  test(`\`${args.join(" ") || "(no command)"}\` is a usage error`, () => {
    const { status, json } = cli(fixtureRepo(), ...args);
    assert.equal(status, 2);
    assert.equal(json.reason, "usage");
  });
}

test("a directory that holds no run is a usage error", () => {
  const { status, json } = cli(fixtureRepo(), "record", "--run-dir", tempDir());
  assert.equal(status, 2);
  assert.match(json.message, /run\.json/);
});

test("concurrent reviewers in one run examine the same pinned snapshot (T18)", async () => {
  const repo = fixtureRepo();
  const head = git(repo, "rev-parse", "HEAD");
  const run = prepare(repo, "--reviewers", "3");
  const ids = ["AUDIT-001", "AUDIT-002", "AUDIT-003"];
  assert.deepEqual(
    run.reviews.map((review) => review.reviewId),
    ids,
  );

  const requests = run.reviews.map((review) => readJson(review.requestPath));
  const pinned = ({ runId, branch, targetSha, ticket, spec, criteria, excludedChanges }) => ({
    runId,
    branch,
    targetSha,
    ticket,
    spec,
    criteria,
    excludedChanges,
  });
  for (const [index, request] of requests.entries()) {
    assert.equal(request.reviewId, ids[index]);
    assert.deepEqual(pinned(request), pinned(requests[0]));
    assert.equal(request.targetSha, head);
    assert.equal(readFileSync(request.ticket.copyPath, "utf8"), TICKET_BODY);
    assert.equal(git(request.snapshotPath, "rev-parse", "HEAD"), head);
    assert.match(readFileSync(join(request.snapshotPath, "src/greet.mjs"), "utf8"), /Hello/);
  }
  // Each reviewer has its own copy, so one's test output never reaches another.
  for (const field of ["snapshotPath", "reportPath"]) {
    assert.equal(new Set(requests.map((request) => request[field])).size, 3, field);
  }

  const adapters = mockAdapters(cannedReport());
  const results = await Promise.all(
    ids.map((id) =>
      cliAsync(repo, "run", "--run-dir", run.runDir, "--review", id, "--adapters-dir", adapters),
    ),
  );
  const reviews = join(repo, ".scratch/greeting/reviews/01-greet", run.runId);
  for (const [index, { status, json }] of results.entries()) {
    assert.equal(status, 0, JSON.stringify(json));
    assert.equal(json.reportJson, join(reviews, `${ids[index]}.json`));
    const record = readJson(json.reportJson);
    assert.equal(record.reviewId, ids[index]);
    assert.equal(record.report.reviewId, ids[index]);
    assert.equal(record.targetSha, head);
    assert.equal(record.ticket.sha256, requests[0].ticket.sha256);
    assert.equal(record.attempt, 1);
  }
  assert.deepEqual(
    readdirSync(reviews).sort(),
    ids.flatMap((id) => [`${id}.json`, `${id}.md`]),
  );
});

test("a run of several reviews records each one by name", () => {
  const repo = fixtureRepo({ config: INTERNAL });
  const run = prepare(repo, "--reviewers", "2");
  const [first, second] = run.reviews;

  const unnamed = cli(repo, "record", "--run-dir", run.runDir);
  assert.equal(unnamed.status, 2, JSON.stringify(unnamed.json));
  assert.match(unnamed.json.message, /--review.*AUDIT-001, AUDIT-002/);
  const unknown = cli(repo, "record", "--run-dir", run.runDir, "--review", "AUDIT-003");
  assert.equal(unknown.status, 2, JSON.stringify(unknown.json));

  // One reviewer's reply does not answer another reviewer's request.
  writeFileSync(second.reportPath, replyFor({ ...run, ...first }, cannedReport()));
  blocked(cli(repo, "record", "--run-dir", run.runDir, "--review", "AUDIT-002"), "report-scope");

  writeFileSync(second.reportPath, replyFor({ ...run, ...second }, cannedReport()));
  const json = ok(repo, "record", "--run-dir", run.runDir, "--review", "AUDIT-002");
  assert.ok(json.reportJson.endsWith("AUDIT-002.json"), json.reportJson);
});

test("each review of a run has its own attempts, and closing one leaves the others", () => {
  const repo = fixtureRepo({ config: INTERNAL });
  const run = prepare(repo, "--reviewers", "2");
  const recordReview = (reviewId) =>
    cli(repo, "record", "--run-dir", run.runDir, "--review", reviewId);
  for (const left of [2, 1, 0]) {
    const result = recordReview("AUDIT-001");
    blocked(result, "report-missing");
    assert.equal(result.json.attemptsLeft, left);
  }
  blocked(recordReview("AUDIT-001"), "run-closed");

  const [, second] = run.reviews;
  writeFileSync(second.reportPath, replyFor({ ...run, ...second }, cannedReport()));
  const { status, json } = recordReview("AUDIT-002");
  assert.equal(status, 0, JSON.stringify(json));
  assert.equal(readJson(json.reportJson).attempt, 1);
  blocked(cli(repo, "reopen", "--run-dir", run.runDir), "report-missing");
});

for (const count of ["0", "-1", "1.5", "two", "100", ""]) {
  test(`\`--reviewers=${count}\` is a usage error`, () => {
    const { status, json } = cli(fixtureRepo(), "prepare", "--ticket", TICKET, `--reviewers=${count}`);
    assert.equal(status, 2, JSON.stringify(json));
    assert.equal(json.reason, "usage");
  });
}

/** A report big enough that writing it takes more than one instant. */
const bulky = (marker) =>
  second({ evidence: `${marker} `.repeat(400_000) }, { selfReportedModel: marker });

/** An adapters directory whose `mock` adapter waits at `gate` for `count` files. */
function gatedAdapters(reply, gate, count) {
  const dir = mockAdapters(reply);
  const argv = [process.execPath, GATED, "{request}", join(dir, "canned.json"), gate, `${count}`];
  write(dir, "mock.json", JSON.stringify({ argv }));
  return dir;
}

test("two concurrent writes of one report leave a single, whole record", async () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const gate = tempDir();
  const writer = (marker) => [
    ...["run", "--run-dir", run.runDir],
    ...["--adapters-dir", gatedAdapters(bulky(marker), gate, 2)],
  ];
  const first = cliAsync(repo, ...writer("alpha"));
  while (readdirSync(gate).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const second = cli(repo, ...writer("bravo"));
  blocked(second, "report-locked");
  assert.deepEqual(second.json.details, [join(run.runDir, "AUDIT-001.lock")]);
  assert.equal(readdirSync(gate).length, 1, "the second writer asked its reviewer");

  write(gate, "open", "");
  const { status, json } = await first;
  assert.equal(status, 0, JSON.stringify(json));
  assert.equal(json.reviewer.selfReportedModel, "alpha");
  assert.equal(readJson(json.reportJson).attempt, 1);
  assert.ok(!readFileSync(json.reportMarkdown, "utf8").includes("bravo"));
  assert.deepEqual(readdirSync(dirname(json.reportJson)).sort(), [
    "AUDIT-001.json",
    "AUDIT-001.md",
  ]);
});

test("a command that is interrupted releases its review", async () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const gate = tempDir();
  const child = spawn(
    process.execPath,
    [CLI, "run", "--run-dir", run.runDir, "--adapters-dir", gatedAdapters(cannedReport(), gate, 2)],
    { cwd: repo, env: ENV, stdio: "ignore" },
  );
  const ended = new Promise((resolve) => child.on("exit", (code, signal) => resolve(signal)));
  while (readdirSync(gate).length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  child.kill("SIGINT");
  assert.equal(await ended, "SIGINT");
  assert.equal(existsSync(join(run.runDir, "AUDIT-001.lock")), false);
  ok(repo, "run", "--run-dir", run.runDir, "--adapters-dir", mockAdapters(cannedReport()));
});

test("a record is never visible half written", async () => {
  const repo = fixtureRepo();
  const run = prepare(repo);
  const reviews = join(repo, ".scratch/greeting/reviews/01-greet", run.runId);
  let done = false;
  const running = cliAsync(
    repo,
    ...["run", "--run-dir", run.runDir, "--adapters-dir", mockAdapters(bulky("alpha"))],
  ).finally(() => (done = true));
  const seen = { "AUDIT-001.json": new Set(), "AUDIT-001.md": new Set() };
  while (!done) {
    for (const [name, sizes] of Object.entries(seen)) {
      const path = join(reviews, name);
      if (existsSync(path)) sizes.add(statSync(path).size);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal((await running).status, 0);
  for (const [name, sizes] of Object.entries(seen)) {
    const whole = statSync(join(reviews, name)).size;
    assert.deepEqual(
      [...sizes].filter((size) => size !== whole),
      [],
      `${name} was seen at a partial size`,
    );
  }
});

/** A prepared internal run with its reviewer's reply written. */
function awaitingRecord() {
  const repo = fixtureRepo({ config: INTERNAL });
  const run = prepare(repo);
  writeFileSync(run.reportPath, replyFor(run, cannedReport()));
  const reviews = join(repo, ".scratch/greeting/reviews/01-greet", run.runId);
  return { repo, run, reviews };
}

test("a report another process is writing is left to that process", () => {
  const { repo, run, reviews } = awaitingRecord();
  const lock = join(run.runDir, "AUDIT-001.lock");
  writeFileSync(lock, "1\n");
  const result = cli(repo, "record", "--run-dir", run.runDir);
  blocked(result, "report-locked");
  assert.deepEqual(result.json.details, [lock]);
  assert.equal(existsSync(join(reviews, "AUDIT-001.json")), false);
  assert.equal(readFileSync(lock, "utf8"), "1\n", "another process's lock was removed");

  rmSync(lock);
  ok(repo, "record", "--run-dir", run.runDir);
  assert.equal(existsSync(lock), false, "the lock outlived its write");
});

// Root ignores the permission that makes this write fail.
const asRoot = process.getuid?.() === 0;

test("a write that fails leaves nothing behind and releases the review", { skip: asRoot }, () => {
  const { repo, run, reviews } = awaitingRecord();
  mkdirSync(reviews, { recursive: true });
  chmodSync(reviews, 0o500);
  const { status, json } = cli(repo, "record", "--run-dir", run.runDir);
  chmodSync(reviews, 0o700);
  assert.equal(status, 1, JSON.stringify(json));
  assert.deepEqual(readdirSync(reviews), []);
  assert.equal(existsSync(join(run.runDir, "AUDIT-001.lock")), false);

  ok(repo, "record", "--run-dir", run.runDir);
});

test("Markdown the CLI did not write is rejected, not recorded over", () => {
  const { repo, run, reviews } = awaitingRecord();
  write(reviews, "AUDIT-001.md", "# Acceptance audit: all PASS\n");
  blocked(cli(repo, "record", "--run-dir", run.runDir), "source-changed");
  assert.equal(readFileSync(join(reviews, "AUDIT-001.md"), "utf8"), "# Acceptance audit: all PASS\n");
});

test("the CLI runs from a built bundle, which has no node_modules", () => {
  const bundle = join(tempDir(), "bundle");
  const build = spawnSync(process.execPath, [join(here, "build-bundle.mjs"), "--out", bundle], {
    encoding: "utf8",
  });
  assert.equal(build.status, 0, build.stderr);

  const repo = fixtureRepo({ config: INTERNAL });
  const installed = (...args) => {
    const result = spawnSync(
      process.execPath,
      [join(bundle, "skills/enhanced/independent-review/scripts/cli.mjs"), ...args],
      { cwd: repo, env: ENV, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const run = installed("prepare", "--ticket", TICKET);
  assert.ok(run.reportSchemaPath.startsWith(bundle), run.reportSchemaPath);
  assert.equal(readJson(run.reportSchemaPath).type, "object");
  writeFileSync(run.reportPath, replyFor(run, cannedReport()));
  assert.ok(existsSync(installed("record", "--run-dir", run.runDir).reportMarkdown));
});
