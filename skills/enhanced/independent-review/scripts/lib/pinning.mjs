// What every prepared run starts from, whatever it reviews: the configured
// reviewer, the ticket and spec as they are now, and the checked-out branch's
// HEAD. `pinRepository` reads them, `createRun` gives the run its folder, and
// `writeReviews` gives each review its own snapshot and request.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertAuthorized, assertFullModelId, loadAdapter } from "./adapter.mjs";
import { loadConfig } from "./config.mjs";
import {
  cloneSnapshot,
  committedBytes,
  pinHead,
  repositoryRoot,
  uncommittedPaths,
} from "./git.mjs";
import { takeBaseline } from "./integrity.mjs";
import { Blocked } from "./outcome.mjs";
import { readLedger } from "./ledger.mjs";
import { openReview, reviewFiles, saveRun, sha256, writeJson } from "./run.mjs";
import { acceptanceCriteria, locateTicket } from "./ticket.mjs";

export const DEFAULT_TIMEOUT_SECONDS = 600;
export const SHIPPED_ADAPTERS = fileURLToPath(new URL("../../adapters", import.meta.url));

const newRunId = () =>
  `${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}-${randomBytes(3).toString("hex")}`;

/**
 * Refuses an external reviewer config before any work starts. The model is
 * checked here for a shipped adapter, and again by `run` on the one it loads.
 */
function assertUsableReviewer(config) {
  const { mode, adapter, model } = config.reviewer;
  if (mode !== "external-cli") return;
  assertAuthorized(config, adapter);
  if (existsSync(join(SHIPPED_ADAPTERS, `${adapter}.json`))) {
    assertFullModelId(loadAdapter(SHIPPED_ADAPTERS, adapter), model);
  }
}

/** Copies a requirements document into the run, so the reviewer reads exactly what was hashed. */
export function pinDocument(repo, targetSha, path, runDir, bytes = readFileSync(join(repo, path))) {
  const copyPath = join(runDir, "requirements", basename(path));
  writeFileSync(copyPath, bytes);
  const matchesTargetSha = committedBytes(repo, targetSha, path)?.equals(bytes) ?? false;
  return { path, sha256: sha256(bytes), matchesTargetSha, copyPath };
}

/**
 * The repository, config and HEAD a run is about, and the uncommitted paths it
 * leaves out. A dirty tree is refused unless `isolate` asks for the committed
 * HEAD alone, and the uncommitted changes are left as they are.
 */
export function pinBase({ isolate = false }) {
  const repo = repositoryRoot(process.cwd());
  const config = loadConfig(repo);
  assertUsableReviewer(config);
  const { branch, targetSha } = pinHead(repo);
  const uncommitted = uncommittedPaths(repo);
  if (uncommitted.length > 0 && !isolate) {
    throw new Blocked(
      "dirty-tree",
      "The working tree has uncommitted changes. Commit them, or pass --isolate to review the " +
        "committed HEAD without them. Do not stash or discard them.",
      uncommitted,
    );
  }
  return { repo, config, branch, targetSha, uncommitted };
}

/**
 * The repository, config, ticket and HEAD a run is about. An audit needs the
 * ticket to have criteria.
 */
export function pinRepository({ ticket, isolate = false }, { criteriaRequired }) {
  const { repo, config, branch, targetSha, uncommitted } = pinBase({ isolate });
  const located = locateTicket(repo, ticket, process.cwd());
  // Read once, so the criteria and the pinned hash describe the same bytes.
  const ticketBytes = readFileSync(join(repo, located.path));
  const criteria = acceptanceCriteria(ticketBytes.toString("utf8"));
  if (criteriaRequired && criteria.length === 0) {
    throw new Blocked("no-criteria", `${located.path} has no acceptance criteria to audit.`);
  }
  // The ticket and spec are read from the working tree, so their edits are seen.
  const excludedChanges = uncommitted.filter(
    (path) => path !== located.path && path !== located.specPath,
  );
  const ledger = readLedger(repo, located);
  return { repo, config, located, ticketBytes, criteria, branch, targetSha, excludedChanges, ledger };
}

/** A new run's folder, outside the repository. */
export function createRun() {
  const runId = newRunId();
  const runDir = mkdtempSync(join(tmpdir(), `enhanced-review-${runId}-`));
  mkdirSync(join(runDir, "requirements"));
  return { runId, runDir };
}

/** The fields every request shares, whatever the run reviews. */
export function sharedRequest({ config, branch, targetSha, excludedChanges }, { runId }) {
  return {
    schemaVersion: 1,
    runId,
    branch,
    targetSha,
    reviewer: {
      mode: config.reviewer.mode,
      adapter: config.reviewer.adapter ?? null,
      requestedModel: config.reviewer.model,
    },
    excludedChanges,
    requestedAt: new Date().toISOString(),
  };
}

/** The fields every request of a one-ticket run shares. The caller adds what its operation needs. */
export function commonRequest(pin, run) {
  const { repo, located, ticketBytes, criteria, targetSha } = pin;
  const specPath = located.specPath;
  return {
    ...sharedRequest(pin, run),
    ticket: pinDocument(repo, targetSha, located.path, run.runDir, ticketBytes),
    spec: existsSync(join(repo, specPath)) ? pinDocument(repo, targetSha, specPath, run.runDir) : null,
    criteria,
  };
}

/**
 * Writes one request and one snapshot for each of `reviews` ({reviewId, request:
 * the fields of its own, summary: what the command prints}), saves the run and takes the baselines. Pinned once, so
 * every reviewer of the run judges the same code and requirements.
 */
export function writeReviews(pin, { runId, runDir }, common, reviews) {
  const { repo, config, located, targetSha } = pin;
  const written = reviews.map(({ reviewId, request: own, summary = {} }) => {
    const files = reviewFiles(runDir, reviewId);
    // A clone each: what one reviewer writes, no other reviewer sees.
    cloneSnapshot(repo, targetSha, files.snapshot);
    const paths = { snapshotPath: files.snapshot, reportPath: files.report };
    writeJson(files.request, { ...common, ...own, reviewId, ...paths });
    return { reviewId, ...summary, requestPath: files.request, ...paths };
  });
  const state = {
    repository: repo,
    reviewIds: reviews.map(({ reviewId }) => reviewId),
    reportDir: join(repo, located.featureDir, "reviews", located.id, runId),
    timeoutSeconds: config.reviewer.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
  };
  saveRun(runDir, state);
  for (const reviewId of state.reviewIds) {
    takeBaseline(openReview({ ...state, runDir }, reviewId));
  }
  return written;
}
