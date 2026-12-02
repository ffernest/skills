// Atomic, locked file writes, for anything another process may read or write at
// the same moment: reports and tickets.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Blocked } from "./outcome.mjs";
import { onFatalSignal } from "./signals.mjs";

/**
 * Puts `content` at `path` in one step: a reader sees the old file or the whole
 * new one, and a failed write changes nothing. A replaced file keeps its mode.
 */
export function writeAtomically(path, content) {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  // A link at `path` is replaced, never written through.
  const replaced = lstatSync(path, { throwIfNoEntry: false });
  try {
    writeFileSync(temporary, content, { flag: "wx" });
    if (replaced?.isFile()) chmodSync(temporary, replaced.mode);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Resolves with what `work` returns, having held the lock file at `lockPath`
 * while it ran. A held lock blocks with `reason` at once. A lock left by a killed
 * process stays until someone deletes it, since nothing here can tell whether
 * its owner is still writing.
 */
export async function withLock(lockPath, reason, work) {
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
  const release = () => rmSync(lockPath, { force: true });
  const stop = onFatalSignal(release);
  try {
    return await work();
  } finally {
    stop();
    release();
  }
}
