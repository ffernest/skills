// Seam: the bundle build, run as a process. Tests assert only on exit codes,
// output and files. What a harness loads is smoke-install.mjs's job.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
import { tmpdir } from "node:os";
import { join, relative, dirname } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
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
    if (path === ".claude-plugin/marketplace.json") continue;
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
