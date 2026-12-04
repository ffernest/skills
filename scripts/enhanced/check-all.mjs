#!/usr/bin/env node
// One command for every downstream check, in the order CI runs them
// (.github/workflows/enhanced.yml). Upstream's package.json is not edited, so
// this is where the downstream test command lives.
//
//   node scripts/enhanced/check-all.mjs            # checks, then the full test suite
//   node scripts/enhanced/check-all.mjs --quick    # the checks only, in a second
//
// Every step runs even when an earlier one fails, so one run shows everything
// to fix. A failing step prints the tail of its output.
//
// Exit codes: 0 all passed, 1 a step failed.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { quick: { type: "boolean", default: false } } });
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const here = join(root, "scripts", "enhanced");

const tests = readdirSync(here)
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => join("scripts", "enhanced", name));

const steps = [
  { name: "frontmatter", argv: ["scripts/check-frontmatter.mjs"] },
  { name: "no-emdash", argv: ["scripts/enhanced/check-no-emdash.mjs"] },
  { name: "upstream-contract", argv: ["scripts/enhanced/upstream-contract.mjs", "check"] },
  ...(values.quick ? [] : [{ name: `tests (${tests.length} files)`, argv: ["--test", ...tests] }]),
];

let failed = 0;
for (const { name, argv } of steps) {
  const started = Date.now();
  const ran = spawnSync(process.execPath, argv, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const ok = ran.status === 0;
  console.log(`${ok ? "ok  " : "FAIL"} ${name} (${seconds}s)`);
  if (!ok) {
    failed += 1;
    const output = `${ran.stdout}${ran.stderr}`.trim().split("\n");
    console.log(output.slice(-25).map((line) => `     ${line}`).join("\n"));
  }
}
process.exit(failed === 0 ? 0 : 1);
