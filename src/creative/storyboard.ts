/*
<MODULE_CONTRACT>
<purpose>M16-T02 — storyboard and animatic within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M16-T02 — storyboard and animatic.
 * A shot list is a validated plan under an approved intent ref: stable
 * shot IDs, entry/exit conditions and audio cue points. The hard rule:
 * shot frames sum to the intended duration exactly — no drift, no
 * implicit tail. A missing intent ref or an inconsistent boundary fails.
 */
import { MotionError } from "../errors.js";
import { isId } from "../domain/records.js";
import type { Id, Ref, Shot } from "../domain/records.js";

export interface SceneSpec {
  sequence: Id;
  label: string;
  frames: bigint | number | string;
  assets?: ReadonlyArray<Ref>;
  entry: string; // entry condition describing the first frame
  exit: string; // exit condition / hand-off to next shot
  capabilities?: ReadonlyArray<Id>;
  audioCueFrame?: bigint | number | string; // frame offset inside the shot
}

export interface ShotPlan {
  shots: Shot[];
  totalFrames: bigint;
  audioCues: Array<{ shot: Id; frame: bigint }>;
}

/** Build the shot list for an intent: frames validated as positive
 *  integers, IDs stable and unique, boundaries contiguous by construction. */
export function createShotList(input: {
  intent: Ref | null | undefined;
  scope: Shot["scope"];
  intendedFrames: bigint | number | string;
  scenes: ReadonlyArray<SceneSpec>;
  prefix?: string;
}): ShotPlan {
  if (!input.intent) throw new MotionError("UNRESOLVED_REF", "shot list requires an approved intent ref");
  if (!input.scenes.length) throw new MotionError("INVALID_SCHEMA", "shot list needs at least one scene");
  const intended = BigInt(input.intendedFrames);
  if (intended <= 0n) throw new MotionError("INVALID_SCHEMA", `intended duration ${intended} not positive`);
  const prefix = input.prefix ?? "sh";
  const seen = new Set<Id>();
  const shots: Shot[] = [];
  const audioCues: ShotPlan["audioCues"] = [];
  let total = 0n;
  let cursor = 0n;
  for (const [i, s] of input.scenes.entries()) {
    const frames = BigInt(s.frames);
    if (frames <= 0n) throw new MotionError("INVALID_SCHEMA", `scene ${s.label} frames ${frames} not positive`);
    if (!s.entry.trim() || !s.exit.trim())
      throw new MotionError("INVALID_SCHEMA", `scene ${s.label} lacks entry/exit conditions`);
    const id = `${prefix}${String(i + 1).padStart(3, "0")}`;
    if (!isId(id) || seen.has(id)) throw new MotionError("INVALID_SCHEMA", `shot id ${id} malformed or duplicated`);
    seen.add(id);
    if (s.audioCueFrame !== undefined) {
      const cue = BigInt(s.audioCueFrame);
      if (cue >= frames) throw new MotionError("INVALID_SCHEMA", `audio cue ${cue} beyond ${s.label} frames ${frames}`);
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
export function checkBoundaries(plan: ShotPlan, handoffs: ReadonlyArray<{ exit: string; entry: string }>): void {
  for (const [i, s] of plan.shots.entries()) {
    const h = handoffs[i];
    if (!h) continue;
    if (s.exit !== h.exit || plan.shots[i + 1]?.entry !== h.entry)
      throw new MotionError("INVALID_SCHEMA", `boundary after ${s.id} inconsistent: exit ${JSON.stringify(s.exit)} vs declared ${JSON.stringify(h.exit)}`);
  }
}
