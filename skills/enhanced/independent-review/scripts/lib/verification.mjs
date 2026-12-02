// What a reviewer must say about the findings an earlier round left standing, and
// what it may say. A finding becomes VERIFIED, or is retracted, only by one of
// these verdicts in a report the CLI accepted: no one else can move it there.

/**
 * Every way `report.verifications` breaks the rules of `request.previousFindings`:
 * exactly one verdict per finding asked about, none for any other, and a
 * VERIFIED only for a finding recorded as fixed.
 * `criterionResult(id)` gives an audit's result for a criterion, and is absent
 * in a change review.
 */
export function verificationErrors(request, report, criterionResult = () => undefined) {
  const asked = request.previousFindings ?? [];
  const verdicts = report.verifications ?? [];
  const errors = [];
  const times = (key) => verdicts.filter((v) => v.key === key).length;

  for (const { key } of asked) {
    if (times(key) !== 1) {
      errors.push(`${key} needs exactly one verification, and has ${times(key)}`);
    }
  }
  for (const { key } of verdicts) {
    if (!asked.some((p) => p.key === key)) errors.push(`${key} was not asked about`);
  }
  for (const { key, verdict } of verdicts) {
    const previous = asked.find((p) => p.key === key);
    if (!previous) continue;
    const result = previous.criterionId ? criterionResult(previous.criterionId) : undefined;
    if (verdict === "VERIFIED") {
      if (previous.state !== "FIXED_PENDING_VERIFICATION") {
        errors.push(
          `${key} is ${previous.state}, not recorded as fixed, so it cannot be VERIFIED. ` +
            "A finding is fixed first and verified after.",
        );
      }
      if (result !== undefined && result !== "PASS" && result !== "SUPERSEDED") {
        errors.push(`${key} is VERIFIED, but ${previous.criterionId} is ${result}`);
      }
    }
    if (verdict === "NOT_FIXED" && (result === "PASS" || result === "SUPERSEDED")) {
      errors.push(`${key} is NOT_FIXED, but ${previous.criterionId} is ${result}`);
    }
  }
  return errors;
}

/** Whether a NOT_FIXED verdict already speaks for `criterionId`, as a finding of this report would. */
export const stillFailing = (request, report, criterionId) =>
  (report.verifications ?? []).some(
    ({ key, verdict }) =>
      verdict === "NOT_FIXED" &&
      (request.previousFindings ?? []).some((p) => p.key === key && p.criterionId === criterionId),
  );
