// Git reads, and the isolated snapshot. Nothing here writes to the source
// repository: no stash, checkout, reset, clean or worktree.
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { Blocked } from "./outcome.mjs";

// Reports are written here and committed later, so they are not implementation.
export const REVIEWS_AREA = /^\.scratch\/[^/]+\/reviews\//;

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// A listing with nothing excluded takes in every installed dependency.
const MAX_LISTING_BYTES = 512 * 1024 * 1024;

function tryGit(cwd, args, { encoding = "utf8", ...options } = {}) {
  return spawnSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding,
    maxBuffer: MAX_OUTPUT_BYTES,
    ...options,
  });
}

function refusal(result, reason, message) {
  const detail = (result.stderr || result.error?.message || "").trim();
  return new Blocked(reason, message, detail ? [detail] : []);
}

/** Runs git, blocking with `reason` when it fails. */
function git(cwd, args, reason, message, options) {
  const result = tryGit(cwd, args, options);
  if (result.status !== 0) throw refusal(result, reason, message);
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

/** The commit `ref` names, which a change review pins instead of the ref. */
export function resolveCommit(repo, ref) {
  const unresolved = (details = []) =>
    new Blocked("base-unresolved", `${ref} does not name a commit in this repository.`, details);
  // A ref that reads as an option is never a ref.
  if (ref.startsWith("-")) throw unresolved();
  const result = tryGit(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (result.status !== 0) throw unresolved();
  return result.stdout.trim();
}

/** Whether `ancestor` is `descendant` or leads to it. */
export function isAncestor(repo, ancestor, descendant) {
  const result = tryGit(repo, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw refusal(result, "git-failed", `git could not compare ${ancestor} with ${descendant}.`);
}

/** The commit the two diverge from, which a three-dot diff compares against. */
export function mergeBaseOf(repo, base, head) {
  const result = tryGit(repo, ["merge-base", base, head]);
  if (result.status !== 0) {
    throw new Blocked("no-merge-base", `${base} and HEAD share no history to compare.`);
  }
  return result.stdout.trim();
}

// Reports are committed beside the tickets, and are not part of a change.
const NOT_REPORTS = [".", ":(exclude,glob).scratch/*/reviews/**"];

/** The files a three-dot diff from `mergeBase` to `head` changes, each with its status letter. */
export function changedFiles(repo, mergeBase, head) {
  const args = ["diff", "--name-status", "-z", "--no-renames", mergeBase, head, "--", ...NOT_REPORTS];
  const fields = git(repo, args, "git-failed", "git diff failed.").split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i + 1 < fields.length; i += 2) files.push({ status: fields[i], path: fields[i + 1] });
  return files;
}

/** The commits after `base` up to HEAD, oldest first, that change anything but review reports. */
export function commitsSince(repo, base) {
  const args = ["log", "--reverse", "--format=%H%x00%s", `${base}..HEAD`, "--", ...NOT_REPORTS];
  return git(repo, args, "git-failed", "git log failed.")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, subject] = line.split("\0");
      return { sha, subject };
    });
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

/** The worktrees git knows of, each with its path and the branch it has checked out (null when detached). */
export function worktreePaths(repo) {
  const listing = git(repo, ["worktree", "list", "--porcelain"], "git-failed", "git worktree list failed.");
  return listing
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const lines = block.split("\n");
      const field = (name) => lines.find((line) => line.startsWith(`${name} `))?.slice(name.length + 1) ?? null;
      return { path: field("worktree"), branch: field("branch") };
    });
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
 * Every file in the tree at `root` that `sha` lacks, ignored or not. The
 * repository's own git data, at `gitDir`, and a fresh index at `indexPath`
 * answer, so neither what was staged in the tree nor what the tree's git data
 * says can leave a file out.
 */
export function filesNotIn(gitDir, root, sha, indexPath) {
  // With the tree gone, its missing files are what report the change.
  if (!existsSync(root)) return [];
  const target = [`--git-dir=${gitDir}`, `--work-tree=${root}`];
  const options = {
    env: { ...process.env, GIT_INDEX_FILE: indexPath },
    maxBuffer: MAX_LISTING_BYTES,
  };
  const run = (args) =>
    git(root, [...target, ...args], "git-failed", "The new files could not be listed.", options);
  try {
    run(["read-tree", sha]);
    return run(["ls-files", "--others", "-z"]).split("\0").filter(Boolean);
  } finally {
    rmSync(indexPath, { force: true });
  }
}

export function initRepository(directory) {
  // No template: its sample hooks are files nobody here wants written.
  git(directory, ["init", "--quiet", "--template="], "git-failed", "git init failed.");
}

/** What core.excludesFile names for the tree at `root`, or null when unset. */
export function excludesFileSetting(root) {
  const result = tryGit(root, ["config", "--path", "--get", "core.excludesFile"]);
  return result.status === 0 ? result.stdout.replace(/\n$/, "") : null;
}

export function infoExcludePath(root) {
  const args = ["rev-parse", "--git-path", "info/exclude"];
  const message = "git's exclude file could not be found.";
  return resolve(root, git(root, args, "git-failed", message).replace(/\n$/, ""));
}

/** The `paths` that the rules of the repository at `root` ignore. */
export function ignoredPaths(root, excludesFile, paths) {
  // "./" keeps a name that starts with ":" from being read as pathspec magic.
  const input = paths.map((path) => `./${path}\0`).join("");
  const args = ["-c", `core.excludesFile=${excludesFile}`, "check-ignore"];
  const result = tryGit(root, [...args, "--no-index", "-z", "--stdin"], {
    input,
    maxBuffer: MAX_LISTING_BYTES,
  });
  // 1 says that none of them is ignored.
  if (result.status !== 0 && result.status !== 1) {
    throw refusal(result, "git-failed", "git check-ignore failed.");
  }
  return new Set(result.stdout.split("\0").filter(Boolean).map((path) => path.slice(2)));
}

/** The file's bytes as committed at `sha`, or null when it is not there. */
export function committedBytes(repo, sha, path) {
  const args = ["cat-file", "blob", `${sha}:${path}`];
  const result = tryGit(repo, args, { encoding: "buffer" });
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
