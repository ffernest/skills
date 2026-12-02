#!/usr/bin/env node
// Builds the bundle, installs it into throwaway homes, and checks what each
// harness loads and what it shows its model. Needs no credentials and spends no
// tokens: Claude Code talks to a local stub that records each request, and
// Codex renders its prompt offline.
//
//   node scripts/enhanced/smoke-install.mjs [claude] [codex] [--source <git url> --ref <ref>]
//
// With --source and --ref it installs from that published git ref (a branch or a
// tag) instead of a bundle built here, and checks what the ref's own manifest
// says it holds. The source must be an https or http git URL: Claude Code and
// Codex both refuse a file:// one.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { parse } from "yaml";

const PLUGIN = "enhanced-engineering-skills";
const ID = `${PLUGIN}@enhanced-skills`;
// Each user-invoked orchestrator, with a sentence found only in its body, never
// in its description.
const ORCHESTRATORS = [
  { name: "review-resolve", body: "`audit` and `reopen` leave source files as they are" },
  { name: "implement-reviewed", body: "You implement the ticket yourself" },
  { name: "implement-spec-reviewed", body: "A run of a whole spec has three phases" },
  { name: "review-resolve-spec", body: "`spec-repair-status --run-dir <baseline runDir>`" },
  { name: "setup-enhanced-workflows", body: "This is a prompt-driven skill around a deterministic helper." },
];
const CLI = "skills/enhanced/independent-review/scripts/cli.mjs";
const TIMEOUT_MS = 120_000;

const { values: options, positionals: harnesses } = parseArgs({
  options: { source: { type: "string" }, ref: { type: "string" } },
  allowPositionals: true,
});
if (Boolean(options.source) !== Boolean(options.ref)) {
  console.error("--source and --ref go together");
  process.exit(2);
}
if (harnesses.length === 0) harnesses.push("claude", "codex");

const scratch = mkdtempSync(join(tmpdir(), "bundle-smoke-"));
// A release's gate passes the bundle it will publish, so the install is checked on
// that artifact and not on a rebuild of it.
const bundle = process.env.RELEASE_BUNDLE ?? join(scratch, "bundle");
const cwd = join(scratch, "work");
mkdirSync(cwd);

/** Nothing is inherited but PATH, so no real home, config or credential leaks in. */
function isolatedEnv(harness, extra) {
  const home = join(scratch, harness, "home");
  const config = join(scratch, harness, "config");
  mkdirSync(home, { recursive: true });
  mkdirSync(config, { recursive: true });
  return { PATH: process.env.PATH, HOME: home, ...extra(config) };
}

function run(command, args, env) {
  const pending = promisify(execFile)(command, args, {
    cwd,
    env,
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  pending.child.stdin.end();
  return pending;
}

/** Each skill's name and whether each harness's flag hides it from the model. */
function bundledSkills() {
  const marketplace = JSON.parse(
    readFileSync(join(bundle, ".claude-plugin", "marketplace.json"), "utf8"),
  );
  return marketplace.plugins[0].skills.map((path) => {
    const source = readFileSync(join(bundle, path, "SKILL.md"), "utf8");
    const meta = parse(source.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1]);
    return { name: meta.name, userInvoked: meta["disable-model-invocation"] === true };
  });
}

/** Runs the helper CLI from the harness's own installed copy, outside any node_modules. */
async function assertInstalledCliRuns(harness) {
  const config = join(scratch, harness, "config");
  const installed = readdirSync(config, { recursive: true }).filter((path) =>
    path.endsWith(CLI),
  );
  assert.ok(installed.length > 0, `${harness}: the install holds no ${CLI}`);
  for (const path of installed) {
    // With no command it must load every module, then report a usage error.
    const error = await run(process.execPath, [join(config, path)], {
      PATH: process.env.PATH,
    }).then(
      () => assert.fail(`${harness}: the CLI accepted an empty command line`),
      (failure) => failure,
    );
    assert.equal(error.code, 2, `${harness}: ${error.stderr}`);
    assert.equal(JSON.parse(error.stdout).reason, "usage");
  }
}

/** The plugin's entries in a rendered "- plugin:skill: description" list. */
function listedSkills(text) {
  return [...text.matchAll(new RegExp(`^- ${PLUGIN}:([a-z0-9-]+)(?=:|$)`, "gm"))].map(
    (match) => match[1],
  );
}

function textBlocks(messages) {
  return messages.flatMap(({ content }) =>
    typeof content === "string" ? [content] : content.map((block) => block.text ?? ""),
  );
}

function assertModelSees(blocks, skills, harness) {
  for (const { name } of ORCHESTRATORS) {
    assert.ok(!blocks.join("\n").includes(name), `${harness}: the model can see ${name}`);
  }
  assert.deepEqual(
    blocks.flatMap(listedSkills).sort(),
    skills.filter((s) => !s.userInvoked).map((s) => s.name).sort(),
    `${harness}: the model's list is not each model-invoked skill exactly once`,
  );
}

async function checkClaude(skills) {
  const requests = [];
  const stub = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      // Only /v1/messages reaches a model. count_tokens merely sizes text.
      if (request.method === "POST" && /^\/v1\/messages(\?|$)/.test(request.url)) {
        requests.push(JSON.parse(body));
      }
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        `{"type":"error","error":{"type":"invalid_request_error","message":"stub"}}`,
      );
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const env = isolatedEnv("claude", (config) => ({
    CLAUDE_CONFIG_DIR: config,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ANTHROPIC_API_KEY: "sk-ant-not-a-real-key",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${stub.address().port}`,
  }));

  /** Sends one prompt and returns what the model would have received. */
  async function prompt(text) {
    requests.length = 0;
    // The stub rejects every request, so the command itself must fail.
    await run("claude", ["-p", text, "--model", "claude-haiku-4-5"], env).catch(() => {});
    assert.ok(requests.length > 0, `claude: no model request for ${JSON.stringify(text)}`);
    return textBlocks(requests.at(-1).messages);
  }

  try {
    await run(
      "claude",
      ["plugin", "marketplace", "add", options.source ? `${options.source}#${options.ref}` : bundle],
      env,
    );
    await run("claude", ["plugin", "install", ID], env);

    const { stdout } = await run("claude", ["plugin", "details", ID], env);
    const inventory = stdout.match(/Skills \(\d+\)\s+(.+)/)?.[1].split(", ") ?? [];
    assert.deepEqual(
      inventory.sort(),
      skills.map((s) => s.name).sort(),
      "claude: the installed plugin does not load each bundled skill exactly once",
    );

    assertModelSees(await prompt("hi"), skills, "claude");

    for (const { name, body } of ORCHESTRATORS) {
      const invoked = await prompt(`/${PLUGIN}:${name}`);
      assert.ok(
        invoked.join("\n").includes(body),
        `claude: typing /${PLUGIN}:${name} did not load the skill`,
      );
    }
  } finally {
    stub.closeAllConnections();
    stub.close();
  }
}

/** Asks Codex's app server for every skill it has loaded, hidden ones included. */
async function codexLoadedSkills(env) {
  const server = spawn("codex", ["app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
  const timer = setTimeout(() => server.kill(), TIMEOUT_MS);
  const send = (message) => server.stdin.write(`${JSON.stringify(message)}\n`);
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "smoke", version: "0" } } });
    for await (const line of createInterface({ input: server.stdout })) {
      const message = JSON.parse(line);
      if (message.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "skills/list", params: { cwds: [cwd], forceReload: true } });
      }
      if (message.id === 2) {
        assert.ok(message.result, `codex: skills/list failed: ${line}`);
        assert.deepEqual(message.result.data.flatMap((entry) => entry.errors), []);
        return message.result.data.flatMap((entry) => entry.skills);
      }
    }
    throw new Error("codex: app-server closed without listing skills");
  } finally {
    clearTimeout(timer);
    server.kill();
  }
}

async function checkCodex(skills) {
  const env = isolatedEnv("codex", (config) => ({ CODEX_HOME: config }));
  await run(
    "codex",
    ["plugin", "marketplace", "add", ...(options.source ? [options.source, "--ref", options.ref] : [bundle])],
    env,
  );
  await run("codex", ["plugin", "add", ID], env);

  const loaded = await codexLoadedSkills(env);
  assert.deepEqual(
    loaded.filter((s) => s.pluginId === ID && s.enabled).map((s) => s.name).sort(),
    skills.map((s) => `${PLUGIN}:${s.name}`).sort(),
    "codex: the installed plugin does not load each bundled skill exactly once",
  );

  const { stdout } = await run("codex", ["debug", "prompt-input", "hi"], env);
  const blocks = textBlocks(JSON.parse(stdout).filter((item) => item.content));
  assertModelSees(blocks, skills, "codex");
}

try {
  if (options.source) {
    // What the ref holds is the expectation: the installs must load exactly it.
    await run("git", ["clone", "--quiet", "--branch", options.ref, options.source, bundle], process.env);
  } else if (!process.env.RELEASE_BUNDLE) {
    await run(
      process.execPath,
      [join(dirname(fileURLToPath(import.meta.url)), "build-bundle.mjs"), "--out", bundle],
      process.env,
    );
  }
  const skills = bundledSkills();
  for (const { name } of ORCHESTRATORS) {
    assert.ok(
      skills.some((s) => s.name === name && s.userInvoked),
      `${name} is missing from the bundle or not user-invoked`,
    );
  }
  for (const harness of harnesses) {
    const check = { claude: checkClaude, codex: checkCodex }[harness];
    assert.ok(check, `unknown harness ${harness}`);
    const { stdout } = await run(harness, ["--version"], { PATH: process.env.PATH, HOME: scratch });
    await check(skills);
    await assertInstalledCliRuns(harness);
    console.log(`${harness} (${stdout.trim()})${options.source ? ` from ${options.ref}` : ""}: ${skills.length} skills loaded once each, user-invoked ones hidden from the model`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
