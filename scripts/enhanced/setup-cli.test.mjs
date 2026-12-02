// Seam: the helper CLI, run as a process, for the commands that
// `setup-enhanced-workflows` calls. Fake `claude` and `codex` executables stand
// in for the real programs, shaped like the real ones' output (a logged-out
// `claude -p` prints an error result with no model billed, and a logged-out
// `codex login status` exits 1).
import assert from "node:assert/strict";
import { existsSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { fakeClaude, notLoggedIn, probeEnvelope, unknownModel } from "./fixtures/fake-claude.mjs";
import { fakeCodex } from "./fixtures/fake-codex.mjs";
import {
  TICKET,
  blocked,
  cli,
  cliWith,
  fixtureRepo,
  git,
  internal,
  ok,
  read,
  tempDir,
  write,
} from "./fixtures/review-harness.mjs";

const CONFIG = "docs/agents/review-config.json";
const MODEL = "claude-haiku-5-5";

/** The config file as setup writes it. */
const file = (config) => `${JSON.stringify(config, null, 2)}\n`;

/** A configured claude-p reviewer, authorised. */
const claudeConfig = (reviewer = {}) => ({
  version: 1,
  authorizedAdapters: ["claude-p"],
  reviewer: { mode: "external-cli", adapter: "claude-p", model: MODEL, ...reviewer },
});

const claudeWrite = (claude, repo, ...args) =>
  cliWith(claude.env, repo, "config-write", "--mode", "external-cli", "--adapter", "claude-p", "--model", MODEL, ...args);

test("with no config, config-show says so and lists the adapters that setup can verify", () => {
  const repo = fixtureRepo({ config: null });
  const shown = ok(repo, "config-show");
  assert.equal(shown.exists, false);
  assert.equal(shown.valid, false);
  assert.equal(shown.config, null);
  assert.deepEqual(shown.adapters.map(({ id }) => id).sort(), ["claude-p", "codex-exec"]);
  assert.ok(shown.adapters.every(({ verifiable }) => verifiable));
});

test("config-show reports an invalid config as such instead of refusing", () => {
  const repo = fixtureRepo({ config: { version: 1, reviewer: { mode: "telepathy", model: "x" } } });
  const shown = ok(repo, "config-show");
  assert.equal(shown.exists, true);
  assert.equal(shown.valid, false);
  assert.ok(shown.errors.length > 0);
});

test("an internal reviewer is written, and the config validates against its schema", () => {
  const repo = fixtureRepo({ config: null });
  const written = ok(repo, "config-write", "--mode", "internal", "--model", "opus");
  assert.equal(written.created, true);
  assert.equal(written.changed, true);
  assert.equal(read(repo, CONFIG), file({ version: 1, reviewer: { mode: "internal", model: "opus" } }));

  const shown = ok(repo, "config-show");
  assert.equal(shown.valid, true);
  assert.deepEqual(shown.errors, []);
  // The workflows read the config the same way: a ticket pre-flight accepts it.
  ok(repo, "preflight", "--ticket", TICKET);
});

test("an external reviewer is verified first: the program ran as one question, with no tools, away from the repository", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  const { status, json } = claudeWrite(claude, repo, "--authorize");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(json.check, { adapter: "claude-p", model: MODEL, servedModel: MODEL, modelEvidence: "host-verified" });
  assert.equal(
    read(repo, CONFIG),
    file({
      version: 1,
      authorizedAdapters: ["claude-p"],
      reviewer: { mode: "external-cli", adapter: "claude-p", model: MODEL },
    }),
  );

  const [call] = claude.calls();
  assert.equal(claude.calls().length, 1);
  assert.equal(call.args[call.args.indexOf("--model") + 1], MODEL);
  assert.equal(call.args[call.args.indexOf("--tools") + 1], "", "the probe may use no tool");
  assert.ok(call.args.includes("--no-session-persistence"));
  assert.notEqual(call.cwd, repo, "the probe does not run in the repository");
  assert.equal(existsSync(call.cwd), false, "and leaves its directory behind nowhere");
  assert.ok(!existsSync(join(repo, "calls.jsonl")));
});

test("a reviewer that is not logged in blocks setup and writes nothing (not-logged-in)", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: notLoggedIn() });
  const result = claudeWrite(claude, repo, "--authorize");
  blocked(result, "reviewer-not-logged-in");
  assert.match(result.json.message, /claude/);
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("a reviewer program that is missing blocks setup and writes nothing", () => {
  const repo = fixtureRepo({ config: null });
  // A PATH with git on it, since the CLI needs it, and no claude.
  const bin = tempDir();
  symlinkSync(spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim(), join(bin, "git"));
  const result = cliWith(
    { PATH: bin },
    repo,
    ...["config-write", "--mode", "external-cli", "--adapter", "claude-p", "--model", MODEL, "--authorize"],
  );
  blocked(result, "reviewer-missing");
  assert.deepEqual(result.json.details, ["claude"]);
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("a model the host does not have blocks setup with that reason", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: unknownModel(MODEL) });
  blocked(claudeWrite(claude, repo, "--authorize"), "model-unavailable");
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("a host that served another model than the one asked for is refused", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: probeEnvelope("claude-sonnet-5-5") });
  blocked(claudeWrite(claude, repo, "--authorize"), "model-mismatch");
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("an alias is refused before anything is run", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: probeEnvelope("haiku") });
  const result = cliWith(
    claude.env,
    repo,
    ...["config-write", "--mode", "external-cli", "--adapter", "claude-p", "--model", "haiku", "--authorize"],
  );
  blocked(result, "config-invalid");
  assert.equal(claude.calls().length, 0);
});

test("a reviewer that never answers is stopped at the probe's time limit", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ hang: true });
  const started = Date.now();
  blocked(claudeWrite(claude, repo, "--authorize", "--probe-timeout-seconds", "1"), "reviewer-timeout");
  assert.ok(Date.now() - started < 20_000);
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("an adapter the user has not authorised is never run, and no config is written", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  blocked(claudeWrite(claude, repo), "adapter-not-authorized");
  assert.equal(claude.calls().length, 0);
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("codex: login is checked first, then the model, and its model stays unverified", () => {
  const repo = fixtureRepo({ config: null });
  const codex = fakeCodex({ message: null });
  const args = ["config-write", "--mode", "external-cli", "--adapter", "codex-exec", "--model", "gpt-6-luna", "--authorize"];
  const { status, json } = cliWith(codex.env, repo, ...args);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(json.check, {
    adapter: "codex-exec",
    model: "gpt-6-luna",
    servedModel: null,
    modelEvidence: "requested-unverified",
  });
  const calls = codex.calls();
  assert.deepEqual(calls[0].args, ["login", "status"]);
  assert.equal(calls[1].args[0], "exec");
  assert.ok(calls[1].args.includes("--model=gpt-6-luna"));
  assert.ok(calls[1].args.includes("read-only"));
  assert.ok(calls[1].args.includes("--ephemeral"));
});

test("codex: not logged in blocks setup before any model is asked", () => {
  const repo = fixtureRepo({ config: null });
  const codex = fakeCodex({ loginExit: 1 });
  const args = ["config-write", "--mode", "external-cli", "--adapter", "codex-exec", "--model", "gpt-6-luna", "--authorize"];
  blocked(cliWith(codex.env, repo, ...args), "reviewer-not-logged-in");
  assert.equal(codex.calls().length, 1, "only the login check ran");
  assert.equal(existsSync(join(repo, CONFIG)), false);
});

test("codex: a model it refuses is model-unavailable, and any other failure is reviewer-failed", () => {
  const args = ["config-write", "--mode", "external-cli", "--adapter", "codex-exec", "--model", "gpt-6-luna", "--authorize"];
  const refused = fakeCodex({
    exit: 1,
    stderr: "ERROR: The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT account.\n",
  });
  blocked(cliWith(refused.env, fixtureRepo({ config: null }), ...args), "model-unavailable");

  const broken = fakeCodex({ exit: 1, stderr: "something else went wrong\n" });
  blocked(cliWith(broken.env, fixtureRepo({ config: null }), ...args), "reviewer-failed");
});

test("re-running setup updates the config in place and keeps the policies it was not asked to change", () => {
  const repo = fixtureRepo({
    config: {
      version: 1,
      authorizedAdapters: ["claude-p", "codex-exec"],
      roundBudget: 5,
      qualityGates: ["npm test"],
      reviewer: { mode: "external-cli", adapter: "claude-p", model: "claude-sonnet-5-5", timeoutSeconds: 900 },
    },
  });
  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  const { status, json } = cliWith(claude.env, repo, "config-write", "--model", MODEL);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.created, false);
  assert.equal(json.changed, true);
  assert.equal(
    read(repo, CONFIG),
    file({
      version: 1,
      authorizedAdapters: ["claude-p", "codex-exec"],
      roundBudget: 5,
      qualityGates: ["npm test"],
      reviewer: { mode: "external-cli", adapter: "claude-p", model: MODEL, timeoutSeconds: 900 },
    }),
  );
});

test("running setup again with the same answers changes no byte", () => {
  const repo = fixtureRepo({ config: null });
  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  claudeWrite(claude, repo, "--authorize", "--round-budget", "4", "--quality-gate", "npm test", "--timeout-seconds", "300");
  const first = read(repo, CONFIG);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "config");

  const { status, json } = claudeWrite(claude, repo, "--authorize", "--round-budget", "4", "--quality-gate", "npm test", "--timeout-seconds", "300");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.changed, false);
  assert.equal(json.uncommitted, false);
  assert.equal(read(repo, CONFIG), first);
});

test("the verification runs again on every setup, so a reviewer that has since logged out is caught", () => {
  const repo = fixtureRepo({ config: claudeConfig() });
  const before = read(repo, CONFIG);
  const claude = fakeClaude({ stdout: notLoggedIn() });
  blocked(cliWith(claude.env, repo, "config-write", "--round-budget", "4"), "reviewer-not-logged-in");
  assert.equal(read(repo, CONFIG), before);
});

test("switching to an internal reviewer drops the adapter and its time limit and keeps the user's consent", () => {
  const repo = fixtureRepo({
    config: {
      version: 1,
      authorizedAdapters: ["claude-p"],
      reviewer: { mode: "external-cli", adapter: "claude-p", model: MODEL, timeoutSeconds: 900 },
    },
  });
  ok(repo, "config-write", "--mode", "internal", "--model", "opus");
  assert.equal(
    read(repo, CONFIG),
    file({ version: 1, authorizedAdapters: ["claude-p"], reviewer: { mode: "internal", model: "opus" } }),
  );
});

test("an adapter's consent can be withdrawn, but not from the reviewer in use", () => {
  const repo = fixtureRepo({
    config: {
      version: 1,
      authorizedAdapters: ["claude-p", "codex-exec"],
      reviewer: { mode: "internal", model: "opus" },
    },
  });
  ok(repo, "config-write", "--revoke", "codex-exec");
  assert.deepEqual(JSON.parse(read(repo, CONFIG)).authorizedAdapters, ["claude-p"]);

  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  const result = cliWith(claude.env, repo, "config-write", "--mode", "external-cli", "--adapter", "claude-p", "--model", MODEL, "--revoke", "claude-p");
  blocked(result, "adapter-not-authorized");
  assert.equal(claude.calls().length, 0);
});

test("an existing config that is invalid is not overwritten unless the user says so", () => {
  const broken = { version: 1, reviewer: { mode: "telepathy", model: "x" } };
  const repo = fixtureRepo({ config: broken });
  blocked(cli(repo, "config-write", "--mode", "internal", "--model", "opus"), "config-invalid");
  assert.equal(read(repo, CONFIG), file(broken));

  const { json } = cli(repo, "config-write", "--mode", "internal", "--model", "opus", "--replace-invalid");
  assert.equal(json.ok, true, JSON.stringify(json, null, 2));
  assert.equal(read(repo, CONFIG), file({ version: 1, reviewer: { mode: "internal", model: "opus" } }));
});

test("a value the schema rejects is refused and writes nothing", () => {
  const repo = fixtureRepo({ config: internal({ model: "opus" }) });
  const before = read(repo, CONFIG);
  blocked(cli(repo, "config-write", "--round-budget", "99"), "config-invalid");
  assert.equal(read(repo, CONFIG), before);
  const usage = cli(repo, "config-write", "--round-budget", "many");
  assert.equal(usage.status, 2);
});

test("setup with nothing to start from needs a mode and a model", () => {
  const repo = fixtureRepo({ config: null });
  assert.equal(cli(repo, "config-write", "--round-budget", "4").status, 2);
});

test("setup says the written config is uncommitted, since reviews refuse a dirty tree", () => {
  const repo = fixtureRepo({ config: null });
  assert.equal(ok(repo, "config-write", "--mode", "internal", "--model", "opus").uncommitted, true);
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "-m", "config");
  assert.equal(ok(repo, "config-show").uncommitted, false);
});

test("reviewer-check verifies the configured reviewer and changes nothing", () => {
  const repo = fixtureRepo({ config: claudeConfig() });
  const before = read(repo, CONFIG);
  const claude = fakeClaude({ stdout: probeEnvelope(MODEL) });
  const { status, json } = cliWith(claude.env, repo, "reviewer-check");
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.equal(json.check.servedModel, MODEL);
  assert.equal(read(repo, CONFIG), before);

  const out = fakeClaude({ stdout: notLoggedIn() });
  blocked(cliWith(out.env, repo, "reviewer-check"), "reviewer-not-logged-in");
});

test("reviewer-check on an internal reviewer says the host's subagent tool is the check", () => {
  const repo = fixtureRepo({ config: internal({ model: "opus" }) });
  const json = ok(repo, "reviewer-check");
  assert.equal(json.checked, false);
  assert.equal(json.mode, "internal");
});

test("setup leaves every file but the config alone", () => {
  const repo = fixtureRepo({ config: null, files: { "CLAUDE.md": "upstream\n", "docs/agents/issue-tracker.md": "tracker\n" } });
  ok(repo, "config-write", "--mode", "internal", "--model", "opus");
  assert.equal(git(repo, "status", "--porcelain"), "?? docs/agents/review-config.json");
});

test("a repository without the docs/agents folder gets it", () => {
  const repo = fixtureRepo({ config: null });
  write(repo, "README.md", "x\n");
  ok(repo, "config-write", "--mode", "internal", "--model", "opus");
  assert.equal(JSON.parse(read(repo, CONFIG)).reviewer.model, "opus");
});

test("a rerun can clear the quality gates and return the round budget to its default", () => {
  const repo = fixtureRepo({
    config: { version: 1, roundBudget: 5, qualityGates: ["npm test"], reviewer: { mode: "internal", model: "opus" } },
  });
  ok(repo, "config-write", "--no-quality-gates", "--default-round-budget");
  assert.equal(read(repo, CONFIG), file({ version: 1, qualityGates: [], reviewer: { mode: "internal", model: "opus" } }));
  assert.equal(cli(repo, "config-write", "--no-quality-gates", "--quality-gate", "npm test").status, 2);
});

test("a time limit chosen for one adapter does not follow the reviewer to another", () => {
  const repo = fixtureRepo({
    config: claudeConfig({ timeoutSeconds: 900 }),
  });
  const codex = fakeCodex({ message: null });
  const args = ["config-write", "--adapter", "codex-exec", "--model", "gpt-6-luna", "--authorize"];
  const { status, json } = cliWith(codex.env, repo, ...args);
  assert.equal(status, 0, JSON.stringify(json, null, 2));
  assert.deepEqual(json.config.reviewer, { mode: "external-cli", adapter: "codex-exec", model: "gpt-6-luna" });
});

test("codex: a failure that merely mentions a model is not called a model refusal", () => {
  const codex = fakeCodex({ exit: 1, stderr: "ERROR: stream error: connection reset while streaming the model response\n" });
  const args = ["config-write", "--mode", "external-cli", "--adapter", "codex-exec", "--model", "gpt-6-luna", "--authorize"];
  blocked(cliWith(codex.env, fixtureRepo({ config: null }), ...args), "reviewer-failed");
});
