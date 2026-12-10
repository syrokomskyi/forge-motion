/*
<MODULE_CONTRACT>
<purpose>validate — M06-T02 — cut/timeline validation within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M06-T02 — cut/timeline validation.
 * Hard-cut track semantics (B2): clip sources bounded by the take's actual
 * frames, destinations in order with exact coverage of [0,cut.frames),
 * no gaps/overlaps; audio destination samples bounded by the cut's own
 * sample extent; source bound checked against probed asset samples.
 */
import { MotionError } from "../errors.js";
import type { Cut, Finding, Take } from "../domain/records.js";
import type { RecordStore } from "../domain/resolver.js";
import { resolveRef } from "../domain/resolver.js";
import { intervalSamples, sampleBoundary, uint } from "../time/rational.js";

export function validateCut(cut: Cut, store: RecordStore): Finding[] {
  const findings: Finding[] = [];
  const push = (code: string, path: string, message: string): void => void findings.push({ code, path, message });

  const cutFrames = uint(cut.frames);
  const rate = cut.profile.rate;
  const cutSamples = intervalSamples({ start: "0", end: cut.frames }, rate, cut.profile.sample_rate);

  let cursor = 0n;
  for (const [i, clip] of cut.video.entries()) {
    const path = `video[${i}]`;
    const src = { start: uint(clip.source.start), end: uint(clip.source.end) };
    const dst = { start: uint(clip.destination.start), end: uint(clip.destination.end) };
    if (src.end <= src.start) push("INVALID_SCHEMA", `${path}.source`, `empty or reversed source range [${src.start},${src.end})`);
    if (dst.end <= dst.start) push("INVALID_SCHEMA", `${path}.destination`, `empty or reversed destination range`);
    if (src.end - src.start !== dst.end - dst.start)
      push("INVALID_SCHEMA", path, "source/destination lengths differ — speed change is not a B2 feature");
    if (dst.start !== cursor)
      push("INVALID_SCHEMA", path, `destination ${dst.start} ${dst.start > cursor ? "leaves a gap" : "overlaps"} at ${cursor} — hard-cut track requires exact coverage`);
    cursor = dst.end;
    try {
      const { record } = resolveRef(clip.take, store, { kind: "take" });
      const take = record as Take;
      const takeFrames = uint(take.frames);
      if (src.end > takeFrames)
        push("UNRESOLVED_REF", `${path}.source`, `source end ${src.end} exceeds take ${take.id} frames ${takeFrames} — actual decoded bounds, not inferred`);
    } catch (e) {
      push(e instanceof MotionError ? e.code : "INVALID_SCHEMA", `${path}.take`, e instanceof Error ? e.message : String(e));
    }
  }
  if (cursor !== cutFrames)
    push("INVALID_SCHEMA", "video", `coverage ends at ${cursor}, cut declares ${cutFrames} frames`);

  for (const [i, audio] of cut.audio.entries()) {
    const path = `audio[${i}]`;
    const src = { start: uint(audio.source_samples.start), end: uint(audio.source_samples.end) };
    const dst = { start: uint(audio.destination_samples.start), end: uint(audio.destination_samples.end) };
    if (src.end <= src.start || dst.end <= dst.start) push("INVALID_SCHEMA", path, "empty or reversed sample range");
    if (src.end - src.start !== dst.end - dst.start) push("INVALID_SCHEMA", path, "source/destination sample lengths differ");
    if (dst.end > cutSamples)
      push("INVALID_SCHEMA", `${path}.destination_samples`, `audio destination ${dst.end} exceeds cut extent ${cutSamples} samples`);
  }
  return findings;
}

export function assertValidCut(cut: Cut, store: RecordStore): void {
  const findings = validateCut(cut, store);
  if (findings.length)
    throw new MotionError(findings[0].code as never, `cut invalid: ${findings[0].path} ${findings[0].message}`, { details: { findings } });
}

export { sampleBoundary };
