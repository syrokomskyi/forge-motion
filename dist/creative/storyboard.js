/** M16-T02 — storyboard and animatic.
 * A shot list is a validated plan under an approved intent ref: stable
 * shot IDs, entry/exit conditions and audio cue points. The hard rule:
 * shot frames sum to the intended duration exactly — no drift, no
 * implicit tail. A missing intent ref or an inconsistent boundary fails.
 */
import { MotionError } from "../errors.js";
import { isId } from "../domain/records.js";
/** Build the shot list for an intent: frames validated as positive
 *  integers, IDs stable and unique, boundaries contiguous by construction. */
export function createShotList(input) {
    if (!input.intent)
        throw new MotionError("UNRESOLVED_REF", "shot list requires an approved intent ref");
    if (!input.scenes.length)
        throw new MotionError("INVALID_SCHEMA", "shot list needs at least one scene");
    const intended = BigInt(input.intendedFrames);
    if (intended <= 0n)
        throw new MotionError("INVALID_SCHEMA", `intended duration ${intended} not positive`);
    const prefix = input.prefix ?? "sh";
    const seen = new Set();
    const shots = [];
    const audioCues = [];
    let total = 0n;
    let cursor = 0n;
    for (const [i, s] of input.scenes.entries()) {
        const frames = BigInt(s.frames);
        if (frames <= 0n)
            throw new MotionError("INVALID_SCHEMA", `scene ${s.label} frames ${frames} not positive`);
        if (!s.entry.trim() || !s.exit.trim())
            throw new MotionError("INVALID_SCHEMA", `scene ${s.label} lacks entry/exit conditions`);
        const id = `${prefix}${String(i + 1).padStart(3, "0")}`;
        if (!isId(id) || seen.has(id))
            throw new MotionError("INVALID_SCHEMA", `shot id ${id} malformed or duplicated`);
        seen.add(id);
        if (s.audioCueFrame !== undefined) {
            const cue = BigInt(s.audioCueFrame);
            if (cue >= frames)
                throw new MotionError("INVALID_SCHEMA", `audio cue ${cue} beyond ${s.label} frames ${frames}`);
            audioCues.push({ shot: id, frame: cursor + cue });
        }
        shots.push({
            schema: "forge-motion/shot@1",
            id,
            scope: input.scope,
            sequence: s.sequence,
            label: s.label,
            frames: frames.toString(),
            intent: input.intent,
            assets: s.assets ?? [],
            entry: s.entry,
            exit: s.exit,
            capabilities: s.capabilities ?? [],
        });
        total += frames;
        cursor += frames;
    }
    if (total !== intended)
        throw new MotionError("INVALID_SCHEMA", `shot list sums to ${total} frames, intended ${intended} — fix scene durations, no implicit tail`);
    return { shots, totalFrames: total, audioCues };
}
/** Boundary consistency between consecutive shots: exit text must be
 *  consistent with the next shot's declared entry (same hand-off token). */
export function checkBoundaries(plan, handoffs) {
    for (const [i, s] of plan.shots.entries()) {
        const h = handoffs[i];
        if (!h)
            continue;
        if (s.exit !== h.exit || plan.shots[i + 1]?.entry !== h.entry)
            throw new MotionError("INVALID_SCHEMA", `boundary after ${s.id} inconsistent: exit ${JSON.stringify(s.exit)} vs declared ${JSON.stringify(h.exit)}`);
    }
}
