// Seam: the shipped skills as files. Approving a waiver, a deferral, a new
// ticket or more review rounds is the user's alone, so no model-invoked skill may
// carry the command that records one, and the user-invoked orchestrator that
// asks the user must.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const enhanced = join(here, "..", "..", "skills", "enhanced");

/** Every file of every enhanced skill that a model reads: its SKILL.md and its docs. */
function skills() {
  return readdirSync(enhanced, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => {
      const dir = join(enhanced, name);
      const source = readFileSync(join(dir, "SKILL.md"), "utf8");
      const meta = parse(source.match(/^---\n([\s\S]*?)\n---/)[1]);
      const text = readdirSync(dir, { recursive: true })
        .filter((path) => path.endsWith(".md"))
        .map((path) => readFileSync(join(dir, path), "utf8"))
        .join("\n");
      return { name, userInvoked: meta["disable-model-invocation"] === true, text };
    });
}

const APPROVAL = /gate-approve/;

test("no model-invoked skill carries an approval command", () => {
  const offenders = skills()
    .filter(({ userInvoked, text }) => !userInvoked && APPROVAL.test(text))
    .map(({ name }) => name);
  assert.deepEqual(offenders, []);
});

test("the user-invoked review-resolve asks for each kind of approval", () => {
  const { text, userInvoked } = skills().find(({ name }) => name === "review-resolve");
  assert.equal(userInvoked, true);
  for (const kind of ["waiver", "deferral", "extension"]) {
    assert.match(text, new RegExp(`gate-approve[^\\n]*--kind ${kind}`));
  }
});

test("the loop's skill tells the model it approves nothing", () => {
  const { text } = skills().find(({ name }) => name === "review-and-resolve");
  assert.match(text, /You approve nothing/);
  assert.match(text, /waiver[^.]*deferral[^.]*new ticket[^.]*round budget/);
});
