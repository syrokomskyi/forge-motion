/** M20-T01/T02 — observation capture and promotion pipeline.
 * An observation is an append-only record of an attempt — saving it never
 * mutates an accepted rule (self-edit of accepted knowledge is rejected
 * at the boundary). Promotion moves candidate → validated → approved
 * only through the native workflow: trusted authority receipt, clean
 * lineage scan (no private-scope provenance), privacy/consent check, and
 * it produces a NEW record revision — never an in-place rewrite.
 */
import { createHash } from "node:crypto";
import { MotionError } from "../errors.js";
const observations = new Map();
/** Append an observation — local-only capture; no rule changes. */
export function appendObservation(obs) {
    if (observations.has(obs.id))
        throw new MotionError("INVALID_SCHEMA", `observation ${obs.id} already recorded — observations are append-only`);
    if (!obs.evidence.length)
        throw new MotionError("INVALID_SCHEMA", `observation ${obs.id} needs evidence`);
    observations.set(obs.id, obs);
}
/** Self-edit of an accepted rule through the observation lane is always
 *  rejected — accepted knowledge changes only via promotion. */
export function rejectSelfEdit(existing, edit) {
    throw new MotionError("DENIED", `accepted entry ${existing.id} cannot be self-edited by observation ${edit.id} — use the promotion pipeline`);
}
/** observation → candidate knowledge record (status: candidate). */
export function propose(id, obs, appliesTo = []) {
    const stored = observations.get(obs.id);
    if (!stored)
        throw new MotionError("UNRESOLVED_REF", `observation ${obs.id} not captured`);
    const body = JSON.stringify({ attempt: stored.attempt, result: stored.result, lesson: stored.candidate_lesson, context: stored.context });
    return {
        schema: "forge-motion/knowledge@1", id, scope: stored.scope, kind: "observation",
        status: "candidate", provenance: [stored.id], applies_to: appliesTo, excludes: [],
        evidence: [...stored.evidence], body_sha256: createHash("sha256").update(body).digest("hex"),
    };
}
/** Lineage scan — promotion to validated/approved requires every
 *  provenance hop to be clean of private material unless a consent
 *  record covers it. */
export function lineageClean(k, consent) {
    const privateish = (s) => /private|client:|project:/i.test(s);
    if (k.scope.kind !== "public" && !consent)
        return false;
    return !k.provenance.some(privateish) || Boolean(consent);
}
/** Promote a candidate one step (candidate→validated or →approved via
 *  validated record in hand). Returns a NEW record — a fresh revision,
 *  never a mutation of the accepted one. */
export function promote(req, trustedReceipts, opts = {}) {
    if (!trustedReceipts.includes(req.authority_receipt))
        throw new MotionError("DENIED", `promotion of ${req.candidate.id} needs a trusted authority receipt`);
    if (req.candidate.status !== "candidate" && req.candidate.status !== "validated")
        throw new MotionError("DENIED", `only candidate/validated entries promote — ${req.candidate.id} is ${req.candidate.status}`);
    if (!lineageClean(req.candidate, req.privacyConsent))
        throw new MotionError("DENIED", `lineage of ${req.candidate.id} carries private material without consent — promotion blocked`);
    const next = { ...req.candidate, status: req.toStatus };
    next.body_sha256 = createHash("sha256").update(JSON.stringify({ ...next, body_sha256: undefined })).digest("hex");
    return next;
}
/** Retire an approved entry — also a new revision, status retired. */
export function retire(entry, authorityReceipt, trustedReceipts) {
    if (!trustedReceipts.includes(authorityReceipt))
        throw new MotionError("DENIED", "retire needs a trusted authority receipt");
    if (entry.status !== "approved")
        throw new MotionError("DENIED", `only approved entries retire — ${entry.id} is ${entry.status}`);
    const next = { ...entry, status: "retired" };
    next.body_sha256 = createHash("sha256").update(JSON.stringify({ ...next, body_sha256: undefined })).digest("hex");
    return next;
}
