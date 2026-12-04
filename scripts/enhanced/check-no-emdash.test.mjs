// Seam: the em-dash check, run as a process against a fixture git repository.
// Tests assert only on exit codes and the JSON it prints.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, write } from "./fixtures/git-fixture.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-no-emdash.mjs");
const DASH = "\u2014";

const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A tracked tree holding the given files. */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), "emdash-test-"));
  temps.push(root);
  git(root, "init", "-q");
  for (const [path, content] of Object.entries(files)) write(root, path, content);
  git(root, "add", "-A");
  return root;
}

function check(root) {
  const result = spawnSync(process.execPath, [script, "--root", root], { encoding: "utf8" });
  return { status: result.status, report: result.stdout ? JSON.parse(result.stdout) : null };
}

test("prose without an em-dash passes", () => {
  const { status, report } = check(repo({ "docs/a.md": "A comma, a colon: and (parentheses) and a hyphen-ated word.\n" }));
  assert.equal(status, 0);
  assert.deepEqual(report, { ok: true, found: [] });
});

test("an em-dash in a doc, a skill, a script comment or a manifest fails and names the file and line", () => {
  const root = repo({
    "docs/a.md": `Fine.\nA break ${DASH} here.\n`,
    "skills/enhanced/x/SKILL.md": `${DASH} leading\n`,
    "scripts/enhanced/x.mjs": `// a comment ${DASH} with one\nexport {};\n`,
    ".claude-plugin/marketplace.json": `{"description": "a ${DASH} b"}\n`,
  });
  const { status, report } = check(root);
  assert.equal(status, 1);
  assert.deepEqual(
    report.found.map(({ file, line }) => `${file}:${line}`).sort(),
    [".claude-plugin/marketplace.json:1", "docs/a.md:2", "scripts/enhanced/x.mjs:1", "skills/enhanced/x/SKILL.md:1"],
  );
});

test("the generated CHANGELOG and lockfile, and files that are not text, are left alone", () => {
  const { status } = check(
    repo({
      "CHANGELOG.md": `## 1.0.0 ${DASH} first\n`,
      "package-lock.json": `{"x": "${DASH}"}\n`,
      "assets/logo.png": `binary ${DASH}\n`,
    }),
  );
  assert.equal(status, 0);
});

test("a new file that is not added yet is scanned, so the check fails before the commit and not after it", () => {
  const root = repo({ "docs/a.md": "Clean.\n" });
  write(root, "docs/draft.md", `Draft ${DASH} not added.\n`);
  const { status, report } = check(root);
  assert.equal(status, 1);
  assert.deepEqual(report.found, [{ file: "docs/draft.md", line: 1 }]);
});

test("a gitignored file is not scanned", () => {
  const root = repo({ ".gitignore": "scratch/\n", "docs/a.md": "Clean.\n" });
  write(root, "scratch/notes.md", `Notes ${DASH} private.\n`);
  assert.equal(check(root).status, 0);
});

test("a directory that is not a git repository is a usage error", () => {
  const root = mkdtempSync(join(tmpdir(), "emdash-test-"));
  temps.push(root);
  assert.equal(check(root).status, 2);
});
