// How often one review may be asked for, and when it is over. A retry is another
// attempt at the same review under the same review ID, so only a record counts
// as a review. The count is kept in the run folder, so repeating a command
// cannot raise the bound.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Blocked } from "./outcome.mjs";
import { SECRET_REASON } from "./secrets.mjs";

export const MAX_ATTEMPTS = 3;

// Failures another attempt might not repeat. Any other refusal ends the run at once.
const TRANSIENT = new Set([
  "reviewer-timeout",
  "reviewer-failed",
  "report-missing",
  "report-not-json",
  "report-schema",
  "report-scope",
  "report-rules",
  SECRET_REASON,
]);

/** The attempts of one review, as kept in the file at `path`. */
export function attemptLog(path) {
  const failed = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  const left = () =>
    failed.some(({ reason }) => !TRANSIENT.has(reason))
      ? 0
      : Math.max(MAX_ATTEMPTS - failed.length, 0);
  /** Tells whoever reads a refusal what has been tried and what may still be. */
  const withHistory = (refusal) =>
    Object.assign(refusal, { attempts: [...failed], attemptsLeft: left() });

  return {
    /** The number of the attempt now being made, and why the earlier ones failed. */
    current: () => ({
      attempt: failed.length + 1,
      discardedAttempts: failed.map(({ reason }) => reason),
    }),

    assertOpen() {
      if (left() > 0) return;
      throw withHistory(
        new Blocked(
          "run-closed",
          "This review has already ended BLOCKED. Once the cause is fixed, prepare a new run.",
          failed.map(({ reason }, index) => `attempt ${index + 1}: ${reason}`),
        ),
      );
    },

    /** Runs one attempt. A refusal is counted against the run, then thrown on. */
    async attempt(review) {
      try {
        return await review();
      } catch (error) {
        if (!(error instanceof Blocked)) throw error;
        failed.push({ reason: error.reason, details: error.details });
        writeFileSync(path, `${JSON.stringify(failed, null, 2)}\n`);
        throw withHistory(error);
      }
    },
  };
}
