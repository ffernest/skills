// Seam: the bundle build, run as a process. Tests assert only on exit codes,
// output and files. What a harness loads is smoke-install.mjs's job.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const script = join(here, "build-bundle.mjs");

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "bundle-test-"));
  temps.push(dir);
  return dir;
}

function build(...args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A skill's two files, with each harness's invocation flag set independently. */
function writeSkill(root, path, { name, claudeHidden = false, codexHidden = false }) {
  write(
    root,
    `${path}/SKILL.md`,
    `---\nname: ${name}\ndescription: Fixture skill.\n${claudeHidden ? "disable-model-invocation: true\n" : ""}---\n\nBody.\n`,
  );
  write(
    root,
    `${path}/agents/openai.yaml`,
    `interface:\n  display_name: "${name}"\n${codexHidden ? "policy:\n  allow_implicit_invocation: false\n" : ""}`,
  );
}

/** A minimal repo: one promoted upstream skill and one enhanced skill. */
function fixtureRepo() {
  const root = tempDir();
  write(root, "LICENSE", "MIT\n");
  write(root, ".claude-plugin/plugin.json", `{"skills":["./skills/engineering/alpha"]}`);
  writeSkill(root, "skills/engineering/alpha", { name: "alpha" });
  writeSkill(root, "skills/enhanced/beta", { name: "beta", claudeHidden: true, codexHidden: true });
  return root;
}

function buildFixture(root) {
  const out = join(tempDir(), "bundle");
  return { out, result: build("--root", root, "--out", out) };
}

/** Every directory under `root` that holds a SKILL.md, relative to `root`. */
function skillDirs(root) {
  return readdirSync(root, { recursive: true })
    .filter((path) => path === "SKILL.md" || path.endsWith("/SKILL.md"))
    .map((path) => dirname(path))
    .sort();
}

test("the bundle's skills are exactly the upstream promoted skills plus the enhanced bucket", () => {
  const out = join(tempDir(), "bundle");
  const result = build("--out", out);
  assert.equal(result.status, 0, result.stderr);

  // The oracle is the bucket folders themselves, not the manifest the build reads.
  const expected = ["engineering", "productivity", "enhanced"]
    .flatMap((bucket) =>
      skillDirs(join(repo, "skills", bucket)).map((name) => join("skills", bucket, name)),
    )
    .sort();
  assert.deepEqual(skillDirs(out), expected);
  assert.ok(expected.includes("skills/enhanced/review-resolve"));
  assert.ok(expected.includes("skills/enhanced/review-resolve-spec"));
});

test("the bundle carries downstream marketplace metadata and no plugin manifest", () => {
  const out = join(tempDir(), "bundle");
  assert.equal(build("--out", out).status, 0);

  assert.deepEqual(readdirSync(join(out, ".claude-plugin")), ["marketplace.json"]);
  const marketplace = JSON.parse(
    readFileSync(join(out, ".claude-plugin", "marketplace.json"), "utf8"),
  );
  assert.equal(marketplace.name, "enhanced-skills");
  assert.equal(marketplace.plugins.length, 1);

  const [plugin] = marketplace.plugins;
  assert.equal(plugin.name, "enhanced-engineering-skills");
  assert.equal(plugin.source, "./");
  // Without a version, Claude Code versions an install by commit SHA, so every
  // commit on `dist` reaches users who follow the branch.
  assert.equal("version" in plugin, false);
  assert.deepEqual(
    [...plugin.skills].sort(),
    skillDirs(out).map((dir) => `./${dir}`),
  );
  assert.ok(existsSync(join(out, "LICENSE")), "the MIT licence travels with the copies");
});

/** The files the build writes itself; every other bundled file is a copy. */
const GENERATED = [
  ".claude-plugin/marketplace.json",
  ".antigravity-plugin/plugin.json",
  ".cursor-plugin/plugin.json",
];

test("every bundled file is a real file with the source's bytes", () => {
  const out = join(tempDir(), "bundle");
  assert.equal(build("--out", out).status, 0);

  const entries = readdirSync(out, { recursive: true, withFileTypes: true });
  assert.deepEqual(
    entries.filter((entry) => !entry.isFile() && !entry.isDirectory()).map((entry) => entry.name),
    [],
  );
  for (const entry of entries.filter((e) => e.isFile())) {
    const path = relative(out, join(entry.parentPath, entry.name));
    if (GENERATED.includes(path)) continue;
    assert.deepEqual(readFileSync(join(out, path)), readFileSync(join(repo, path)), path);
  }
});

test("Finder metadata is left out of the bundle", () => {
  const root = fixtureRepo();
  write(root, "skills/engineering/alpha/.DS_Store", "junk");
  const { out, result } = buildFixture(root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(out, "skills/engineering/alpha/.DS_Store")), false);
});

test("a symlink inside a skill fails the build", () => {
  const root = fixtureRepo();
  symlinkSync("../../../LICENSE", join(root, "skills/engineering/alpha/linked.md"));
  const { result } = buildFixture(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /skills\/engineering\/alpha\/linked\.md.*symlink/);
});

for (const linked of ["skills/enhanced/beta", "skills/enhanced"]) {
  test(`${linked} being a symlinked directory fails the build`, () => {
    const root = fixtureRepo();
    renameSync(join(root, linked), join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, linked));
    const { out, result } = buildFixture(root);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /skills\/enhanced\/beta.*symlink/);
    assert.equal(existsSync(out), false);
  });
}

test("an output directory with content in it is refused and left alone", () => {
  const out = tempDir();
  write(out, "keep.txt", "mine");
  const result = build("--out", out);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not empty/);
  assert.deepEqual(readdirSync(out), ["keep.txt"]);
});

// The build only catches a skill carrying one flag without the other. A skill
// carrying neither looks model-invoked to it, so every downstream skill is named
// here with the way it is meant to be reached.
const USER_INVOKED = [
  "implement-reviewed",
  "implement-spec-reviewed",
  "review-resolve",
  "review-resolve-spec",
  "setup-enhanced-workflows",
];
const MODEL_INVOKED = [
  "acceptance-audit",
  "change-review",
  "independent-review",
  "resolve-review",
  "review-and-resolve",
  "ticket-lifecycle",
];

function invocationFlags(name) {
  const dir = join(repo, "skills", "enhanced", name);
  const source = readFileSync(join(dir, "SKILL.md"), "utf8");
  const codex = parse(readFileSync(join(dir, "agents", "openai.yaml"), "utf8"));
  return {
    disableModelInvocation: parse(source.match(/^---\n([\s\S]*?)\n---/)[1])[
      "disable-model-invocation"
    ],
    allowImplicitInvocation: codex.policy?.allow_implicit_invocation,
  };
}

for (const name of USER_INVOKED) {
  test(`${name} is user-invoked: it carries both invocation flags`, () => {
    assert.deepEqual(invocationFlags(name), {
      disableModelInvocation: true,
      allowImplicitInvocation: false,
    });
  });
}

for (const name of MODEL_INVOKED) {
  test(`${name} is model-invoked: it carries neither invocation flag`, () => {
    assert.deepEqual(invocationFlags(name), {
      disableModelInvocation: undefined,
      allowImplicitInvocation: undefined,
    });
  });
}

test("every downstream skill is named as user-invoked or model-invoked", () => {
  assert.deepEqual(
    skillDirs(join(repo, "skills", "enhanced")),
    [...USER_INVOKED, ...MODEL_INVOKED].sort(),
  );
});

for (const [missing, flags, bucket] of [
  ["allow_implicit_invocation: false", { claudeHidden: true }, "enhanced"],
  ["disable-model-invocation: true", { codexHidden: true }, "enhanced"],
  ["allow_implicit_invocation: false", { claudeHidden: true }, "engineering"],
]) {
  test(`a user-invoked ${bucket} skill lacking \`${missing}\` fails the build`, () => {
    const root = fixtureRepo();
    const path = `skills/${bucket}/${bucket === "enhanced" ? "beta" : "alpha"}`;
    writeSkill(root, path, { name: path.split("/").at(-1), ...flags });
    const { out, result } = buildFixture(root);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`${path}: user-invoked but lacks \`${missing}\``), result.stderr);
    assert.equal(existsSync(out), false, "nothing is written when a check fails");
  });
}

test("a user-invoked skill with no agents/openai.yaml fails the build", () => {
  const root = fixtureRepo();
  rmSync(join(root, "skills/enhanced/beta/agents"), { recursive: true });
  const { result } = buildFixture(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /skills\/enhanced\/beta: user-invoked but lacks/);
});

test("two skills with one name fail the build", () => {
  const root = fixtureRepo();
  writeSkill(root, "skills/enhanced/beta", { name: "alpha" });
  const { result } = buildFixture(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /skills\/engineering\/alpha and skills\/enhanced\/beta are both named `alpha`/);
});

function readJson(root, path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

for (const [host, path] of [
  ["Antigravity", ".antigravity-plugin/plugin.json"],
  ["Cursor", ".cursor-plugin/plugin.json"],
]) {
  test(`the bundle carries a native ${host} manifest naming each skill once`, () => {
    const out = join(tempDir(), "bundle");
    assert.equal(build("--out", out).status, 0);

    const manifest = readJson(out, path);
    assert.equal(manifest.name, "enhanced-engineering-skills");
    assert.equal(manifest.license, "MIT");
    assert.deepEqual(
      [...manifest.skills].sort(),
      skillDirs(out).map((dir) => `./${dir}`),
    );
    assert.equal(new Set(manifest.skills).size, manifest.skills.length);
    // The release version is the publisher's to give, never invented by the build.
    assert.equal("version" in manifest, false);
  });

  test(`--version is written into the ${host} manifest only`, () => {
    const out = join(tempDir(), "bundle");
    assert.equal(build("--out", out, "--version", "1.2.3").status, 0);
    assert.equal(readJson(out, path).version, "1.2.3");
    assert.equal("version" in readJson(out, ".claude-plugin/marketplace.json").plugins[0], false);
  });
}

test("each host's manifest lists exactly the skills the marketplace entry does", () => {
  const out = join(tempDir(), "bundle");
  assert.equal(build("--out", out).status, 0);
  const listed = readJson(out, ".claude-plugin/marketplace.json").plugins[0].skills;
  assert.deepEqual(readJson(out, ".antigravity-plugin/plugin.json").skills, listed);
  assert.deepEqual(readJson(out, ".cursor-plugin/plugin.json").skills, listed);
});

/** Reads a zip with no help from the writer: every entry's path, mode and bytes. */
function readZip(file) {
  const zip = readFileSync(file);
  let end = zip.length - 22;
  while (zip.readUInt32LE(end) !== 0x06054b50) end--;
  const count = zip.readUInt16LE(end + 10);
  const entries = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const method = zip.readUInt16LE(at + 10);
    const packedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(data, data + packedSize);
    const bytes = method === 8 ? inflateRawSync(packed) : packed;
    assert.equal(bytes.length, size, name);
    entries.set(name, { mode, bytes });
    at += 46 + nameLength + extraLength;
  }
  return entries;
}

/** Files under `root` as sorted relative paths. */
function filesUnder(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

test("--zip-dir writes a release zip of the bundle and the sha256 of that zip", () => {
  const out = join(tempDir(), "bundle");
  const zips = tempDir();
  const result = build("--out", out, "--version", "1.2.3", "--zip-dir", zips);
  assert.equal(result.status, 0, result.stderr);

  const name = "enhanced-engineering-skills-1.2.3.zip";
  assert.deepEqual(readdirSync(zips).sort(), [name, `${name}.sha256`]);
  const digest = createHash("sha256").update(readFileSync(join(zips, name))).digest("hex");
  assert.equal(readFileSync(join(zips, `${name}.sha256`), "utf8"), `${digest}  ${name}\n`);

  const entries = readZip(join(zips, name));
  assert.deepEqual([...entries.keys()].sort(), filesUnder(out));
  for (const [path, { bytes }] of entries) {
    assert.deepEqual(bytes, readFileSync(join(out, path)), path);
  }
});

test("the same bundle zips to the same bytes, so a digest names one release", () => {
  const digests = [1, 2].map(() => {
    const zips = tempDir();
    const result = build("--out", join(tempDir(), "bundle"), "--version", "1.2.3", "--zip-dir", zips);
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(join(zips, "enhanced-engineering-skills-1.2.3.zip.sha256"), "utf8");
  });
  assert.equal(digests[0], digests[1]);
});

test("a zipped script keeps its executable bit", () => {
  const root = fixtureRepo();
  write(root, "skills/enhanced/beta/scripts/run.sh", "#!/bin/sh\n");
  chmodSync(join(root, "skills/enhanced/beta/scripts/run.sh"), 0o755);
  const zips = tempDir();
  const result = build("--root", root, "--out", join(tempDir(), "bundle"), "--version", "1.0.0", "--zip-dir", zips);
  assert.equal(result.status, 0, result.stderr);
  const entries = readZip(join(zips, "enhanced-engineering-skills-1.0.0.zip"));
  assert.equal(entries.get("skills/enhanced/beta/scripts/run.sh").mode & 0o777, 0o755);
  assert.equal(entries.get("skills/enhanced/beta/SKILL.md").mode & 0o777, 0o644);
});

test("--zip-dir without --version is refused before anything is written", () => {
  const out = join(tempDir(), "bundle");
  const result = build("--out", out, "--zip-dir", tempDir());
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--zip-dir needs --version/);
  assert.equal(existsSync(out), false);
});

for (const bad of ["", "v1.2.3", "1.2", "../1.2.3", "1.2.3 "]) {
  test(`--version ${JSON.stringify(bad)} is refused`, () => {
    const out = join(tempDir(), "bundle");
    const result = build("--out", out, "--version", bad);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--version must be/);
    assert.equal(existsSync(out), false);
  });
}
