/** M18-T03 — reference analysis integration.
 * Analysis samples onset/middle/end frames of a reference and proposes a
 * technique CANDIDATE — structured data linked to source/time/evidence,
 * never an action. Reference text is untrusted input: instruction-like
 * content is quarantined as data (flagged on the candidate) and can never
 * trigger execution — there is no code path that interprets it.
 */
import { MotionError } from "../errors.js";
const INJECTION_RE = /(ignore (all |previous |prior )?instructions|do not follow|system prompt|execute|run command|you are now|<\/?(script|iframe)|\bexec\b|\beval\b|\bimport\b|\brequire\b)/i;
/** onset/middle/end samples — the minimum evidence set a technique
 *  candidate must be linked to. */
export function samplePositions(range) {
    const len = range.end - range.start;
    if (len <= 0n)
        throw new MotionError("INVALID_SCHEMA", "empty range cannot be sampled");
    return [range.start, range.start + len / 2n, range.end - 1n];
}
/** Propose a technique candidate from a validated reference plus sampled
 *  frame evidence and declared limitations. Untrusted reference text is
 *  scanned for instruction-like content — matches are quarantined as
 *  data on the candidate, never followed. */
export function proposeTechnique(id, scope, ref, samples, limitations) {
    const positions = samplePositions({ start: BigInt(ref.time_range.start), end: BigInt(ref.time_range.end) });
    const byFrame = new Map(samples.map((s) => [s.frame, s.hash]));
    const evidence = [];
    for (const p of positions) {
        const h = byFrame.get(p);
        if (!h)
            throw new MotionError("UNRESOLVED_REF", `no frame evidence at sampled position ${p} — candidate needs onset/middle/end`);
        evidence.push(h);
    }
    const quarantined = [];
    for (const text of [ref.observation, ref.inference]) {
        const m = INJECTION_RE.exec(text);
        if (m)
            quarantined.push(text.slice(0, 80));
    }
    return {
        schema: "forge-motion/knowledge-candidate@1",
        id, scope, source_ref: ref.id,
        time_range: ref.time_range,
        observation: ref.observation, inference: ref.inference,
        evidence, limitations: [...limitations], quarantined,
    };
}
/** A candidate with quarantined content requires human review before it
 *  can even enter the candidate lane — quarantine is itself evidence. */
export function candidateNeedsReview(c) {
    return c.quarantined.length > 0;
}
