// A stand-in `codex` executable, so the shipped codex-exec adapter runs in CI
// without the real one. It records how it was called and prints a canned final
// message to its `-o` file, as `codex exec` does. Like the real API, it refuses
// an output schema in which any object has a property that is not required or
// that names no type.
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { cliWith, tempDir } from "./review-harness.mjs";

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
const { message, firstCallOnly, stderr, exit, hang, writes } = JSON.parse(readFileSync(join(__dirname, "plan.json"), "utf8"));
if (refused) {
  process.stderr.write("ERROR: Invalid schema for response_format: " + refused + "\\n");
  process.exit(1);
}
for (const [path, text] of Object.entries(writes)) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
// The final message goes to the -o file. Stdout is only interim chatter here,
// which a reader of stdout would take for the report.
const earlierCalls = readFileSync(join(__dirname, "calls.jsonl"), "utf8").split("\\n").filter(Boolean).length - 1;
if (message !== null && !(firstCallOnly && earlierCalls > 0)) writeFileSync(args[args.indexOf("-o") + 1], message);
process.stderr.write(stderr);
process.stdout.write(JSON.stringify({ interim: "I am about to answer" }) + "\\n");
process.exitCode = exit;
if (hang) setInterval(() => {}, 1000);
`;

/**
 * A `codex` that writes `message`, its final message (null: none), to the `-o` file, after writing `writes`
 * ({path: text}) in its working directory. `calls()` lists each call as
 * {args, cwd, schema}. `run` runs the CLI with this `codex` first on PATH.
 */
export function fakeCodex({ message = "", firstCallOnly = false, stderr = "", exit = 0, hang = false, writes = {} } = {}) {
  const dir = tempDir();
  const text = message === null || typeof message === "string" ? message : JSON.stringify(message);
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ message: text, firstCallOnly, stderr, exit, hang, writes }));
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
    return cliWith(env, repo, ...args);
  };
  return { calls, run };
}
