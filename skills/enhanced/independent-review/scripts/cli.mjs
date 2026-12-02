#!/usr/bin/env node
// The helper CLI of the enhanced workflows: the one place their invariants are
// enforced. Skills call it instead of repeating its checks in prose. It uses
// only Node built-ins and git, so it runs from an installed bundle.
//
//   prepare --ticket <path> [--isolate] [--reviewers <n>]
//       Pins the checked-out branch's HEAD, the ticket and the spec, and writes
//       one review request per reviewer (one unless asked), each with its own
//       isolated snapshot of that pin. A dirty tree is refused unless --isolate
//       asks for the committed HEAD alone. Uncommitted changes are left as they
//       are. When a run has several reviews, `run` and `record` also take
//       --review <reviewId>.
//   prepare-change --ticket <path> --base <ref> [--isolate] [--cumulative]
//       Prepares a change review: the diff from the merge-base of <ref> and the
//       checked-out branch's HEAD up to that HEAD, reviewed on two axes by two
//       reviews, CHANGE-STD (standards) and CHANGE-SPEC (spec), each with its
//       own snapshot, request and report. `run` and `record` take --review
//       <reviewId>. An empty diff prints "changeReview": false and prepares
//       nothing: no review took place. A repair passes the HEAD captured before
//       it began as <ref> with --cumulative, which refuses a base that HEAD no
//       longer descends from. Reports under .scratch/*/reviews/ are not part of
//       the diff. The dirty-tree rule is prepare's.
//   run --run-dir <dir> [--review <reviewId>] [--adapters-dir <dir>]
//       external-cli mode: runs the configured adapter under its time limit and
//       records its report, retrying what another attempt might fix. Nothing is
//       sent unless the config's authorizedAdapters lists the adapter, which
//       prepare checks too. --adapters-dir exists for tests.
//   record --run-dir <dir> [--review <reviewId>]
//       internal mode: records the report a subagent wrote to the request's
//       reportPath. Each call is one attempt, and a refused report is moved
//       aside.
//   ticket-status --ticket <path>
//       Reads the ticket's status line, plain or bold, and its criteria with
//       their checkboxes. Changes nothing.
//   reopen --run-dir <dir>
//       Applies the run's recorded audit to its ticket, once every review of
//       the run is recorded. A FAIL from any of them unticks that criterion and
//       takes a resolved ticket to ready-for-agent. An ambiguity takes the
//       ticket to needs-info. A wontfix ticket is left alone. Only the status
//       value and those checkbox marks change. It never ticks a box or sets
//       resolved.
//       Immediately before writing, it checks that the branch and HEAD, the
//       ticket and the spec are still as the audit pinned them. If any moved,
//       it blocks as stale-audit and changes nothing.
//
//   prepare-spec --spec <path> [--isolate] [--resolved-only]
//       Pins the checked-out branch's HEAD, the spec and every ticket of its
//       feature once, and prepares an acceptance audit of each ticket (AUDIT-001
//       and on, one snapshot each) and one spec-wide audit, SPEC-AUDIT: the
//       requirements no ticket covers, how the tickets interact and how the
//       product works end to end. A wontfix ticket is left out and named under
//       "skipped". --resolved-only is an integration checkpoint's audit: only the
//       resolved tickets are audited, and the others are named under "notDue" in
//       the result and the spec-wide request, since their requirements are
//       not built yet and are no gap. The dirty-tree rule is prepare's. `run` and
//       `record` take --review <reviewId>.
//   spec-status --run-dir <dir>
//       Read only, once every review of a spec run is recorded: each ticket's
//       result, the tickets a defect would reopen, their transitive dependants
//       reassessed, the gaps, the tickets the gaps propose, and the findings
//       consolidated by location with every source kept. Writes SUMMARY.json and
//       SUMMARY.md beside the reviews. Changes no ticket.
//   reopen-spec --run-dir <dir>
//       Applies the same result to the tickets: each ticket's own audit decides
//       it, as `reopen` does for one. A ticket is reopened only for a FAIL of its
//       own criteria, whatever broke it. Checks the HEAD, the spec and every
//       ticket are as the audit pinned them before writing any, and blocks as
//       stale-audit if not. Creates no ticket.
//   create-ticket --run-dir <dir> --gap <id> --statement <words>
//       Creates the ticket a spec audit's gap proposed, as a ready-for-agent
//       ticket in the format `to-tickets` writes, and records the user's words in
//       approvals.json beside the reviews. Only a user-invoked skill asks for it.
//   spec-repair-status --run-dir <baseline-run-dir>
//       Read only, for a repair of a spec. The baseline is the spec audit the
//       repair began from. Lists the tickets that audit reopened (read from the
//       tickets as it pinned them) in dependency order, and with each ticket's
//       own gate (gate-close) as it stands since that audit: `next` may be
//       repaired now, `waiting` follows a ticket not yet repaired, `blocked`
//       ended its gate BLOCKED or FAILED, and `paused` follows a blocked one.
//       Tickets that were open already and fail are named under notRepaired, and
//       tickets with a question for the user under awaitingUser. Refuses a cycle
//       among the tickets to repair (dependency-cycle). Changes nothing.
//   spec-close --run-dir <baseline-run-dir> --audit <run-dir> [--check <command>]...
//       The completion gate of a spec repair. --audit is a spec audit
//       (prepare-spec) of the integrated HEAD, taken after the repairs, which
//       must follow the baseline. COMPLETE needs: every reopened ticket resolved
//       by its own gate since the baseline, the re-audit fresh and clean (no
//       failed or unverified criterion, no blocking gap), every repaired ticket
//       and every dependant of one and every ticket a baseline gap named
//       verified in it, a tree with no uncommitted change besides reports, and
//       every mandatory check (config qualityGates plus each --check) passing,
//       which the CLI runs itself. COMPLETE_WITH_WARNINGS is the same with an
//       advisory gap or a ticket that closed with warnings. Writes CLOSE.json
//       and CLOSE.md beside the re-audit. Changes no ticket. Exits 0 on a
//       completing outcome, 3 on BLOCKED and 1 on FAILED, printing the whole
//       summary each time.
//
//   gate-round --ticket <path> --audit <run-dir> [--change <run-dir>]
//       Takes in one review round: the recorded acceptance audit and, when the
//       diff was not empty, the two-axis change review, both at the current
//       HEAD. The reviewers' verdicts move the findings they ruled on, their new
//       findings enter as OPEN under keys such as 2.AUD-001, and the round is
//       counted. Refused once the round budget (config roundBudget, default 3,
//       plus any approved extension) is spent.
//   gate-disposition --ticket <path> --finding <key> --as <how> [...]
//       The implementer's answer to a finding: accepted, fixed (--commit),
//       disputed (--evidence), deferred (--follow-up) or escalated (--question).
//       Only the legal moves of the lifecycle are accepted.
//   gate-approve --ticket <path> --kind waiver|deferral|extension --statement <words>
//       Records the user's approval, in their words: a waiver of a disputed
//       finding, a deferral to a follow-up (--follow-up), or more rounds
//       (--rounds 1..3). Nothing blocking is waived or deferred. Only a
//       user-invoked skill asks for it.
//   gate-status --ticket <path>
//       The rounds spent in the current budget (`rounds`) and left, the rounds
//       ever taken (`roundsTotal`), every finding's state and the approvals. A
//       reopen from resolved starts a new budget.
//   gate-close --ticket <path> [--check <command>]...
//       Runs the mandatory checks (config qualityGates plus each --check) once
//       nothing else blocks, then decides the outcome: COMPLETE,
//       COMPLETE_WITH_WARNINGS, BLOCKED or FAILED. Only the first two set the
//       ticket to resolved and tick the criteria the latest audit found PASS.
//       Writes summary.json and summary.md beside the ledger. Exits 0 on a
//       resolving outcome, 3 on BLOCKED and 1 on FAILED, and prints the whole
//       summary in each case.
//   implement-begin --ticket <path> --seams <text> [--check <command>]...
//       Starts an implementation run of a ready-for-agent ticket: records the
//       branch, the HEAD it begins at, the seams the user agreed and the
//       mandatory checks, in implement.json beside the ticket's reports, and
//       refuses a tree with uncommitted work. Called again, it resumes the run:
//       nothing is rewritten, and a changed branch or a base the branch no
//       longer holds is refused. A ticket reopened after the gate resolved it
//       starts a new run from the current HEAD.
//   implement-status --ticket <path>
//       Read only. The run's commits since its base, uncommitted work, rounds,
//       what awaits an answer, and the phase the run is in: not-begun,
//       implement, uncommitted, review, remediate, close or done.
//
//   preflight --spec <path> | --ticket <path>
//       Read only. For a spec: lists every ticket with its status, blockers,
//       criteria count and requirements hash, and refuses a graph that cannot be
//       scheduled: dependency-cycle, missing-dependency (a blocker that is no
//       ticket of the feature) or duplicate-ticket-number. For one ticket, the
//       pre-flight `implement-reviewed` runs: only the tickets behind it are
//       checked, every blocker must be resolved (blocker-not-resolved), and the
//       configured reviewer must be authorised (reviewer-unauthorised).
//   plan-write --spec <path> --answers <file>
//       Writes the run plan of `implement-spec-reviewed`, from the developer's
//       answers (schemas/run-plan-answers.schema.json), to
//       .scratch/<feature>/reviews/spec/run-plan.json. It carries the confirmed
//       seams per ticket, the tickets blocked by an open decision, the
//       authorised reviewers, the reviewer budget, the checkpoint frequency and a
//       hash of the spec and of each ticket's requirements (status value and
//       checkboxes left out, since a run writes those). Refuses answers that
//       leave a ready ticket without seams or a block (answers-invalid) and
//       writes nothing. Never writes a ticket.
//   plan-check --spec <path>
//       Read only. Passes a plan whose spec, tickets and reviewer config are as
//       pre-flight saw them, and refuses plan-missing, plan-invalid or
//       plan-stale (details name what changed), so the run pre-flights again.
//
//   schedule-status --spec <path>
//       Read only, from a valid run plan (plan-check's refusals apply). What each
//       ticket of the spec is doing, derived from the plan, the schedule, the
//       tickets and their gate ledgers: `frontier` (may start now), `implementing`,
//       `merging`, `gating`, `passed`, `pending`, `paused` (a transitive blocker is
//       stopped), `blocked` (a gate ended BLOCKED or FAILED, a decision surfaced
//       mid-run, the plan or status blocks it) and `lane`. A ticket is on the
//       frontier only when every blocker passed its own gate, which a ticket
//       resolved by anything else does not.
//   schedule-start --spec <path> --ticket <id> --worktree <dir>
//       Records that a fresh implementer begins a frontier ticket (not-on-frontier
//       otherwise) in a worktree outside the repository, from the current HEAD, on
//       the branch enhanced/<feature>/<ticket>. Prints the git command that
//       creates it, the plan's seams for the ticket, and the base. Git is not
//       written here.
//   schedule-merge-begin --spec <path> --ticket <id>
//       Takes the one lane for merging the ticket's branch, and records the
//       integration HEAD before the merge. The lane is held until the ticket's
//       gate closes, so merges, remediation and tracker writes never run at once
//       (lane-busy). Refuses a dirty tree, and a worktree that is dirty, on
//       another branch or no longer holds its base.
//   schedule-merge-end --spec <path> --ticket <id> [--abort]
//       Records the integration HEAD after the merge, once the ticket's work is in
//       it and the tree is clean, and prints the gate's base (the HEAD before the
//       merge) and the merged HEAD. --abort gives the lane up after a merge that
//       was abandoned and undone.
//   schedule-block --spec <path> --ticket <id> --question <words>
//       Blocks a ticket that met a decision which is not the run's to make, so
//       that nothing is guessed. Its transitive dependants pause and unrelated
//       tickets continue. A pre-flight made afterwards is the developer's answer.
//
//   schedule-checkpoint --spec <path> --audit <run-dir>
//       Records an integration checkpoint: a spec audit (prepare-spec, normally
//       with --resolved-only) of a HEAD this branch holds, taken while the lane is
//       free. Each ticket its own audit disproves is `reopened` from now on: it
//       stops what waits for it, directly or through others, even while its status
//       still says resolved. Run `reopen-spec` on the same audit to apply it to
//       the tickets. Recording the same audit twice is one checkpoint. A checkpoint
//       is due as `schedule-status` says, by the plan's frequency.
//   schedule-repair-begin --spec <path> --ticket <id>
//       Begins the repair of a reopened ticket whose reopen is applied and committed:
//       takes the lane, records the HEAD the repair starts from, and prints the seams
//       and the checks. The ticket's own gate, with that HEAD as its base, closes
//       it. Refused while the lane is held (lane-busy), while a ticket it waits for
//       has not passed (blocker-not-passed) and on a dirty tree.
//   schedule-final --spec <path> --audit <run-dir> [--check <command>]...
//       The final spec gate, once every ticket passed its own gate: a full spec
//       audit (no ticket left out) of the HEAD that stands must be fresh and clean,
//       the tree clean, and every mandatory check (config qualityGates, the plan's
//       checks and each --check), which the CLI runs itself, must pass. COMPLETE,
//       COMPLETE_WITH_WARNINGS, BLOCKED (exit 3) or FAILED (exit 1). Writes
//       FINAL.json and FINAL.md beside the audit and records the verdict, which holds
//       only for that HEAD. Approves nothing and changes no ticket.
//   schedule-cleanup --spec <path>
//       Read only. The worktrees and branches this run made, split into `remove`
//       (the ticket passed its own gate, the run merged it, the worktree is clean on
//       its own branch and every commit is in HEAD, with the git commands that
//       remove it), `keep` (with the reasons: blocked work, uncommitted work,
//       unmerged commits) and `gone`. Git is not written here.
//
//   config-show
//       Read only. The reviewer config as it stands (`exists`, `valid`, `errors`,
//       `config`, `uncommitted`) and the adapters that can be chosen, with whether
//       setup can verify each. An invalid config is shown, not refused.
//   config-write [--mode internal|external-cli] [--model <id>] [--adapter <id>]
//                [--timeout-seconds <n>] [--round-budget <n>]
//                [--quality-gate <command>]... [--no-quality-gates]
//                [--default-round-budget] [--authorize] [--revoke <id>]...
//                [--replace-invalid] [--probe-timeout-seconds <n>]
//       Writes docs/agents/review-config.json in place, changing only what was
//       asked: a rerun keeps every other setting (--no-quality-gates and
//       --default-round-budget clear those two), and the same answers rewrite the
//       same bytes (`changed` false). A time limit stays only with its adapter. --mode and --model may be left out once a
//       valid config exists. The config must validate against its schema, and an
//       external-cli reviewer must be in authorizedAdapters (--authorize adds the
//       adapter: the user's consent, so only a user-invoked skill passes it) and
//       is then verified before anything is written: its program installed
//       (reviewer-missing), logged in (reviewer-not-logged-in), serving the model
//       (model-unavailable, model-mismatch) and answering in time
//       (reviewer-timeout). A refusal leaves the config as it was. An invalid
//       existing config is left alone (config-invalid) unless --replace-invalid.
//       Prints `uncommitted`: reviews refuse a dirty tree, so the config is
//       committed by the user.
//   reviewer-check [--probe-timeout-seconds <n>]
//       Verifies the configured reviewer as config-write does, and changes
//       nothing. An internal reviewer cannot be checked from here (`checked` false).
//
// Reports and tickets are replaced atomically. `run` and `record` lock their
// review for as long as they last, and `reopen` locks the tracker while it
// writes. A held lock blocks a command at once, as report-locked or
// tracker-locked.
//
// Each review has three attempts (lib/attempts.mjs). No report is accepted once
// its snapshot, the repository or the requirements have changed since prepare
// (lib/integrity.mjs), or if it carries a credential of a well-known
// format (lib/secrets.mjs).
//
// Every command prints one JSON object on stdout. Exit codes:
//   0  done                       {"ok": true, ...}
//   1  the CLI itself failed      {"ok": false, "outcome": "FAILED", "message"}
//   2  wrong command line         {"ok": false, "reason": "usage", "message"}
//   3  BLOCKED, do not work round {"ok": false, "outcome": "BLOCKED",
//                                  "reason", "message", "details"}
//      A refusal of an attempt adds "attempts", the {reason, details} of each
//      one so far, and "attemptsLeft". When that is 0 the review is closed.
import { parseArgs } from "node:util";
import { prepareChange } from "./lib/change.mjs";
import { prepare, record, run } from "./lib/commands.mjs";
import { Blocked, EXIT, UsageError } from "./lib/outcome.mjs";
import { gateApprove, gateClose, gateDisposition, gateRound, gateStatus } from "./lib/gate.mjs";
import { implementBegin, implementStatus } from "./lib/implement.mjs";
import { reopen, ticketStatus } from "./lib/lifecycle.mjs";
import { preflight } from "./lib/preflight.mjs";
import { planCheck, planWrite } from "./lib/run-plan.mjs";
import { scheduleCheckpoint, scheduleCleanup, scheduleFinal, scheduleRepairBegin } from "./lib/checkpoint.mjs";
import { scheduleBlock, scheduleMergeBegin, scheduleMergeEnd, scheduleStart, scheduleStatus } from "./lib/schedule.mjs";
import { configShow, configWrite, reviewerCheck } from "./lib/setup.mjs";
import { createTicket, prepareSpec, reopenSpec, specStatus } from "./lib/spec.mjs";
import { specClose, specRepairStatus } from "./lib/spec-repair.mjs";

const COMMANDS = {
  prepare: {
    handler: prepare,
    required: ["ticket"],
    optional: ["reviewers"],
    switches: ["isolate"],
  },
  "prepare-change": {
    handler: prepareChange,
    required: ["ticket", "base"],
    switches: ["isolate", "cumulative"],
  },
  "prepare-spec": { handler: prepareSpec, required: ["spec"], switches: ["isolate", "resolved-only"] },
  "spec-status": { handler: specStatus, required: ["run-dir"] },
  "reopen-spec": { handler: reopenSpec, required: ["run-dir"] },
  "create-ticket": { handler: createTicket, required: ["run-dir", "gap", "statement"] },
  "spec-repair-status": { handler: specRepairStatus, required: ["run-dir"] },
  "spec-close": { handler: specClose, required: ["run-dir", "audit"], repeatable: ["check"] },
  run: { handler: run, required: ["run-dir"], optional: ["review", "adapters-dir"] },
  record: { handler: record, required: ["run-dir"], optional: ["review"] },
  reopen: { handler: reopen, required: ["run-dir"] },
  "ticket-status": { handler: ticketStatus, required: ["ticket"] },
  "gate-round": { handler: gateRound, required: ["ticket", "audit"], optional: ["change"] },
  "gate-disposition": {
    handler: gateDisposition,
    required: ["ticket", "finding", "as"],
    optional: ["commit", "evidence", "follow-up", "question"],
  },
  "gate-approve": {
    handler: gateApprove,
    required: ["ticket", "kind", "statement"],
    optional: ["finding", "follow-up", "rounds"],
  },
  "gate-status": { handler: gateStatus, required: ["ticket"] },
  "gate-close": { handler: gateClose, required: ["ticket"], repeatable: ["check"] },
  "implement-begin": { handler: implementBegin, required: ["ticket", "seams"], repeatable: ["check"] },
  "implement-status": { handler: implementStatus, required: ["ticket"] },
  preflight: { handler: preflight, required: [], optional: ["spec", "ticket"] },
  "plan-write": { handler: planWrite, required: ["spec", "answers"] },
  "plan-check": { handler: planCheck, required: ["spec"] },
  "schedule-status": { handler: scheduleStatus, required: ["spec"] },
  "schedule-start": { handler: scheduleStart, required: ["spec", "ticket", "worktree"] },
  "schedule-merge-begin": { handler: scheduleMergeBegin, required: ["spec", "ticket"] },
  "schedule-merge-end": { handler: scheduleMergeEnd, required: ["spec", "ticket"], switches: ["abort"] },
  "schedule-block": { handler: scheduleBlock, required: ["spec", "ticket", "question"] },
  "schedule-checkpoint": { handler: scheduleCheckpoint, required: ["spec", "audit"] },
  "schedule-repair-begin": { handler: scheduleRepairBegin, required: ["spec", "ticket"] },
  "schedule-final": { handler: scheduleFinal, required: ["spec", "audit"], repeatable: ["check"] },
  "schedule-cleanup": { handler: scheduleCleanup, required: ["spec"] },
  "config-show": { handler: configShow, required: [], optional: ["adapters-dir"] },
  "config-write": {
    handler: configWrite,
    required: [],
    optional: [
      "mode",
      "model",
      "adapter",
      "timeout-seconds",
      "round-budget",
      "probe-timeout-seconds",
      "adapters-dir",
    ],
    switches: ["authorize", "replace-invalid", "no-quality-gates", "default-round-budget"],
    repeatable: ["quality-gate", "revoke"],
  },
  "reviewer-check": { handler: reviewerCheck, required: [], optional: ["probe-timeout-seconds", "adapters-dir"] },
};

function parse([name, ...rest]) {
  if (!Object.hasOwn(COMMANDS, name ?? "")) {
    throw new UsageError(`unknown command. Use one of: ${Object.keys(COMMANDS).join(", ")}`);
  }
  const { handler, required, optional = [], switches = [], repeatable = [] } = COMMANDS[name];
  const options = Object.fromEntries([
    ...[...required, ...optional].map((key) => [key, { type: "string" }]),
    ...repeatable.map((key) => [key, { type: "string", multiple: true }]),
    ...switches.map((key) => [key, { type: "boolean" }]),
  ]);
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options }));
  } catch (error) {
    throw new UsageError(error.message);
  }
  const missing = required.filter((key) => !values[key]);
  if (missing.length > 0) {
    throw new UsageError(`${name} needs ${missing.map((key) => `--${key}`).join(", ")}`);
  }
  return { handler, values };
}

function finish(code, body) {
  process.exitCode = code;
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

try {
  const { handler, values } = parse(process.argv.slice(2));
  const body = await handler(values);
  // A gate that reached BLOCKED or FAILED says so by its exit code, with its full report.
  const code = { BLOCKED: EXIT.blocked, FAILED: EXIT.internal }[body.outcome] ?? EXIT.ok;
  finish(code, { ok: code === EXIT.ok, ...body });
} catch (error) {
  if (error instanceof Blocked) {
    const { reason, message, details, attempts, attemptsLeft } = error;
    const refusal = { reason, message, details, attempts, attemptsLeft };
    finish(EXIT.blocked, { ok: false, outcome: "BLOCKED", ...refusal });
  } else if (error instanceof UsageError) {
    finish(EXIT.usage, { ok: false, reason: "usage", message: error.message });
  } else {
    finish(EXIT.internal, { ok: false, outcome: "FAILED", message: error.message });
  }
}
