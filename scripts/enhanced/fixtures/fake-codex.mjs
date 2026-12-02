// A stand-in `codex` executable, so the shipped codex-exec adapter runs in CI
// without the real one. It records how it was called and prints a canned final
// message, as `codex exec` 0.172.0 does on stdout. Like the real API, it refuses
// an output schema in which any object has a property that is not required or
// that names no type.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cliAtWith, cliWith, tempDir } from "./review-harness.mjs";

const SCRIPT = `
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const args = process.argv.slice(2);
const schemaPath = args[args.indexOf("--output-schema") + 1];
const schemaText = schemaPath ? readFileSync(schemaPath, "utf8") : null;
appendFileSync(
  join(__dirname, "calls.jsonl"),
  JSON.stringify({ args, cwd: process.cwd(), schema: schemaText && JSON.parse(schemaText) }) + "\\n",
);
const missing = (schema, where) => {
  if (typeof schema !== "object" || schema === null) return null;
  if (schema.properties) {
    const unlisted = Object.keys(schema.properties).find((key) => !(schema.required ?? []).includes(key));
    if (unlisted) return "In context=" + where + ", 'required' must include every key in properties. Missing '" + unlisted + "'.";
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!child.type) return "At schema path " + where + "/" + key + ", schema must specify a type";
      const found = missing(child, where + "." + key);
      if (found) return found;
    }
  }
  return missing(schema.items, where + "[]");
};
const refused = schemaText && missing(JSON.parse(schemaText), "()");
const { stdout, stderr, exit, hang, writes } = JSON.parse(readFileSync(join(__dirname, "plan.json"), "utf8"));
if (refused) {
  process.stderr.write("ERROR: Invalid schema for response_format: " + refused + "\\n");
  process.exit(1);
}
for (const [path, text] of Object.entries(writes)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
process.stderr.write(stderr);
process.stdout.write(stdout);
process.exitCode = exit;
if (hang) setInterval(() => {}, 1000);
`;

/**
 * A `codex` that prints `stdout`, the final message, after writing `writes`
 * ({path: text}) in its working directory. `calls()` lists each call as
 * {args, cwd, schema}. `run` runs the CLI with this `codex` first on PATH.
 */
export function fakeCodex({ stdout = "", stderr = "", exit = 0, hang = false, writes = {}, cliPath } = {}) {
  const dir = tempDir();
  const text = typeof stdout === "string" ? stdout : JSON.stringify(stdout);
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ stdout: text, stderr, exit, hang, writes }));
  writeFileSync(join(dir, "codex"), `#!${process.execPath}\n${SCRIPT}`);
  chmodSync(join(dir, "codex"), 0o755);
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
  const run = (repo, prepared, review) => {
    const args = ["run", "--run-dir", prepared.runDir, ...(review ? ["--review", review] : [])];
    return cliPath ? cliAtWith(cliPath, env, repo, ...args) : cliWith(env, repo, ...args);
  };
  return { calls, run };
}
