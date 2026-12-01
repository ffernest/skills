// Seam: the helper CLI, run as a process. Reports are committed and refusals are
// logged, so no credential may reach either, or be left in the run folder.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { envelope, fakeClaude } from "./fixtures/fake-claude.mjs";
import {
  blocked,
  cli,
  cliWith,
  fixtureRepo,
  internal,
  prepare,
  recorded,
  replyFor,
  report,
  runWith,
  scriptedAdapter,
} from "./fixtures/review-harness.mjs";

// Made up, and assembled here so that no scanner takes this file for a leak.
const SHAPED = [
  ["an Anthropic API key", ["sk", "ant", "api03", "Zq7".repeat(12)].join("-")],
  ["an OpenAI API key", ["sk", "proj", "Zq7".repeat(14)].join("-")],
  ["an AWS access key ID", `AKIA${"Q7XZ".repeat(4)}`],
  ["a GitHub token", `ghp_${"Zq7".repeat(12)}`],
  ["a GitHub token", `github_pat_${"Zq7_".repeat(15)}`],
  ["a Slack token", ["xoxb", "1234567890", "Zq7Zq7Zq7Zq7"].join("-")],
  ["a Google API key", `AIza${"Zq7".repeat(11)}Zq`],
  ["a private key", ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ")],
  ["a JSON web token", ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "Zq7".repeat(8)].join(".")],
];
const KEY = SHAPED[0][1];

const leaking = (text) => report({ limitations: [`The config holds ${text}.`] });

/** Every file under `root`, as text, apart from git's own. */
const contents = (root) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes("/.git"))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));

function assertNowhere(secret, { repo, prepared, result }) {
  assert.ok(!JSON.stringify(result.json).includes(secret), "the CLI printed it");
  for (const root of [repo, prepared.runDir]) {
    assert.ok(!contents(root).some((text) => text.includes(secret)), `a file in ${root} holds it`);
  }
}

for (const [kind, secret] of SHAPED) {
  test(`a report carrying ${kind} (${secret.slice(0, 4)}) is rejected and kept nowhere`, () => {
    const repo = fixtureRepo();
    const prepared = prepare(repo);
    const result = runWith(repo, prepared, scriptedAdapter({ reply: leaking(secret) }));

    blocked(result, "report-secret");
    assert.deepEqual(result.json.details, [`it holds what looks like ${kind}`]);
    assert.deepEqual(recorded(repo), []);
    assertNowhere(secret, { repo, prepared, result });
  });
}

test("a report carrying the value of a secret environment variable is rejected", () => {
  const repo = fixtureRepo({ config: internal() });
  const prepared = prepare(repo);
  const env = { SERVICE_PASSWORD: "correct-horse-battery-staple" };
  writeFileSync(prepared.reportPath, replyFor(prepared, leaking(env.SERVICE_PASSWORD)));

  const result = cliWith(env, repo, "record", "--run-dir", prepared.runDir);
  blocked(result, "report-secret");
  assert.deepEqual(result.json.details, ["it holds the value of $SERVICE_PASSWORD"]);
  assertNowhere(env.SERVICE_PASSWORD, { repo, prepared, result });
});

test("a secret that begins like a path is still a secret", () => {
  const repo = fixtureRepo({ config: internal() });
  const prepared = prepare(repo);
  const env = { AWS_SECRET_ACCESS_KEY: `/${"Zq7+".repeat(9)}Zq7` };
  writeFileSync(prepared.reportPath, replyFor(prepared, leaking(env.AWS_SECRET_ACCESS_KEY)));

  const result = cliWith(env, repo, "record", "--run-dir", prepared.runDir);
  blocked(result, "report-secret");
  assertNowhere(env.AWS_SECRET_ACCESS_KEY, { repo, prepared, result });
});

test("a path or a plain setting in the environment is not taken for a secret", () => {
  const repo = fixtureRepo({ config: internal() });
  const prepared = prepare(repo);
  const env = {
    IDENTITY_TOKEN_FILE: "/var/run/secrets/identity-token",
    MAX_THINKING_TOKENS: "1000000000000",
    KEYBOARD_LAYOUT: "dvorak-programmer",
  };
  const text = Object.values(env).join(" ");
  writeFileSync(prepared.reportPath, replyFor(prepared, leaking(text)));

  const result = cliWith(env, repo, "record", "--run-dir", prepared.runDir);
  assert.equal(result.status, 0, JSON.stringify(result.json, null, 2));
});

const escaped = (text) =>
  [...text].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");

for (const [name, reply] of [
  ["hidden behind JSON escapes", (run) => replyFor(run, leaking("HERE")).replace("HERE", escaped(KEY))],
  ["in a reply that is not JSON", () => `${KEY} is what I found`],
  ["as a field name", (run) => replyFor(run, report({ [KEY]: true }))],
]) {
  test(`a subagent's secret ${name} is deleted, not moved aside`, () => {
    const repo = fixtureRepo({ config: internal() });
    const prepared = prepare(repo);
    writeFileSync(prepared.reportPath, reply(prepared));

    const result = cli(repo, "record", "--run-dir", prepared.runDir);
    blocked(result, "report-secret");
    assert.equal(result.json.attemptsLeft, 2);
    assert.equal(existsSync(prepared.reportPath), false);
    assertNowhere(KEY, { repo, prepared, result });
  });
}

for (const [name, plan] of [
  ["on stderr as it fails", { stderr: `auth failed for ${KEY}\n`, exit: 1 }],
  ["on stdout as it fails", { stdout: `auth failed for ${KEY}\n`, exit: 1 }],
  ["in an error result", { stdout: envelope("m", null, { is_error: true, result: KEY }) }],
  ["in output that is not JSON", { stdout: `${KEY} {` }],
]) {
  test(`a key that claude prints ${name} is not repeated or stored`, () => {
    const repo = fixtureRepo({
      config: {
        version: 1,
        authorizedAdapters: ["claude-p"],
        reviewer: { mode: "external-cli", adapter: "claude-p", model: "claude-haiku-5-5" },
      },
    });
    const prepared = prepare(repo);

    const result = fakeClaude(plan).run(repo, prepared);
    assert.equal(result.status, 3, JSON.stringify(result.json, null, 2));
    assertNowhere(KEY, { repo, prepared, result });
  });
}
