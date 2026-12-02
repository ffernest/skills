// Seam: the helper CLI, run as a process with the shipped claude-p adapter. A
// fake `claude` executable stands in for the real one.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { envelope, fakeClaude } from "./fixtures/fake-claude.mjs";
import {
  TICKET,
  blocked,
  changeReport,
  cli,
  fixtureRepo,
  git,
  internal,
  prepare,
  readJson,
  recorded,
  replyFor,
  report,
  runWith,
  scriptedAdapter,
  tempDir,
  write,
} from "./fixtures/review-harness.mjs";

const MODEL = "claude-haiku-5-5";

const CONFIG = "docs/agents/review-config.json";

/** A claude-p config. `authorizedAdapters: null` leaves the list out. */
const claudeConfig = ({
  model = MODEL,
  authorizedAdapters = ["claude-p"],
  ...reviewer
} = {}) => ({
  version: 1,
  ...(authorizedAdapters && { authorizedAdapters }),
  reviewer: { mode: "external-cli", adapter: "claude-p", model, ...reviewer },
});

/** A repository set up for claude-p, a prepared run and its reviewer's report. */
function claudeRun(options) {
  const repo = fixtureRepo({ config: claudeConfig(options) });
  const prepared = prepare(repo);
  return { repo, prepared, reply: JSON.parse(replyFor(prepared, report())) };
}

test("an audit through claude -p is recorded with no handoff (T02), with the served model (T01)", () => {
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, reply) });

  const { status, json } = claude.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(claude.calls().length, 1);

  const record = readJson(json.reportJson);
  assert.deepEqual(record.report, reply);
  assert.deepEqual(record.reviewer, {
    mode: "external-cli",
    adapter: "claude-p",
    requestedModel: MODEL,
    selfReportedModel: "mock-model",
    servedModel: MODEL,
    modelEvidence: "host-verified",
  });
  const markdown = readFileSync(json.reportMarkdown, "utf8");
  assert.match(markdown, /- Served model: claude-haiku-5-5 \(from the host's usage data\)/);
  assert.match(markdown, /- Model evidence: host-verified/);
});

/** The one call made for a successful audit. */
function oneCall() {
  const run = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, run.reply) });
  assert.equal(claude.run(run.repo, run.prepared).status, 0);
  const [call] = claude.calls();
  return { ...call, prepared: run.prepared };
}

/** The value that follows `flag`. */
function valueOf(args, flag) {
  assert.equal(args.filter((arg) => arg === flag).length, 1, `${flag} is passed once`);
  return args[args.indexOf(flag) + 1];
}

test("claude may run commands, is denied the file-editing tools and subagents, and reads with its own tools", () => {
  const { args } = oneCall();
  assert.equal(valueOf(args, "--disallowedTools"), "Edit Write NotebookEdit Agent");
  // dontAsk denies a tool nothing allows, so the shell is allowed by name.
  assert.equal(valueOf(args, "--allowedTools"), "Bash");
  assert.equal(valueOf(args, "--tools"), "Read,Grep,Glob,Bash");
  assert.equal(valueOf(args, "--permission-mode"), "dontAsk");
  // No MCP server, and nothing the reviewed repository's settings allow or hook.
  assert.ok(args.includes("--strict-mcp-config"));
  assert.ok(!args.includes("--mcp-config"));
  assert.equal(valueOf(args, "--setting-sources"), "user");
  const loosening = /^--(dangerously-skip-permissions|allow-dangerously-skip-permissions)$/i;
  assert.deepEqual(args.filter((arg) => loosening.test(arg)), []);
});

test("a change review through claude -p gets the change schema and instructions, per axis", () => {
  const repo = fixtureRepo({ config: claudeConfig() });
  const base = git(repo, "rev-parse", "HEAD");
  write(repo, "src/greet.mjs", "export const greet = () => 'Hi';\n");
  git(repo, "commit", "--quiet", "-am", "change greet");
  const { json: run } = cli(repo, "prepare-change", "--ticket", TICKET, "--base", base);
  const reply = JSON.parse(replyFor({ ...run, ...run.reviews[1] }, changeReport("spec")));
  const claude = fakeClaude({ stdout: envelope(MODEL, reply) });

  const { status, json } = claude.run(repo, run, "CHANGE-SPEC");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  const [{ args }] = claude.calls();
  const schema = JSON.parse(valueOf(args, "--json-schema"));
  assert.equal(schema.properties.operation.const, "change-review");
  assert.ok(args[1].includes("A change review asks whether the diff"));
  assert.equal(readJson(json.reportJson).axis, "spec");
});

test("claude runs non-interactively on the full model ID, in the snapshot, saving no session", () => {
  const { args, cwd, prepared } = oneCall();
  // The prompt follows -p, where no flag that takes a list can swallow it.
  assert.equal(args[0], "-p");
  assert.equal(valueOf(args, "--model"), MODEL);
  assert.equal(valueOf(args, "--output-format"), "json");
  assert.ok(args.includes("--no-session-persistence"));
  assert.equal(cwd, prepared.snapshotPath);
});

test("claude gets the report schema, the audit instructions, the request and its documents", () => {
  const { args, prepared } = oneCall();

  const schema = JSON.parse(valueOf(args, "--json-schema"));
  assert.equal(schema.title, "Acceptance audit report, as the reviewer returns it");
  assert.equal(schema.properties.operation.const, "acceptance-audit");
  assert.equal(schema.$schema, undefined);

  const prompt = args[1];
  assert.match(prompt, /^You are the independent reviewer\./);
  const instructions = readFileSync(readJson(prepared.requestPath).instructionsPath, "utf8");
  assert.ok(instructions.includes("An audit asks what the code does **now**"));
  assert.ok(prompt.includes(instructions.trim()), "the audit instructions, whole");
  const request = JSON.parse(prompt.match(/<request>\n(.*)\n<\/request>/s)[1]);
  assert.deepEqual(request, readJson(prepared.requestPath));

  // Beyond the snapshot, it may read the requirement copies and nothing else.
  assert.equal(valueOf(args, "--add-dir"), dirname(request.ticket.copyPath));
  assert.equal(basename(dirname(request.ticket.copyPath)), "requirements");
});

test("the prompt tells claude it has a shell in its snapshot, not that it cannot run commands", () => {
  const { args } = oneCall();
  const [preamble] = args[1].split("<instructions>");
  assert.match(preamble, /a shell/);
  assert.doesNotMatch(preamble, /cannot run/);
});

test("a test run that writes only where git ignores is not a source change", () => {
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({
    stdout: envelope(MODEL, reply),
    writes: { "coverage/lcov.info": "x", "node_modules/.cache/dep.json": "{}" },
  });
  const { status, json } = claude.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
});

test("a shell that edits a tracked file in the snapshot gets its report rejected", () => {
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({
    stdout: envelope(MODEL, reply),
    writes: { "src/greet.mjs": "export const greet = () => 'edited';\n" },
  });
  blocked(claude.run(repo, prepared), "source-changed");
});

test("a shell that adds a file git does not ignore gets its report rejected", () => {
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, reply), writes: { "notes.txt": "x" } });
  blocked(claude.run(repo, prepared), "source-changed");
});

// A full ID names one model. An alias lets the host choose, and in plan mode
// `haiku` was seen to run a Sonnet.
for (const alias of [
  "haiku",
  "sonnet",
  "opus",
  "fable",
  "opusplan",
  "default",
  "sonnet[1m]",
  "claude-haiku",
  "claude-sonnet-latest",
  "claude-3-5-sonnet-latest",
  "claude-haiku-4-5[1m]",
  "claude-haiku-4-5 ",
]) {
  test(`the model alias ${JSON.stringify(alias)} is refused in config`, () => {
    const repo = fixtureRepo({ config: claudeConfig({ model: alias }) });
    const result = cli(repo, "prepare", "--ticket", TICKET);
    blocked(result, "config-invalid");
    assert.match(result.json.details.join("\n"), /full model ID/);
  });
}

for (const model of ["claude-sonnet-5-5", "claude-haiku-4-5", "claude-haiku-4-5-20251001"]) {
  test(`the full model ID ${model} is accepted`, () => {
    prepare(fixtureRepo({ config: claudeConfig({ model }) }));
  });
}

test("a model its adapter does not accept is refused before the adapter runs", () => {
  // prepare knows only the shipped adapters, so run checks the one it loads.
  const repo = fixtureRepo();
  const prepared = prepare(repo);
  const mock = scriptedAdapter({ reply: report() });
  const definition = readJson(join(mock.dir, "mock.json"));
  write(mock.dir, "mock.json", JSON.stringify({ ...definition, modelPattern: "^other-model$" }));

  blocked(runWith(repo, prepared, mock), "config-invalid");
  assert.equal(mock.calls(), 0);
});

for (const [name, authorizedAdapters] of [
  ["no list of authorised adapters", null],
  ["an empty list", []],
  ["only another adapter authorised", ["codex-exec"]],
]) {
  test(`a config with ${name} sends no code to claude`, () => {
    const repo = fixtureRepo({ config: claudeConfig({ authorizedAdapters }) });
    const result = cli(repo, "prepare", "--ticket", TICKET);
    blocked(result, "adapter-not-authorized");
    assert.match(result.json.message, /authorizedAdapters/);
    assert.deepEqual(recorded(repo), []);
  });
}

test("authorisation withdrawn after prepare still keeps the code from claude", () => {
  // An ignored config can change without the source-changed check noticing.
  const repo = fixtureRepo({
    config: claudeConfig(),
    files: { ".gitignore": "docs/agents/review-config.json\n" },
  });
  const prepared = prepare(repo);
  write(repo, CONFIG, JSON.stringify(claudeConfig({ authorizedAdapters: [] })));
  const reply = JSON.parse(replyFor(prepared, report()));
  const claude = fakeClaude({ stdout: envelope(MODEL, reply) });

  blocked(claude.run(repo, prepared), "adapter-not-authorized");
  assert.equal(claude.calls().length, 0);
});

test("an internal reviewer needs no authorised adapter", () => {
  prepare(fixtureRepo({ config: internal() }));
});

test("a reviewer that runs past the time limit is stopped and BLOCKED", () => {
  const repo = fixtureRepo({ config: claudeConfig({ timeoutSeconds: 1 }) });
  const claude = fakeClaude({ hang: true });

  const result = claude.run(repo, prepare(repo));
  blocked(result, "reviewer-timeout");
  assert.equal(claude.calls().length, 3);
});

function builtBundle() {
  const bundle = join(tempDir(), "bundle");
  const script = fileURLToPath(new URL("build-bundle.mjs", import.meta.url));
  const build = spawnSync(process.execPath, [script, "--out", bundle], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  return bundle;
}

const BUNDLED_CLI = "skills/enhanced/independent-review/scripts/cli.mjs";

test("an installed bundle, with no node_modules, audits through claude -p", () => {
  const bundle = builtBundle();
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, reply), cliPath: join(bundle, BUNDLED_CLI) });

  const { status, json } = claude.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.ok(claude.calls()[0].args[1].includes("An audit asks what the code does **now**"));
});

test("the CLI reads nothing from another skill's folder", () => {
  const bundle = builtBundle();
  rmSync(join(bundle, "skills/enhanced/acceptance-audit"), { recursive: true });
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, reply), cliPath: join(bundle, BUNDLED_CLI) });

  const { status, json } = claude.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
});

test("an install without the audit instructions is BLOCKED before claude runs", () => {
  const bundle = builtBundle();
  rmSync(join(bundle, "skills/enhanced/independent-review/audit-instructions.md"));
  const { repo, prepared, reply } = claudeRun();
  const claude = fakeClaude({ stdout: envelope(MODEL, reply), cliPath: join(bundle, BUNDLED_CLI) });

  const result = claude.run(repo, prepared);
  blocked(result, "reviewer-unavailable");
  assert.match(result.json.details.join("\n"), /audit instructions/);
  assert.equal(claude.calls().length, 0);
});

const reasons = (json) => json.attempts.map((attempt) => attempt.reason);

const usage = (...models) => ({ modelUsage: Object.fromEntries(models.map((m) => [m, {}])) });

for (const [name, served] of [
  ["another model served it", ["claude-sonnet-5-5"]],
  ["another model served part of it", [MODEL, "claude-sonnet-5-5"]],
  ["the key is a dated snapshot of the configured ID", [`${MODEL}-20261001`]],
  ["the key carries a context suffix", [`${MODEL}[1m]`]],
]) {
  test(`a report is rejected as BLOCKED when ${name}, with no retry`, () => {
    const { repo, prepared, reply } = claudeRun();
    const claude = fakeClaude({ stdout: envelope(MODEL, reply, usage(...served)) });

    const result = claude.run(repo, prepared);
    blocked(result, "model-mismatch");
    assert.ok(result.json.details.includes(`served: ${served.join(", ")}`));
    assert.equal(claude.calls().length, 1, "the code is not sent to the wrong model again");
    assert.equal(result.json.attemptsLeft, 0);
    assert.deepEqual(recorded(repo), []);
    blocked(claude.run(repo, prepared), "run-closed");
  });
}

const failed = { subtype: "error_during_execution", is_error: true, structured_output: undefined };
const noModel = { ...failed, modelUsage: {} };

for (const [name, stdout, reason, attempts] of [
  ["no usage data", (reply) => envelope(MODEL, reply, { modelUsage: undefined }), "model-unverified", 1],
  ["empty usage data", (reply) => envelope(MODEL, reply, usage()), "model-unverified", 1],
  ["no structured output", () => envelope(MODEL, undefined), "report-missing", 3],
  ["an error result", (reply) => envelope(MODEL, reply, failed), "reviewer-failed", 3],
  ["an error before any model ran", () => envelope(MODEL, null, noModel), "reviewer-failed", 3],
  ["output that is not JSON", () => "Execution error", "report-not-json", 3],
  ["JSON that is not a result", () => "null", "reviewer-failed", 3],
  ["a report that breaks the schema", () => envelope(MODEL, { runId: "x" }), "report-schema", 3],
]) {
  test(`${name} from claude records nothing and ends BLOCKED as ${reason}`, () => {
    const { repo, prepared, reply } = claudeRun();
    const claude = fakeClaude({ stdout: stdout(reply) });

    const result = claude.run(repo, prepared);
    blocked(result, reason);
    assert.deepEqual(reasons(result.json), Array(attempts).fill(reason));
    assert.equal(claude.calls().length, attempts);
    assert.deepEqual(recorded(repo), []);
  });
}
