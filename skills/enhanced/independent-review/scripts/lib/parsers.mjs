// How each adapter's standard output becomes {reply, servedModel,
// modelEvidence}. An adapter names one of these. Only a parser that reads the
// host's own usage data may answer anything but "requested-unverified".
import { Blocked } from "./outcome.mjs";

const unverified = (reply) => ({ reply, servedModel: null, modelEvidence: "requested-unverified" });

// Refusals reach logs, so a model name is shown only if it looks like one.
const printable = (name) => (/^[\w.:@/[\]-]{1,100}$/.test(name) ? name : "(unprintable name)");

// The output is left out of every refusal: it could carry credentials.
const unusable = (reason, detail) =>
  new Blocked(reason, "The claude reviewer's output gives no usable report.", [detail]);

function parsed(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw unusable("report-not-json", "claude printed something other than a JSON result");
  }
}

/**
 * The models the host billed the request to, which must all be the one asked
 * for. Exact matches only: any other key is a model nobody configured.
 */
function servedModels(envelope, requestedModel) {
  // One key for each model the host billed a request to.
  const served = Object.keys(envelope?.modelUsage ?? {});
  if (served.some((model) => model !== requestedModel)) {
    throw new Blocked(
      "model-mismatch",
      "The host reports a model other than the configured one, so this report is rejected.",
      [`configured: ${printable(requestedModel)}`, `served: ${served.map(printable).join(", ")}`],
    );
  }
  return served;
}

/** The envelope `claude -p --output-format json` prints, as of Claude Code 2.1.333. */
function claudeResult(stdout, requestedModel) {
  const envelope = parsed(stdout);
  const served = servedModels(envelope, requestedModel);
  const { type, subtype, is_error: isError, structured_output: report } = envelope ?? {};
  if (type !== "result" || subtype !== "success" || isError !== false) {
    throw unusable("reviewer-failed", "claude's result is not a success");
  }
  if (served.length === 0) {
    throw unusable("model-unverified", "the result has no modelUsage to say which model ran");
  }
  if (typeof report !== "object" || report === null) {
    throw unusable("report-missing", "the result has no structured_output");
  }
  return {
    reply: JSON.stringify(report),
    servedModel: served[0],
    modelEvidence: "host-verified",
  };
}

export const PARSERS = { report: unverified, "claude-result": claudeResult };

// What an adapter's probe (a one-word question, see lib/probe.mjs) tells about
// the reviewer. Each takes how the probe ended, {stdout, stderr, status}, and the
// model asked for, and answers {servedModel, modelEvidence} or refuses.

const probeRefusal = (reason, message, detail) => new Blocked(reason, message, detail ? [detail] : []);

/** claude -p prints its failures as a result with is_error set, whatever its exit status. */
function claudeProbe({ stdout, status }, requestedModel) {
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw probeRefusal("reviewer-failed", "The claude reviewer gave no usable answer.", `exit status ${status}`);
  }
  if (envelope?.type !== "result") {
    throw probeRefusal("reviewer-failed", "The claude reviewer gave no usable answer.", "its output is no result");
  }
  if (envelope.is_error !== false) {
    // The result text is only read here, never repeated: it could carry anything.
    const text = String(envelope.result ?? "");
    if (/not logged in|\/login/i.test(text)) {
      throw probeRefusal("reviewer-not-logged-in", "claude is not logged in. Run `claude` and log in.");
    }
    if (envelope.api_error_status === 404 || /selected model/i.test(text)) {
      throw probeRefusal(
        "model-unavailable",
        "The claude host does not serve this model to this account.",
        `model: ${printable(requestedModel)}`,
      );
    }
    throw probeRefusal("reviewer-failed", "The claude reviewer gave no usable answer.", "its result is an error");
  }
  const served = servedModels(envelope, requestedModel);
  if (served.length === 0) {
    throw probeRefusal("model-unverified", "The claude reviewer's answer names no model that served it.");
  }
  return { servedModel: served[0], modelEvidence: "host-verified" };
}

/** A host that reports nothing but an exit status: it ran, or it did not. */
function exitStatusProbe({ stderr, status }) {
  if (status === 0) return { servedModel: null, modelEvidence: "requested-unverified" };
  // The refusal's wording is read for its kind, never repeated. A failure that only
  // mentions a model (a dropped connection while streaming one) is not a refusal of it.
  if (/\bmodel\b[^\n]*\b(not supported|not found|does not exist|unavailable|not available)\b/i.test(stderr)) {
    throw probeRefusal("model-unavailable", "The reviewer's host refuses this model.");
  }
  throw probeRefusal("reviewer-failed", "The reviewer could not answer a one-word question.", `exit status ${status}`);
}

export const PROBES = { "claude-result": claudeProbe, "exit-status": exitStatusProbe };
