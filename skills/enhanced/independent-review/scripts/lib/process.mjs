// Runs one program to completion under a time limit. It takes an argument array
// and uses no shell, so nothing in an argument is ever interpreted.
import { spawn } from "node:child_process";

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
// How long output may still arrive after the program has exited.
const DRAIN_MS = 2000;
const FORWARDED_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"];

/** Kills the program and whatever it started that stayed in its process group. */
function killGroup(child) {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already empty, or this platform has no process groups.
    child.kill("SIGKILL");
  }
}

/**
 * Resolves, and never rejects, with how `argv` ended:
 * {stdout, stderr, status, signal, timedOut, overflowed, error}. `error` is
 * set when the program could not be started. Nothing it started outlives it.
 */
export function runProcess([command, ...args], { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    const output = { stdout: [], stderr: [] };
    const result = { status: null, signal: null, timedOut: false, overflowed: false, error: null };
    let bytes = 0;
    let child;
    let timer;
    let drain;
    const finish = (extra = {}) => {
      clearTimeout(timer);
      clearTimeout(drain);
      for (const name of FORWARDED_SIGNALS) process.removeListener(name, interrupt);
      resolve({
        ...result,
        ...extra,
        stdout: Buffer.concat(output.stdout).toString("utf8"),
        stderr: Buffer.concat(output.stderr).toString("utf8"),
      });
    };
    // Its own process group no longer hears the terminal, so signals are passed on.
    const interrupt = (name) => {
      killGroup(child);
      for (const each of FORWARDED_SIGNALS) process.removeListener(each, interrupt);
      process.kill(process.pid, name);
    };

    try {
      child = spawn(command, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      finish({ error });
      return;
    }
    for (const name of FORWARDED_SIGNALS) process.on(name, interrupt);
    timer = setTimeout(() => {
      result.timedOut = true;
      killGroup(child);
    }, timeoutMs);

    for (const name of ["stdout", "stderr"]) {
      child[name].on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes <= MAX_OUTPUT_BYTES) output[name].push(chunk);
        else if (!result.overflowed) {
          result.overflowed = true;
          killGroup(child);
        }
      });
    }
    child.on("error", (error) => {
      result.error = error;
    });
    child.on("exit", (status, signal) => {
      clearTimeout(timer);
      Object.assign(result, { status, signal });
      killGroup(child);
      // A child that left the group may still hold the pipes open.
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, DRAIN_MS);
    });
    child.on("close", () => finish());
  });
}
