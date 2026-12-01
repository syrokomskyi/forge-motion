/** M18-T01 — timed reference records.
 * A Reference binds a source to an exact half-open time range at a
 * declared rate, an observed technique, the inference drawn from it,
 * rights and frame-evidence hashes. Observation is data — validation is
 * a separate verdict: unverifiable evidence marks the record
 * not-validated, never throws away the record silently.
 */
import { MotionError } from "../errors.js";
/** Create a validated-shape reference record (schema checks only —
 *  evidence verification is a separate step). */
export function referenceRecord(input) {
    if (BigInt(input.time_range.end) <= BigInt(input.time_range.start))
        throw new MotionError("INVALID_SCHEMA", `reference ${input.id} inverted time range`);
    if (BigInt(input.rate.num) <= 0n || BigInt(input.rate.den) <= 0n)
        throw new MotionError("INVALID_SCHEMA", `reference ${input.id} nonpositive rate`);
    if (!input.observation.trim())
        throw new MotionError("INVALID_SCHEMA", `reference ${input.id} needs an observed technique`);
    if (!input.evidence.length)
        throw new MotionError("INVALID_SCHEMA", `reference ${input.id} needs at least one frame-evidence hash`);
    return {
        schema: "forge-motion/reference@1", ...input,
        evidence: Object.freeze([...input.evidence]),
    };
}
/** Half-open containment: the reference covers [start,end) — a frame is
 *  in range iff start <= f < end. */
export function referenceAt(ref, frame) {
    return frame >= BigInt(ref.time_range.start) && frame < BigInt(ref.time_range.end);
}
/** Verify attached evidence hashes against the evidence resolver.
 *  Every declared hash must resolve to an existing verified artifact —
 *  otherwise the observation is marked not-validated (data kept). */
export function validateEvidence(ref, resolve) {
    return ref.evidence.every((h) => resolve(h)) ? "validated" : "not-validated";
}
