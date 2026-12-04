#!/usr/bin/env node
// Enforces CLAUDE.md's "no em-dashes anywhere in this repo's prose".
//
//   node scripts/enhanced/check-no-emdash.mjs [--root <repo>]
//
// Scans every text file git knows or would add (tracked, or new and not ignored)
// for U+2014 and names each line it finds, so a file fails before its commit. The
// rule is mechanical, so it is checked here and not left to the reviewer.
// CHANGELOG.md is skipped because changesets writes it, and package-lock.json
// because npm does.
//
// Exit codes: 0 clean, 1 found, 2 usage. Output is one JSON object.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const EM_DASH = "\u2014";
const TEXT = new Set([".md", ".mdx", ".mjs", ".js", ".ts", ".json", ".yml", ".yaml", ".html", ".sh", ".txt"]);
const GENERATED = new Set(["CHANGELOG.md", "package-lock.json"]);

const { values } = parseArgs({ options: { root: { type: "string" } } });
const root = values.root ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const listed = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (listed.status !== 0) {
  console.error(`git ls-files failed in ${root}: ${listed.stderr.trim()}`);
  process.exit(2);
}

const found = [];
for (const file of listed.stdout.split("\0").filter(Boolean)) {
  if (GENERATED.has(file) || !TEXT.has(extname(file))) continue;
  let text;
  try {
    text = readFileSync(join(root, file), "utf8");
  } catch {
    continue; // listed but deleted in the working tree, or a symlink to nowhere
  }
  text.split("\n").forEach((line, index) => {
    if (line.includes(EM_DASH)) found.push({ file, line: index + 1 });
  });
}

console.log(JSON.stringify({ ok: found.length === 0, found }));
if (found.length > 0) {
  console.error(
    `Em-dash found (CLAUDE.md bans them). Rewrite each sentence with a comma, colon, period, parentheses or a conjunction:\n${found.map(({ file, line }) => `  ${file}:${line}`).join("\n")}`,
  );
  process.exit(1);
}
