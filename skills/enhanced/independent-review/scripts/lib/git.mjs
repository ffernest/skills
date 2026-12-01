// Git reads, and the isolated snapshot. Nothing here writes to the source
// repository: no stash, checkout, reset, clean or worktree.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Blocked } from "./outcome.mjs";

// Reports are written here and committed later, so they are not implementation.
export const REVIEWS_AREA = /^\.scratch\/[^/]+\/reviews\//;

function tryGit(cwd, args, encoding = "utf8", env = process.env) {
  return spawnSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding,
    env,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Runs git, blocking with `reason` when it fails. */
function git(cwd, args, reason, message) {
  const result = tryGit(cwd, args);
  if (result.status !== 0) {
    const detail = (result.stderr || result.error?.message || "").trim();
    throw new Blocked(reason, message, detail ? [detail] : []);
  }
  return result.stdout;
}

export function repositoryRoot(cwd) {
  return git(
    cwd,
    ["rev-parse", "--show-toplevel"],
    "not-a-repository",
    "Run this inside the git repository you want reviewed.",
  ).trim();
}

/** This working tree's own git directory, which `git status` never shows. */
export function gitDirectory(repo) {
  return git(
    repo,
    ["rev-parse", "--absolute-git-dir"],
    "git-failed",
    "The git directory could not be found.",
  ).trim();
}

/** The committed HEAD of the named branch that is checked out. */
export function pinHead(repo) {
  const branch = git(
    repo,
    ["symbolic-ref", "--short", "HEAD"],
    "detached-head",
    "HEAD is detached. Check out the branch you mean to audit.",
  ).trim();
  const targetSha = git(
    repo,
    ["rev-parse", "--verify", "HEAD"],
    "no-commit",
    `Branch ${branch} has no commit to audit.`,
  ).trim();
  return { branch, targetSha };
}

/** Paths with uncommitted changes, apart from review reports. */
export function uncommittedPaths(repo) {
  const status = git(
    repo,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
    "git-failed",
    "git status failed.",
  );
  return status
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3))
    .filter((path) => !REVIEWS_AREA.test(path));
}

/** What `root`'s HEAD names, or "unreadable" when its git data is gone. */
export function headOf(root) {
  // Without this, git would answer for whatever repository encloses `root`.
  if (!existsSync(join(root, ".git"))) return "unreadable";
  const commit = tryGit(root, ["rev-parse", "--verify", "HEAD"]);
  if (commit.status !== 0) return "unreadable";
  const branch = tryGit(root, ["symbolic-ref", "-q", "HEAD"]).stdout.trim();
  return `${branch || "detached"} ${commit.stdout.trim()}`;
}

/** The file paths committed at `sha`. */
export function trackedPaths(repo, sha) {
  const args = ["ls-tree", "-r", "-z", "--name-only", sha];
  return git(repo, args, "git-failed", "git ls-tree failed.").split("\0").filter(Boolean);
}

/**
 * The files in the snapshot that `sha` lacks and git does not ignore. A fresh
 * index at `indexPath` answers, so what was staged in the snapshot still counts.
 */
export function untrackedPaths(snapshot, sha, indexPath) {
  const target = [`--git-dir=${join(snapshot, ".git")}`, `--work-tree=${snapshot}`];
  const env = { ...process.env, GIT_INDEX_FILE: indexPath };
  const ran = [
    ["read-tree", sha],
    ["ls-files", "--others", "--exclude-standard", "-z"],
  ].map((args) => tryGit(snapshot, [...target, ...args], "utf8", env));
  rmSync(indexPath, { force: true });
  // With the git data gone, `headOf` is what reports the change.
  if (ran.some((result) => result.status !== 0)) return [];
  return ran[1].stdout.split("\0").filter(Boolean);
}

/** The file's bytes as committed at `sha`, or null when it is not there. */
export function committedBytes(repo, sha, path) {
  const result = tryGit(repo, ["cat-file", "blob", `${sha}:${path}`], "buffer");
  return result.status === 0 ? result.stdout : null;
}

/**
 * A standalone clone of `repo` at `sha`. A clone rather than a linked worktree,
 * so whatever runs inside it cannot move the source's refs or add to its
 * metadata. The remote is removed so nothing can be pushed back.
 */
export function cloneSnapshot(repo, sha, destination) {
  const steps = [
    [repo, ["clone", "--quiet", "--no-hardlinks", "--no-checkout", repo, destination]],
    [destination, ["checkout", "--quiet", "--detach", sha]],
    [destination, ["remote", "remove", "origin"]],
  ];
  const message = "No clean snapshot of the target commit could be made.";
  for (const [cwd, args] of steps) git(cwd, args, "snapshot-failed", message);
  // checkout can exit 0 after failing to write a file, so ask what is on disk.
  const status = git(destination, ["status", "--porcelain"], "snapshot-failed", message).trim();
  if (status) throw new Blocked("snapshot-failed", message, status.split("\n"));
}
