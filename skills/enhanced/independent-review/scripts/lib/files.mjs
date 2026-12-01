// Atomic, locked file writes, for anything another process may read or write at
// the same moment: reports and tickets.
import { randomBytes } from "node:crypto";
import { chmodSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { Blocked } from "./outcome.mjs";

/**
 * Puts `content` at `path` in one step: a reader sees the old file or the whole
 * new one, and a failed write changes nothing. A replaced file keeps its mode.
 */
export function writeAtomically(path, content) {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const replaced = statSync(path, { throwIfNoEntry: false });
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    if (replaced) chmodSync(temporary, replaced.mode);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Runs `work`, which must be synchronous, while holding the lock file at
 * `lockPath`. A held lock blocks with `reason` at once. A lock left by a killed
 * process stays until someone deletes it, since nothing here can tell whether
 * its owner is still writing.
 */
export function withLock(lockPath, reason, work) {
  try {
    writeFileSync(lockPath, `${process.pid}\n`, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Blocked(
      reason,
      `Another process holds the lock ${lockPath}. Wait for it to finish. If none is ` +
        "running, a killed one left the lock behind: delete it.",
      [lockPath],
    );
  }
  try {
    return work();
  } finally {
    rmSync(lockPath, { force: true });
  }
}
