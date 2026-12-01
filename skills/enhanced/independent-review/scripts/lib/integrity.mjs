// What a review must leave alone: the snapshot the reviewer works in, the
// repository it was cloned from, and the requirements the reviewer was handed.
// A baseline is taken when the run is prepared, and any difference from it
// rejects the report. Files are compared by their bytes on disk, so nothing a
// reviewer does to git's index can hide an edit. A new file is passed over only
// when the ignore rules in place at prepare cover it, which is where
// dependencies and test output belong. Nothing here restores or removes anything
// in either tree.
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { REVIEWS_AREA, filesNotIn, headOf, trackedPaths, uncommittedPaths } from "./git.mjs";
import { captureIgnoreRules, notIgnored } from "./ignore-rules.mjs";
import { Blocked } from "./outcome.mjs";

// One of each per review, since a run's reviews are checked at the same time.
const baselinePath = (runDir, { reviewId }) => join(runDir, `${reviewId}.baseline.json`);
const indexPath = (runDir, { reviewId }) => join(runDir, `${reviewId}.check.index`);
const MOST_LISTED = 50;

function fingerprint(path) {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return `link ${readlinkSync(path)}`;
    if (stat.isDirectory()) return "directory";
    if (!stat.isFile()) return "special";
    const kind = stat.mode & 0o111 ? "executable" : "file";
    return `${kind} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "absent";
    if (error.code === "EACCES" || error.code === "EPERM") return "unreadable";
    throw error;
  }
}

/** The ignore rules of both trees, as they are now. */
function ignoreRules(runDir, { repository }, request) {
  const { snapshotPath, targetSha } = request;
  const tracked = trackedPaths(repository, targetSha);
  const rulesOf = (root) => {
    const added = filesNotIn(repository, root, targetSha, indexPath(runDir, request));
    return captureIgnoreRules(root, [...tracked, ...added]);
  };
  return { snapshot: rulesOf(snapshotPath), repository: rulesOf(repository) };
}

/** Everything watched, as {"<tree>: <path or HEAD>": <fingerprint>}. */
function watchedState(runDir, run, request, rules) {
  const { repository, requestPath, reportDir } = run;
  const state = {};
  const watch = (tree, root, paths) => {
    for (const path of paths) state[`${tree}: ${path}`] = fingerprint(join(root, path));
  };

  const { snapshotPath, targetSha, ticket, spec } = request;
  const tracked = trackedPaths(repository, targetSha);
  const newFiles = (tree, root) => {
    const added = filesNotIn(repository, root, targetSha, indexPath(runDir, request));
    return notIgnored(rules[tree], added, runDir);
  };
  state["snapshot: HEAD"] = headOf(snapshotPath);
  watch("snapshot", snapshotPath, [...tracked, ...newFiles("snapshot", snapshotPath)]);

  // Watched by name: the requirements, since the tracker may be ignored, and
  // this review's record. Reports do not count as changes, but only the CLI may
  // write these two, after its last check.
  state["repository: HEAD"] = headOf(repository);
  const folder = relative(repository, reportDir);
  const record = ["json", "md"].map((kind) => join(folder, `${request.reviewId}.${kind}`));
  const named = [ticket.path, spec?.path, ...record].filter(Boolean);
  // Not git status alone: an index flag such as assume-unchanged keeps an edit
  // out of it, and an ignore rule keeps a new file out of it.
  const source = [...tracked, ...newFiles("repository", repository)].filter(
    (path) => !REVIEWS_AREA.test(path),
  );
  watch("repository", repository, [...source, ...uncommittedPaths(repository), ...named]);
  // The run's other reviews share the folder, so it may appear, but only as a
  // real directory.
  const found = fingerprint(reportDir);
  state[`repository: ${folder}`] = found === "directory" ? "absent" : found;

  const handedOver = [requestPath, ticket.copyPath, spec?.copyPath].filter(Boolean);
  watch(
    "run",
    runDir,
    handedOver.map((path) => relative(runDir, path)),
  );
  return state;
}

export function takeBaseline(runDir, run, request) {
  const rules = ignoreRules(runDir, run, request);
  const state = watchedState(runDir, run, request, rules);
  writeFileSync(baselinePath(runDir, request), JSON.stringify({ rules, state }));
}

export function assertUntouched(runDir, run, request) {
  const { rules, state: before } = JSON.parse(
    readFileSync(baselinePath(runDir, request), "utf8"),
  );
  const now = watchedState(runDir, run, request, rules);
  const changed = Object.keys({ ...before, ...now })
    .filter((key) => before[key] !== now[key])
    .sort();
  if (changed.length === 0) return;
  const more = changed.length - MOST_LISTED;
  throw new Blocked(
    "source-changed",
    "The source tree changed since this run was prepared, so no report of it is accepted. " +
      "Nothing was restored or discarded. Check the listed repository paths.",
    more > 0 ? [...changed.slice(0, MOST_LISTED), `and ${more} more`] : changed,
  );
}
