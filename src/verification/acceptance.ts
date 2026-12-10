/*
<MODULE_CONTRACT>
<purpose>acceptance — M21-T03 — review and release decision within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M21-T03 — review and release decision.
 * A human decision binds to the exact subject/snapshot/policy triple —
 * review of stale bytes is never evidence. Technical gates and creative
 * acceptance are enforced separately: a technical pass cannot override a
 * creative reject, and release requires both. Caller separately validates
 * the reviewer's authority receipt and rehashes the actual master bytes.
 */
import { MotionError } from "../errors.js";
import { evaluateGates, GateRegistry, type Expected } from "./contracts.js";
import type { Review } from "../domain/records.js";

/** A review is current evidence only when bound to the exact expected
 *  triple — bytes reviewed must be the bytes released. */
export function reviewCurrent(review: Review, expected: Expected): boolean {
  return review.subject === expected.subject && review.snapshot === expected.snapshot && review.policy === expected.policy;
}

/** Bind a recorded review to the expected triple, with kind check. Stale
 *  or wrong-kind reviews are rejected, never coerced. */
export function bindReview(review: Review, expected: Expected, kind: Review["kind"]): Review {
  if (review.kind !== kind) throw new MotionError("DENIED", `review ${review.id} is ${review.kind}, not ${kind}`);
  if (!reviewCurrent(review, expected))
    throw new MotionError("STALE_BASE", `review ${review.id} is not bound to the current subject/snapshot/policy`);
  if (!review.authority_receipt) throw new MotionError("DENIED", `review ${review.id} has no authority receipt`);
  return review;
}

export interface ReleaseDecision {
  eligible: boolean;
  technical: Array<{ gate: string; status: string }>;
  creative: "accept" | "reject" | "request-change" | "absent" | "stale";
  reasons: string[];
}

/** Check release eligibility: every required technical gate passes at the
 *  current triple AND an authorized creative review accepted the same
 *  exact triple. The two checks are independent — order and result of one
 *  never substitutes the other. */
export function releaseDecision(
  required: ReadonlyArray<string>,
  registry: GateRegistry,
  expected: Expected,
  versions: Readonly<Record<string, string>>,
  opts: { authorized: boolean; creativeReview?: Review; applicability?: Array<{ gate: string; applicable: boolean; record?: string }> },
): ReleaseDecision {
  const reasons: string[] = [];
  const { eligible, findings } = evaluateGates(required, registry, expected, versions, opts.applicability ?? []);
  if (!eligible) reasons.push(...findings.filter((f) => f.status !== "pass").map((f) => `${f.gate}:${f.status}`));
  let creative: ReleaseDecision["creative"] = "absent";
  if (opts.creativeReview) {
    if (!reviewCurrent(opts.creativeReview, expected)) {
      creative = "stale";
      reasons.push("creative-review:stale-triple");
    } else {
      creative = opts.creativeReview.decision;
      if (creative !== "accept") reasons.push(`creative-review:${creative}`);
    }
  } else {
    reasons.push("creative-review:absent");
  }
  if (!opts.authorized) reasons.push("authority:unauthorized");
  return { eligible: eligible && creative === "accept" && opts.authorized, technical: findings, creative, reasons };
}
