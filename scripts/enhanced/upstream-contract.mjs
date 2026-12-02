#!/usr/bin/env node
// Guards the contract between the enhanced bundle and the upstream skills it
// depends on (ADR 1008, spec story 93).
//
//   node scripts/enhanced/upstream-contract.mjs check [--root <repo>]
//   node scripts/enhanced/upstream-contract.mjs pin   [--root <repo>]
//
// `scripts/enhanced/upstream-contract.json` lists each depended-on upstream path
// with a sha256 of every file under it. Any change to those files, including a
// new, removed or renamed one, is treated as a contract change: `check` exits 1
// and names the path, and stays red until a person has read the upstream diff,
// updated the enhanced skills that depend on it, and run `pin`.
//
// Exit codes: 0 holds, 1 changed, 2 usage. Output is one JSON object.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  options: { root: { type: "string" } },
  allowPositionals: true,
});
const root = values.root ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const lockPath = join(root, "scripts", "enhanced", "upstream-contract.json");
const command = positionals[0];

if (command !== "check" && command !== "pin") {
  console.error("usage: upstream-contract.mjs check|pin [--root <repo>]");
  process.exit(2);
}

/** One digest over a file or folder: each file's path and bytes, in path order. */
function digest(path) {
  const full = join(root, path);
  if (!existsSync(full)) return null;
  const hash = createHash("sha256");
  const files = statSync(full).isDirectory()
    ? readdirSync(full, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== ".DS_Store")
        .map((entry) => join(entry.parentPath, entry.name).slice(full.length + 1))
        .sort()
    : [""];
  for (const file of files) {
    hash.update(`${file}\0`);
    hash.update(createHash("sha256").update(readFileSync(join(full, file))).digest());
  }
  return hash.digest("hex");
}

const lock = JSON.parse(readFileSync(lockPath, "utf8"));

if (command === "pin") {
  const missing = lock.dependencies.filter(({ path }) => digest(path) === null).map(({ path }) => path);
  if (missing.length > 0) {
    console.log(JSON.stringify({ ok: false, reason: "missing", missing }));
    process.exit(1);
  }
  for (const dependency of lock.dependencies) dependency.sha256 = digest(dependency.path);
  const plugin = join(root, ".claude-plugin", "plugin.json");
  if (existsSync(plugin)) lock.pluginVersion = JSON.parse(readFileSync(plugin, "utf8")).version;
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, pinned: lock.dependencies.map(({ path }) => path) }));
  process.exit(0);
}

const changed = lock.dependencies
  .filter((dependency) => digest(dependency.path) !== dependency.sha256)
  .map(({ path }) => path);
console.log(JSON.stringify({ ok: changed.length === 0, changed }));
if (changed.length > 0) {
  console.error(
    `Upstream contract changed: ${changed.join(", ")}. Read the upstream diff, update the enhanced skills that depend on it, then run \`node scripts/enhanced/upstream-contract.mjs pin\`.`,
  );
  process.exit(1);
}
