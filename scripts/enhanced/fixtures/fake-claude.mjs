// A stand-in `claude` executable, so the shipped claude-p adapter runs in CI
// without the real one. It records how it was called and prints a canned result
// envelope, shaped like Claude Code 2.1.333's `--output-format json`. Like the
// real one, it takes --json-schema as inline JSON only, and rejects a schema
// that names the draft 2020-12 dialect.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cliAtWith, cliWith, tempDir } from "./review-harness.mjs";

const SCRIPT = `
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(join(__dirname, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
try {
  // A probe asks for no structured output, so it has no schema to check.
  if (args.includes("--json-schema")) {
    const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]);
    if (schema.$schema) throw new Error('no schema with key or ref "' + schema.$schema + '"');
  }
} catch (error) {
  process.stderr.write("Error: --json-schema is not valid: " + error.message + "\\n");
  process.exit(1);
}
const { stdout, stderr, exit, hang, writes } = JSON.parse(readFileSync(join(__dirname, "plan.json"), "utf8"));
// What the reviewer's shell leaves in its working directory.
for (const [path, text] of Object.entries(writes)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
process.stderr.write(stderr);
process.stdout.write(stdout);
process.exitCode = exit;
if (hang) setInterval(() => {}, 1000);
`;

/** The result envelope of a successful review that `model` served. */
export const envelope = (model, structuredOutput, overrides = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: 3,
  session_id: "fake-session",
  total_cost_usd: 0.01,
  modelUsage: { [model]: { inputTokens: 10, outputTokens: 20, canonicalModel: model } },
  permission_denials: [],
  result: JSON.stringify(structuredOutput),
  structured_output: structuredOutput,
  ...overrides,
});

/**
 * A `claude` that prints `stdout`, an envelope or raw text, after writing `writes`
 * ({path: text}) in its working directory, as a shell command would. `calls()` lists each
 * call as {args, cwd}. `run` runs the CLI, or the one at `cliPath`, with its
 * shipped adapters and this `claude` first on PATH.
 */
export function fakeClaude({ stdout = "", stderr = "", exit = 0, hang = false, writes = {}, cliPath } = {}) {
  const dir = tempDir();
  const text = typeof stdout === "string" ? stdout : JSON.stringify(stdout);
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ stdout: text, stderr, exit, hang, writes }));
  writeFileSync(join(dir, "claude"), `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(join(dir, "claude"), 0o755);
  const calls = () => {
    let log = "";
    try {
      log = readFileSync(join(dir, "calls.jsonl"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return log.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  const env = { PATH: [dir, process.env.PATH].join(delimiter) };
  // `review` names one review of a run that has several.
  const run = (repo, prepared, review) => {
    const args = ["run", "--run-dir", prepared.runDir, ...(review ? ["--review", review] : [])];
    return cliPath ? cliAtWith(cliPath, env, repo, ...args) : cliWith(env, repo, ...args);
  };
  return { calls, run, env };
}

/** What a probe (a one-word question, no tools) gets back from a host that `model` serves. */
export const probeEnvelope = (model) => envelope(model, undefined, { result: "OK", structured_output: undefined });

/** What `claude -p` prints when it is not logged in: a result that is an error, and no model billed. */
export const notLoggedIn = () => ({
  type: "result",
  subtype: "success",
  is_error: true,
  api_error_status: null,
  result: "Not logged in \u00b7 Please run /login",
  modelUsage: {},
});

/** What it prints for a model that does not exist or that the account cannot use. */
export const unknownModel = (model) => ({
  type: "result",
  subtype: "success",
  is_error: true,
  api_error_status: 404,
  result: `There's an issue with the selected model (${model}). It may not exist or you may not have access to it.`,
  modelUsage: {},
});
