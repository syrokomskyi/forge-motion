/** M21-T01 — gate contracts first.
 * GateResult = {gate,version,subject,snapshot,policy,result,evidence}.
 * Currency requires ALL of subject/snapshot/policy/version to match — an
 * absent result never defaults to pass.
 */
import { MotionError } from "../errors.js";
/** Oracle gate_current: subject+snapshot+policy triple + exact version. */
export function gateCurrent(gate, expected, version) {
    return gate.subject === expected.subject && gate.snapshot === expected.snapshot && gate.policy === expected.policy && gate.version === version;
}
/** Registry of produced gate results, keyed by gate id. */
export class GateRegistry {
    results = new Map();
    register(result) {
        const existing = this.results.get(result.gate);
        if (existing && existing !== result)
            throw new MotionError("INVALID_SCHEMA", `gate ${result.gate} already has a registered result at this revision`);
        this.results.set(result.gate, result);
    }
    get(gate) {
        return this.results.get(gate);
    }
}
/** Evaluate required gates against the registry at a subject revision.
 *  Absent result => not eligible (never defaults to pass). not-applicable
 *  needs a policy-approved applicability record — B2 mandatory gates may
 *  not be skipped. */
export function evaluateGates(required, registry, expected, versions, applicability = []) {
    const findings = [];
    let eligible = true;
    const applicabilityRecord = new Map(applicability.map((a) => [a.gate, a]));
    for (const gateId of required) {
        const app = applicabilityRecord.get(gateId);
        if (app && !app.applicable) {
            if (!app.record) {
                findings.push({ gate: gateId, status: "not-applicable-unapproved" });
                eligible = false;
                continue;
            }
            findings.push({ gate: gateId, status: "not-applicable" });
            continue;
        }
        const result = registry.get(gateId);
        const version = versions[gateId];
        if (!version) {
            findings.push({ gate: gateId, status: "version-unknown" });
            eligible = false;
            continue;
        }
        if (!result) {
            findings.push({ gate: gateId, status: "absent" });
            eligible = false;
            continue;
        }
        if (!gateCurrent(result, expected, version)) {
            findings.push({ gate: gateId, status: "stale" });
            eligible = false;
            continue;
        }
        if (result.result !== "pass") {
            findings.push({ gate: gateId, status: result.result });
            eligible = false;
            continue;
        }
        findings.push({ gate: gateId, status: "pass" });
    }
    return { eligible, findings };
}
/** Pure release eligibility — caller separately rehashes actual bytes,
 *  validates actor/authority and the native release gate (M21-T02+). */
export function releaseEligible(required, registry, expected, versions, authorized, creativeReview) {
    if (!authorized || !creativeReview || creativeReview.kind !== "creative" || creativeReview.decision !== "accept")
        return false;
    if (creativeReview.subject !== expected.subject || creativeReview.snapshot !== expected.snapshot || creativeReview.policy !== expected.policy)
        return false;
    return evaluateGates(required, registry, expected, versions).eligible;
}
