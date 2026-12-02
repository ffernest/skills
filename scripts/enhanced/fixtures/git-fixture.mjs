// A small git repository shaped like this one, for the merge rehearsal and the
// release publisher: an upstream tip (`upstream-main`), its mirror
// (`upstream-sync`), and a downstream `develop` that only adds files.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export function git(repo, ...args) {
  const result = spawnSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    { cwd: repo, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export function skill(root, path, name, extra = "") {
  write(root, `${path}/SKILL.md`, `---\nname: ${name}\ndescription: Fixture skill.\n---\n\nBody of ${name}.${extra}\n`);
  write(root, `${path}/agents/openai.yaml`, `interface:\n  display_name: "${name}"\n`);
}

export function commit(repo, message) {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

/**
 * Upstream at one commit, `upstream-sync` and `upstream-main` on it, and
 * `develop` one commit ahead with a downstream skill added. HEAD is `develop`.
 */
export function makeRepo(temps) {
  const repo = mkdtempSync(join(tmpdir(), "release-fixture-"));
  temps.push(repo);
  git(repo, "init", "-q", "-b", "upstream-main");
  git(repo, "config", "user.name", "Fixture");
  git(repo, "config", "user.email", "fixture@example.com");
  write(repo, "LICENSE", "MIT\n");
  write(repo, ".claude-plugin/plugin.json", JSON.stringify({ name: "up", version: "1.0.0", skills: ["./skills/engineering/tdd"] }));
  skill(repo, "skills/engineering/tdd", "tdd");
  write(repo, "README.md", "upstream readme\n");
  commit(repo, "upstream: first");
  git(repo, "branch", "upstream-sync");
  git(repo, "switch", "-q", "-c", "develop");
  skill(repo, "skills/enhanced/mine", "mine");
  write(repo, "scripts/enhanced/note.md", "downstream\n");
  write(repo, "docs/enhanced-compatibility-matrix.md", "# Matrix\n\nClaude Code: verified install.\n");
  commit(repo, "downstream: add mine");
  return repo;
}

/** A new upstream commit, on `upstream-main` and, unless `mirror` is false, on `upstream-sync` too. */
export function advanceUpstream(repo, files, { mirror = true } = {}) {
  const current = git(repo, "branch", "--show-current");
  git(repo, "switch", "-q", "upstream-main");
  for (const [path, content] of Object.entries(files)) write(repo, path, content);
  const sha = commit(repo, "upstream: newer");
  if (mirror) git(repo, "branch", "-f", "upstream-sync", "upstream-main");
  git(repo, "switch", "-q", current);
  return sha;
}

export function cleanup(dirs) {
  dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
}
