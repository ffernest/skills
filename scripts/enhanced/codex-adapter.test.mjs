// Seam: the helper CLI, run as a process with the shipped codex-exec adapter. A
// fake `codex` executable stands in for the real one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeCodex } from "./fixtures/fake-codex.mjs";
import {
  TICKET,
  blocked,
  changeReport,
  cli,
  cliWith,
  fixtureRepo,
  git,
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

const MODEL = "gpt-6-luna";

const codexConfig = ({ model = MODEL, authorizedAdapters = ["codex-exec"], ...reviewer } = {}) => ({
  version: 1,
  ...(authorizedAdapters && { authorizedAdapters }),
  reviewer: { mode: "external-cli", adapter: "codex-exec", model, ...reviewer },
});

/** A repository set up for codex-exec, a prepared run and its reviewer's report. */
function codexRun(options) {
  const repo = fixtureRepo({ config: codexConfig(options) });
  const prepared = prepare(repo);
  return { repo, prepared, reply: JSON.parse(replyFor(prepared, report({ verifications: [] }))) };
}

test("only the final message is read: interim output on stdout is not taken for the report", () => {
  const { repo, prepared, reply } = codexRun();
  const codex = fakeCodex({ message: JSON.stringify(reply) });
  const { status, json } = codex.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(readJson(json.reportJson).report, reply);
});

test("a final message left by an earlier attempt is not taken for a later attempt's", () => {
  const { repo, prepared } = codexRun();
  // Only the first call writes one. The others write none.
  const codex = fakeCodex({ message: "Execution error", firstCallOnly: true });
  const result = codex.run(repo, prepared);
  blocked(result, "report-missing");
  assert.deepEqual(reasons(result.json), ["report-not-json", "report-missing", "report-missing"]);
});

/** The value that follows `flag`. */
function valueOf(args, flag) {
  assert.equal(args.filter((arg) => arg === flag).length, 1, `${flag} is passed once`);
  return args[args.indexOf(flag) + 1];
}

test("an audit through codex exec is recorded with no handoff (T02), its model requested and unverified", () => {
  const { repo, prepared, reply } = codexRun();
  const codex = fakeCodex({ message: JSON.stringify(reply) });

  const { status, json } = codex.run(repo, prepared);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(codex.calls().length, 1);

  const record = readJson(json.reportJson);
  assert.deepEqual(record.report, reply);
  assert.deepEqual(record.reviewer, {
    mode: "external-cli",
    adapter: "codex-exec",
    requestedModel: MODEL,
    selfReportedModel: "mock-model",
    servedModel: null,
    modelEvidence: "requested-unverified",
  });
  const markdown = readFileSync(json.reportMarkdown, "utf8");
  assert.match(markdown, /- Requested model: gpt-6-luna/);
  assert.match(markdown, /- Served model: not reported by the host/);
  assert.match(markdown, /- Model evidence: requested-unverified/);
});

/** The one call made for a successful audit. */
function oneCall() {
  const run = codexRun();
  const codex = fakeCodex({ message: JSON.stringify(run.reply) });
  assert.equal(codex.run(run.repo, run.prepared).status, 0);
  const [call] = codex.calls();
  return { ...call, prepared: run.prepared };
}

test("codex runs read-only, ephemeral and non-interactively on the requested model, in the snapshot", () => {
  const { args, cwd, prepared } = oneCall();
  assert.equal(args[0], "exec");
  assert.equal(valueOf(args, "--sandbox"), "read-only");
  assert.ok(args.includes("--ephemeral"));
  // One argument, so a model ID that starts with "-" cannot be read as a flag.
  assert.deepEqual(args.filter((arg) => arg.startsWith("--model")), [`--model=${MODEL}`]);
  assert.equal(cwd, prepared.snapshotPath);
  const loosening = /^(--dangerously-.*|--full-auto|--add-dir|--approve-for-me)$/;
  assert.deepEqual(args.filter((arg) => loosening.test(arg)), []);
});

test("codex gets the audit instructions and the request, and a schema it can enforce", () => {
  const { args, schema, prepared } = oneCall();
  const prompt = args.at(-1);
  assert.match(prompt, /^You are the independent reviewer\./);
  const instructions = readFileSync(readJson(prepared.requestPath).instructionsPath, "utf8");
  assert.ok(prompt.includes(instructions.trim()), "the audit instructions, whole");
  const request = JSON.parse(prompt.match(/<request>\n(.*)\n<\/request>/s)[1]);
  assert.deepEqual(request, readJson(prepared.requestPath));

  // The fake refuses a schema with an optional property, as the API does.
  assert.equal(schema.properties.operation.const, "acceptance-audit");
  assert.ok(schema.required.includes("verifications"));
  assert.equal(schema.$schema, undefined);
});

test("a change review through codex exec gets the change schema and instructions, per axis", () => {
  const repo = fixtureRepo({ config: codexConfig() });
  const base = git(repo, "rev-parse", "HEAD");
  write(repo, "src/greet.mjs", "export const greet = () => 'Hi';\n");
  git(repo, "commit", "--quiet", "-am", "change greet");
  const { json: run } = cli(repo, "prepare-change", "--ticket", TICKET, "--base", base);
  const reply = JSON.parse(
    replyFor({ ...run, ...run.reviews[1] }, changeReport("spec", { verifications: [] })),
  );
  const codex = fakeCodex({ message: JSON.stringify(reply) });

  const { status, json } = codex.run(repo, run, "CHANGE-SPEC");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  const [{ args, schema }] = codex.calls();
  assert.equal(schema.properties.operation.const, "change-review");
  assert.ok(args.at(-1).includes("A change review asks whether the diff"));
  assert.equal(readJson(json.reportJson).axis, "spec");
});

test("a source file that codex changes gets its report rejected", () => {
  const { repo, prepared, reply } = codexRun();
  const codex = fakeCodex({
    message: JSON.stringify(reply),
    writes: { "src/greet.mjs": "export const greet = () => 'edited';\n" },
  });
  blocked(codex.run(repo, prepared), "source-changed");
  assert.deepEqual(recorded(repo), []);
});

for (const [name, authorizedAdapters] of [
  ["no list of authorised adapters", null],
  ["only another adapter authorised", ["claude-p"]],
]) {
  test(`a config with ${name} sends no code to codex`, () => {
    const repo = fixtureRepo({ config: codexConfig({ authorizedAdapters }) });
    blocked(cli(repo, "prepare", "--ticket", TICKET), "adapter-not-authorized");
  });
}

test("a reviewer that runs past the time limit is stopped and BLOCKED", () => {
  const repo = fixtureRepo({ config: codexConfig({ timeoutSeconds: 1 }) });
  const codex = fakeCodex({ hang: true });
  blocked(codex.run(repo, prepare(repo)), "reviewer-timeout");
  assert.equal(codex.calls().length, 3);
});

test("a missing codex executable ends BLOCKED, never a self-review (T27)", () => {
  const repo = fixtureRepo({ config: codexConfig() });
  const prepared = prepare(repo);
  // A PATH with git and no codex.
  const bin = tempDir();
  symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(bin, "git"));
  const result = cliWith({ PATH: bin }, repo, "run", "--run-dir", prepared.runDir);
  blocked(result, "reviewer-unavailable");
  assert.match(result.json.details.join("\n"), /codex could not be started/);
  assert.deepEqual(recorded(repo), []);
});

for (const [name, definition] of [
  ["reads a file its argv never names", { replyFrom: "output-file" }],
  ["names a file it does not read", { argv: [process.execPath, "-e", "", "{outputFile}"] }],
]) {
  test(`an adapter that ${name} is refused before it runs`, () => {
    const repo = fixtureRepo();
    const prepared = prepare(repo);
    const mock = scriptedAdapter({ reply: report() });
    const base = readJson(join(mock.dir, "mock.json"));
    write(mock.dir, "mock.json", JSON.stringify({ ...base, ...definition }));
    blocked(runWith(repo, prepared, mock), "reviewer-unavailable");
    assert.equal(mock.calls(), 0);
  });
}

const reasons = (json) => json.attempts.map((attempt) => attempt.reason);

for (const [name, message, exit, reason] of [
  ["a final message that is not JSON", "Execution error", 0, "report-not-json"],
  ["an empty final message", "", 0, "report-not-json"],
  ["no final message", null, 0, "report-missing"],
  ["a report that breaks the schema", JSON.stringify({ runId: "x" }), 0, "report-schema"],
  ["a failing exit status", "{}", 1, "reviewer-failed"],
]) {
  test(`${name} from codex records nothing and ends BLOCKED as ${reason}`, () => {
    const { repo, prepared } = codexRun();
    const codex = fakeCodex({ message, exit });

    const result = codex.run(repo, prepared);
    blocked(result, reason);
    assert.deepEqual(reasons(result.json), Array(3).fill(reason));
    assert.equal(codex.calls().length, 3);
    assert.deepEqual(recorded(repo), []);
  });
}
