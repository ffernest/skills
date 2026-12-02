#!/usr/bin/env node
// Builds the downstream `enhanced-engineering-skills` bundle: real copies of the
// upstream promoted skills plus the `enhanced` bucket (ADR 1000).
//
//   node scripts/enhanced/build-bundle.mjs --out <dir> [--root <repo>]
//       [--version <X.Y.Z>] [--zip-dir <dir>]
//
// --version is the release version, written into the Antigravity and Cursor
// manifests. Claude Code and Codex get none, so each commit is an update.
// --zip-dir also writes the bundle as a release zip, with its sha256, for
// Antigravity's archive-only marketplace route. It needs --version.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { zipDirectory } from "./zip.mjs";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    root: { type: "string" },
    version: { type: "string" },
    "zip-dir": { type: "string" },
  },
});
const root = values.root ?? join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const out = values.out;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const PLUGIN = "enhanced-engineering-skills";
const version = values.version;
const zipDir = values["zip-dir"];
if (version !== undefined && !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  fail(`--version must be X.Y.Z, optionally with a -prerelease suffix, not ${JSON.stringify(version)}`);
}
if (zipDir !== undefined && version === undefined) fail("--zip-dir needs --version");

if (existsSync(out) && readdirSync(out).length > 0) {
  fail(`${out} is not empty. Pass a new or empty directory to --out.`);
}

/** The promoted set, as upstream's plugin manifest declares it. */
function promotedSkills() {
  const manifest = readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8");
  return JSON.parse(manifest).skills.map((path) => path.replace(/^\.\//, ""));
}

function enhancedSkills() {
  return readdirSync(join(root, "skills", "enhanced"), { withFileTypes: true })
    .map((entry) => `skills/enhanced/${entry.name}`)
    .filter((path) => existsSync(join(root, path, "SKILL.md")));
}

const skills = [...promotedSkills(), ...enhancedSkills().sort()];

function frontmatter(skill) {
  const source = readFileSync(join(root, skill, "SKILL.md"), "utf8");
  return parse(source.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "") ?? {};
}

function codexPolicy(skill) {
  const path = join(root, skill, "agents", "openai.yaml");
  return existsSync(path) ? parse(readFileSync(path, "utf8"))?.policy : undefined;
}

// Claude Code ignores Codex's flag and Codex ignores Claude Code's, so a
// user-invoked skill needs both. Either one marks the skill user-invoked.
const problems = [];
const pathsByName = new Map();
for (const skill of skills) {
  const meta = frontmatter(skill);
  const flags = {
    "disable-model-invocation: true": meta["disable-model-invocation"] === true,
    "allow_implicit_invocation: false": codexPolicy(skill)?.allow_implicit_invocation === false,
  };
  if (Object.values(flags).some(Boolean)) {
    for (const [flag, present] of Object.entries(flags)) {
      if (!present) problems.push(`${skill}: user-invoked but lacks \`${flag}\``);
    }
  }
  const other = pathsByName.get(meta.name);
  if (other) problems.push(`${other} and ${skill} are both named \`${meta.name}\``);
  pathsByName.set(meta.name, skill);
}
if (problems.length > 0) fail(problems.join("\n"));

// Codex drops symlinks on install (ADR 0002), so a linked file would arrive
// missing. Refuse before writing anything.
for (const skill of skills) {
  // The skill's folder, or any folder above it, may itself be the link.
  if (realpathSync(join(root, skill)) !== join(realpathSync(root), skill)) {
    fail(`${skill} is reached through a symlink. The bundle ships real files only.`);
  }
  for (const entry of readdirSync(join(root, skill), { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      const path = relative(root, join(entry.parentPath, entry.name));
      fail(`${path} is a symlink. The bundle ships real files only.`);
    }
  }
}

for (const skill of skills) {
  cpSync(join(root, skill), join(out, skill), {
    recursive: true,
    filter: (source) => basename(source) !== ".DS_Store",
  });
}

copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));

// Claude Code and Codex both read this file. With no plugin.json beside it, the
// entry is the whole plugin manifest.
const marketplace = {
  name: "enhanced-skills",
  owner: { name: "Ernest Fung", url: "https://github.com/ffernest" },
  description: "Matt Pocock's engineering skills, extended with enhanced workflows.",
  plugins: [
    {
      name: PLUGIN,
      source: "./",
      description:
        "Matt Pocock's engineering skills, extended with enhanced workflows. Install instead of mattpocock-skills.",
      category: "engineering",
      skills: skills.map((skill) => `./${skill}`),
    },
  ],
};
mkdirSync(join(out, ".claude-plugin"));
writeFileSync(
  join(out, ".claude-plugin", "marketplace.json"),
  `${JSON.stringify(marketplace, null, 2)}\n`,
);

// Antigravity and Cursor each read their own manifest and need the skills named
// (Antigravity otherwise loads only a top-level `skills/` folder, which this
// layout nests one bucket deeper). `agy plugin validate` and `cursor-agent
// --plugin-dir` accept this shape.
const native = {
  name: PLUGIN,
  ...(version === undefined ? {} : { version }),
  description: marketplace.plugins[0].description,
  author: marketplace.owner,
  license: "MIT",
  skills: marketplace.plugins[0].skills,
};
for (const dir of [".antigravity-plugin", ".cursor-plugin"]) {
  mkdirSync(join(out, dir));
  writeFileSync(join(out, dir, "plugin.json"), `${JSON.stringify(native, null, 2)}\n`);
}

if (zipDir !== undefined) {
  const name = `${PLUGIN}-${version}.zip`;
  const zip = zipDirectory(out);
  mkdirSync(zipDir, { recursive: true });
  writeFileSync(join(zipDir, name), zip);
  const digest = createHash("sha256").update(zip).digest("hex");
  writeFileSync(join(zipDir, `${name}.sha256`), `${digest}  ${name}\n`);
  console.log(`Zipped ${name} (sha256 ${digest})`);
}

console.log(`Built ${skills.length} skills into ${out}`);
