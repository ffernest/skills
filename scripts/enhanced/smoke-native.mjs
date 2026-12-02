#!/usr/bin/env node
// Checks the bundle's Antigravity and Cursor routes, one target at a time.
//
//   node scripts/enhanced/smoke-native.mjs [target...] [--source <git url> --ref <ref>]
//
// antigravity            validation of the directory and the release zip, then a
//                        native install, upgrade and rollback in a throwaway home.
//                        Needs `agy`; no login, no model.
// cursor-skills          the skills.sh route into a disposable workspace, then an
//                        upgrade and a rollback. Needs network for npx; no login.
// antigravity-workspace  the skills in a workspace's `.agents/skills`, read back
//                        with `/skills`. Needs a logged-in `agy` and its real
//                        home (read, never written); no model call.
// cursor-plugin          `cursor-agent --plugin-dir`. Needs a logged-in
//                        `cursor-agent` and its real home; one cheap model call.
//
// cursor-published       the skills.sh route from a published git ref, into a
//                        disposable workspace (design T23, fresh install). Needs
//                        --source (an http or https git URL) and --ref, and
//                        network for npx; no login.
//
// The default is the two targets that need no login. The last two are the live
// checks (design seam 3) and run on a person's machine.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { parse } from "yaml";

const PLUGIN = "enhanced-engineering-skills";
// The skills.sh version the behaviour below was verified on.
const SKILLS_CLI = "skills@1.10.0";
const TIMEOUT_MS = 180_000;
// A skill present in the bundle, dropped by the upgrade so that its removal shows.
const DROPPED = "wait-what";
const MARKER = "upgrade-marker";
const CURSOR_MODEL = process.env.CURSOR_MODEL ?? "gpt-5.3-codex-low";

const { values: options, positionals: targets } = parseArgs({
  options: { source: { type: "string" }, ref: { type: "string" } },
  allowPositionals: true,
});
if (targets.length === 0) targets.push("antigravity", "cursor-skills");

const scratch = mkdtempSync(join(tmpdir(), "native-smoke-"));
const here = dirname(fileURLToPath(import.meta.url));
let sequence = 0;

function fresh(label) {
  const dir = join(scratch, `${label}-${++sequence}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Nothing is inherited but PATH, so no real home, config or login leaks in. The
// live targets pass the real HOME on purpose.
const defaultHome = join(scratch, "home");
mkdirSync(defaultHome);

function run(command, args, { cwd = scratch, env = {} } = {}) {
  const pending = promisify(execFile)(command, args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: defaultHome, ...env },
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  pending.child.stdin.end();
  return pending;
}

/** Builds the bundle, and its release zip too when `zipDir` is given. */
async function build(version, zipDir) {
  const out = join(fresh("bundle"), "bundle");
  const zip = zipDir ? ["--zip-dir", zipDir] : [];
  await run(process.execPath, [join(here, "build-bundle.mjs"), "--out", out, "--version", version, ...zip]);
  return out;
}

/** The skill folders a bundle names, as the manifests spell them (`./skills/...`). */
function skillPaths(bundle) {
  const marketplace = JSON.parse(readFileSync(join(bundle, ".claude-plugin", "marketplace.json"), "utf8"));
  return marketplace.plugins[0].skills;
}

function frontmatter(skillDir) {
  const source = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  return parse(source.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
}

function skillNames(bundle) {
  return skillPaths(bundle).map((path) => frontmatter(join(bundle, path)).name);
}

/** The bundle after an upgrade: one skill gone, one skill changed, a new version. */
function upgraded(bundle, version) {
  const out = join(fresh("upgraded"), "bundle");
  cpSync(bundle, out, { recursive: true });
  const dropped = skillPaths(out).find((path) => path.endsWith(`/${DROPPED}`));
  assert.ok(dropped, `${DROPPED} is not in the bundle, so the upgrade has nothing to drop`);
  rmSync(join(out, dropped), { recursive: true });
  for (const manifest of [
    ".claude-plugin/marketplace.json",
    ".antigravity-plugin/plugin.json",
    ".cursor-plugin/plugin.json",
  ]) {
    const path = join(out, manifest);
    const json = JSON.parse(readFileSync(path, "utf8"));
    const plugin = json.plugins ? json.plugins[0] : json;
    plugin.skills = plugin.skills.filter((skill) => skill !== dropped);
    if (!json.plugins) plugin.version = version;
    writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`);
  }
  appendFileSync(join(out, "skills/engineering/tdd/SKILL.md"), `\n${MARKER}\n`);
  return out;
}

const sorted = (list) => [...list].sort();
const tddOf = (root) => readFileSync(join(root, "skills/engineering/tdd/SKILL.md"), "utf8");

async function checkAntigravity() {
  const zipDir = fresh("zips");
  const v1 = await build("0.0.1", zipDir);
  const v2 = upgraded(v1, "0.0.2");
  const names = sorted(skillNames(v1));
  const afterUpgrade = sorted(names.filter((name) => name !== DROPPED));

  const report = JSON.parse(
    (await run("agy", ["plugin", "validate", v1, "--strict", "--json"])).stdout,
  );
  assert.equal(report.components.skills, names.length, "antigravity: validate counts a different skill set");
  assert.deepEqual(
    report.findings.filter((finding) => finding.severity !== "note"),
    [],
  );

  const zip = join(zipDir, `${PLUGIN}-0.0.1.zip`);
  const digest = createHash("sha256").update(readFileSync(zip)).digest("hex");
  assert.equal(readFileSync(`${zip}.sha256`, "utf8"), `${digest}  ${PLUGIN}-0.0.1.zip\n`);
  const zipReport = JSON.parse(
    (await run("agy", ["plugin", "validate", zip, "--strict", "--json"])).stdout,
  );
  assert.equal(zipReport.components.skills, names.length, "antigravity: the zip holds a different skill set");

  const env = { HOME: fresh("agy-home") };
  /** The installed plugins and the one plugin folder on disk. */
  async function installed() {
    const list = JSON.parse((await run("agy", ["plugin", "list", "--json"], { env })).stdout);
    const folders = readdirSync(join(env.HOME, ".gemini", "config", "plugins"));
    return { list, folders };
  }
  /** Installs `bundle` and checks the one plugin that results. */
  async function assertInstalled(bundle, version, expected, label) {
    const { stdout } = await run("agy", ["plugin", "install", bundle], { env });
    // Only a reinstall replaces something, so no second copy can have been made.
    assert.equal(
      stdout.includes("replaced existing installation"),
      label !== "install",
      `antigravity ${label}: unexpected install message`,
    );
    const { list, folders } = await installed();
    assert.equal(list.length, 1, `antigravity ${label}: ${list.length} plugins installed`);
    assert.deepEqual(folders, [PLUGIN], `antigravity ${label}: plugin folders`);
    assert.equal(list[0].name, PLUGIN);
    assert.equal(list[0].version, version);
    assert.deepEqual(sorted(list[0].skills), expected, `antigravity ${label}: not each skill exactly once`);
    assert.equal(
      tddOf(list[0].path).includes(MARKER),
      bundle === v2,
      `antigravity ${label}: the installed tdd is not ${bundle === v2 ? "the upgraded" : "the original"} copy`,
    );
  }
  await assertInstalled(v1, "0.0.1", names, "install");
  await assertInstalled(v2, "0.0.2", afterUpgrade, "upgrade");
  await assertInstalled(v1, "0.0.1", names, "rollback");
  await run("agy", ["plugin", "uninstall", PLUGIN], { env });
  assert.deepEqual((await installed()).list, []);
  return `${names.length} skills validated, zipped (sha256 ${digest.slice(0, 12)}...), installed, upgraded and rolled back once each`;
}

async function checkCursorSkills() {
  const v1 = await build("0.0.1");
  const v2 = upgraded(v1, "0.0.2");
  const names = sorted(skillNames(v1));
  const afterUpgrade = sorted(names.filter((name) => name !== DROPPED));

  const workspace = fresh("cursor-workspace");
  await run("git", ["init", "-q", workspace]);
  const env = { HOME: fresh("cursor-home") };
  const skills = (...args) =>
    run("npx", ["--yes", SKILLS_CLI, ...args], { cwd: workspace, env });
  const installedSkills = () => sorted(readdirSync(join(workspace, ".agents", "skills")));
  const installedTdd = () => readFileSync(join(workspace, ".agents", "skills", "tdd", "SKILL.md"), "utf8");

  await skills("add", v1, "-a", "cursor", "-y");
  assert.deepEqual(installedSkills(), names, "cursor: the install is not each skill exactly once");

  await skills("add", v2, "-a", "cursor", "-y");
  assert.ok(installedTdd().includes(MARKER), "cursor: the upgrade left the old tdd");
  // `add` overwrites what changed and leaves what was dropped, which then needs `remove`.
  assert.deepEqual(
    installedSkills().filter((name) => name !== DROPPED),
    afterUpgrade,
    "cursor: the upgrade left a skill missing or doubled",
  );
  await skills("remove", DROPPED, "-y");
  assert.deepEqual(installedSkills(), afterUpgrade, "cursor: the upgrade is not each skill exactly once");

  await skills("add", v1, "-a", "cursor", "-y");
  assert.deepEqual(installedSkills(), names, "cursor: the rollback is not each skill exactly once");
  assert.ok(!installedTdd().includes(MARKER), "cursor: the rollback kept the upgraded tdd");
  return `${names.length} skills installed, upgraded (a dropped skill needs \`skills remove\`) and rolled back once each`;
}

async function checkCursorPublished() {
  assert.ok(options.source && options.ref, "cursor-published needs --source and --ref");
  // What the ref holds is the expectation: the install must be exactly it, once each.
  const published = join(fresh("published"), "ref");
  await run("git", ["clone", "--quiet", "--branch", options.ref, options.source, published]);
  const names = sorted(skillNames(published));
  const workspace = fresh("cursor-workspace");
  await run("git", ["init", "-q", workspace]);
  await run("npx", ["--yes", SKILLS_CLI, "add", `${options.source}#${options.ref}`, "-a", "cursor", "-y"], {
    cwd: workspace,
    env: { HOME: fresh("cursor-home") },
  });
  const installed = sorted(readdirSync(join(workspace, ".agents", "skills")));
  assert.deepEqual(installed, names, "cursor: the published install is not each skill exactly once");
  return `${names.length} skills installed from ${options.ref}, each once`;
}

/** Skill names from `agy -p /skills`, one "name<TAB>description" line each. */
async function agySkillNames(cwd) {
  const { stdout } = await run("agy", ["--print-timeout", "90s", "-p", "/skills"], {
    cwd,
    env: { HOME: process.env.HOME },
  });
  return stdout.split("\n").filter((line) => line.includes("\t")).map((line) => line.split("\t")[0]);
}

async function checkAntigravityWorkspace() {
  const bundle = await build("0.0.1");
  const names = sorted(skillNames(bundle));
  const before = fresh("agy-before");
  await run("git", ["init", "-q", before]);
  const control = await agySkillNames(before);

  const workspace = fresh("agy-workspace");
  await run("git", ["init", "-q", workspace]);
  for (const path of skillPaths(bundle)) {
    cpSync(join(bundle, path), join(workspace, ".agents", "skills", path.split("/").at(-1)), { recursive: true });
  }
  const listed = await agySkillNames(workspace);
  // A skill the user already has globally cannot show the workspace was read, so
  // the proof is the ones the control run lacked.
  const added = names.filter((name) => !control.includes(name));
  assert.ok(added.length > 0, "antigravity: every bundled skill is already installed globally, so nothing is proved");
  for (const name of names) {
    assert.equal(listed.filter((n) => n === name).length, 1, `antigravity: ${name} is not listed exactly once`);
  }
  return `${added.length} of ${names.length} skills found in the workspace that the control run lacked`;
}

async function modelVisible(cwd, candidates, extraFlags) {
  const { stdout } = await run(
    "cursor-agent",
    [
      "-p",
      `Without running any tools, list the exact names of every skill available to you whose name is one of: ${candidates.join(", ")}. One per line, nothing else.`,
      "--model",
      CURSOR_MODEL,
      "--output-format",
      "json",
      "--trust",
      "--mode",
      "ask",
      ...extraFlags,
    ],
    { cwd, env: { HOME: process.env.HOME } },
  );
  return JSON.parse(stdout).result.split("\n").map((line) => line.trim()).filter(Boolean);
}

async function checkCursorPlugin() {
  const bundle = await build("0.0.1");
  const downstream = readdirSync(join(bundle, "skills", "enhanced"));
  const userInvoked = downstream.filter(
    (name) => frontmatter(join(bundle, "skills", "enhanced", name))["disable-model-invocation"] === true,
  );
  const workspace = fresh("cursor-plugin");
  await run("git", ["init", "-q", workspace]);

  const control = await modelVisible(workspace, downstream, []);
  const loaded = await modelVisible(workspace, downstream, ["--plugin-dir", bundle]);
  const expected = downstream.filter((name) => !userInvoked.includes(name) && !control.includes(name));
  assert.ok(expected.length > 0, "cursor: every model-invoked skill is already installed globally, so nothing is proved");
  assert.deepEqual(sorted(expected.filter((name) => !loaded.includes(name))), [], "cursor: the plugin did not load a skill");
  assert.deepEqual(loaded.filter((name) => userInvoked.includes(name)), [], "cursor: the model can see a user-invoked skill");
  return `${expected.length} model-invoked skills loaded from the plugin, none of the ${userInvoked.length} user-invoked ones shown to the model`;
}

const checks = {
  antigravity: checkAntigravity,
  "cursor-skills": checkCursorSkills,
  "antigravity-workspace": checkAntigravityWorkspace,
  "cursor-plugin": checkCursorPlugin,
  "cursor-published": checkCursorPublished,
};

try {
  for (const target of targets) {
    assert.ok(checks[target], `unknown target ${target}`);
    console.log(`${target}: ${await checks[target]()}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
