// How a command ends. The exit codes are a contract: skills and tests depend on
// them. `reason` strings are the stable, machine-readable part of a refusal.
export const EXIT = { ok: 0, internal: 1, usage: 2, blocked: 3 };

/** The run cannot continue and nobody may work around it. */
export class Blocked extends Error {
  constructor(reason, message, details = []) {
    super(message);
    this.reason = reason;
    this.details = details;
  }
}

/** The command line itself is wrong. */
export class UsageError extends Error {}
