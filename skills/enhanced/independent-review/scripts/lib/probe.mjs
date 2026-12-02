// Asks an external reviewer's program whether it can serve the configured model,
// before any review depends on it. The adapter's `probe` says how: a login check
// where the program has one, then a one-word question with no tools, run in an
// empty directory so that nothing of this repository is sent. Every way it can
// fail is a Blocked refusal with its own reason.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertFullModelId, loadAdapter } from "./adapter.mjs";
import { Blocked } from "./outcome.mjs";
import { PROBES } from "./parsers.mjs";
import { runProcess } from "./process.mjs";

export const PROBE_TIMEOUT_SECONDS = 120;
// A login check reads a local file. It has no business taking long.
const LOGIN_CHECK_SECONDS = 30;

/**
 * Runs the adapter's probe for `model` and gives {adapter, model, servedModel,
 * modelEvidence}. Nothing here reads or writes the repository.
 */
export async function checkReviewer({ adaptersDir, adapterId, model, timeoutSeconds = PROBE_TIMEOUT_SECONDS }) {
  const adapter = loadAdapter(adaptersDir, adapterId);
  assertFullModelId(adapter, model);
  const { probe } = adapter;
  if (!probe) {
    throw new Blocked("reviewer-unavailable", `The ${adapterId} reviewer adapter cannot be verified.`, [
      `adapter ${adapterId} defines no probe`,
    ]);
  }
  const fill = (argv) => argv.map((arg) => arg.replaceAll("{model}", model));
  const directory = mkdtempSync(join(tmpdir(), "reviewer-probe-"));
  try {
    if (probe.loginArgv) {
      const ended = await ask(adapterId, fill(probe.loginArgv), directory, LOGIN_CHECK_SECONDS);
      if (ended.status !== 0) {
        throw new Blocked(
          "reviewer-not-logged-in",
          `${probe.loginArgv[0]} is not logged in. Log in to ${probe.loginArgv[0]} and set up again.`,
        );
      }
    }
    const ended = await ask(adapterId, fill(probe.argv), directory, timeoutSeconds);
    return { adapter: adapterId, model, ...PROBES[probe.parser](ended, model) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Runs one command of a probe, and refuses when the program is missing or does not finish. */
async function ask(adapterId, argv, cwd, seconds) {
  const ended = await runProcess(argv, { cwd, timeoutMs: seconds * 1000 });
  if (ended.error?.code === "ENOENT") {
    throw new Blocked(
      "reviewer-missing",
      `${argv[0]} is not installed, or is not on the PATH. The ${adapterId} reviewer needs it.`,
      [argv[0]],
    );
  }
  if (ended.error) {
    throw new Blocked("reviewer-unavailable", `The ${adapterId} reviewer adapter cannot run.`, [
      `${argv[0]} could not be started: ${ended.error.code}`,
    ]);
  }
  if (ended.timedOut) {
    throw new Blocked("reviewer-timeout", `The ${adapterId} reviewer gave no answer within ${seconds} seconds.`);
  }
  if (ended.overflowed) throw new Blocked("reviewer-failed", `The ${adapterId} reviewer's output was too large.`);
  return ended;
}
