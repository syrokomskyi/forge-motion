/*
<MODULE_CONTRACT>
<purpose>dropframe — M06-T04 — SMPTE drop-frame display + transition handles</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M06-T04 — SMPTE drop-frame display + transition handles.
 * DF is DISPLAY ONLY — media frames are never skipped. For 30000/1001
 * (29.97): nominal 30, drop 2 labels at every non-tenth minute; golden
 * constants per ADVANCED-PROFILES. For 60000/1001: drop 4 with doubled
 * constants. Nonexistent labels (e.g. 00:01:00;00) reject on inverse.
 */
import { MotionError } from "../errors.js";

export type DfRate = "30000/1001" | "60000/1001";

interface DfConst {
  nominal: number;
  dropped: number;
  perTenMin: number;
  perDroppedMin: number;
}
const CONSTS: Record<DfRate, DfConst> = {
  "30000/1001": { nominal: 30, dropped: 2, perTenMin: 17982, perDroppedMin: 1798 },
  "60000/1001": { nominal: 60, dropped: 4, perTenMin: 35964, perDroppedMin: 3596 },
};

const constants = (r: DfRate): DfConst => {
  const c = CONSTS[r];
  if (!c) throw new MotionError("INVALID_SCHEMA", `drop-frame supported only for 30000/1001 and 60000/1001, not ${r}`);
  return c;
};

/** Frame count → DF label HH:MM:SS;FF (24h display wrap; the count itself
 *  is never modified). */
export function dfLabel(frames: bigint, r: DfRate): string {
  if (frames < 0n) throw new MotionError("INVALID_SCHEMA", "frame count must be nonnegative");
  const c = constants(r);
  const n = Number(frames);
  const d = Math.floor(n / c.perTenMin);
  const m = n % c.perTenMin;
  const label = n + c.dropped * 9 * d + c.dropped * Math.max(0, Math.floor((m - c.dropped) / c.perDroppedMin));
  const fps = c.nominal;
  const totalSeconds = Math.floor(label / fps);
  const ff = label % fps;
  const hh = Math.floor(totalSeconds / 3600) % 24;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const ss = totalSeconds % 60;
  const p = (v: number) => String(v).padStart(2, "0");
  return `${p(hh)}:${p(mm)}:${p(ss)};${p(ff)}`;
}

/** DF label → frame count. A skipped label (00/01 at a non-tenth minute
 *  for 29.97) is nonexistent and must reject — never silently coerce. */
export function dfFrame(label: string, r: DfRate): bigint {
  const c = constants(r);
  const m = /^(\d{2}):(\d{2}):(\d{2});(\d{2})$/.exec(label);
  if (!m) throw new MotionError("INVALID_SCHEMA", `not a DF label: ${label}`);
  const [, hh, mm, ss, ff] = m.map(Number);
  if (mm > 59 || ss > 59 || ff >= c.nominal) throw new MotionError("INVALID_SCHEMA", `label field out of range: ${label}`);
  // dropped labels exist only at non-tenth minutes — ff 0..dropped-1 at
  // second 0 of such a minute is a nonexistent label
  if (mm % 10 !== 0 && ss === 0 && ff < c.dropped)
    throw new MotionError("INVALID_SCHEMA", `nonexistent DF label ${label} — dropped at non-tenth minute`);
  const nominalCount = ((hh * 3600) + mm * 60 + ss) * c.nominal + ff;
  // dropped labels before this point: 2 (or 4) per non-tenth minute
  const totalMinutes = hh * 60 + mm;
  const droppedBefore = c.dropped * (totalMinutes - Math.floor(totalMinutes / 10));
  const n = nominalCount - droppedBefore;
  if (n < 0) throw new MotionError("INVALID_SCHEMA", `label ${label} precedes frame 0`);
  return BigInt(n);
}

/** A transition consuming N frames needs N source frames of handle on
 *  BOTH sides: the outgoing clip must have >=N frames after its last
 *  visible frame, the incoming >=N before its first. */
export function requireHandles(
  outgoing: { sourceStart: bigint; sourceEnd: bigint; lastVisibleSource: bigint },
  incoming: { sourceStart: bigint; sourceEnd: bigint; firstVisibleSource: bigint },
  overlapFrames: bigint,
): void {
  if (overlapFrames <= 0n) throw new MotionError("INVALID_SCHEMA", `overlap ${overlapFrames} must be positive — hard cuts need no handles`);
  const outAvailable = outgoing.sourceEnd - 1n - outgoing.lastVisibleSource;
  const inAvailable = incoming.firstVisibleSource - incoming.sourceStart;
  if (outAvailable < overlapFrames)
    throw new MotionError("INVALID_SCHEMA", `outgoing handle ${outAvailable} < required ${overlapFrames} — transition consumes source beyond its bounds`);
  if (inAvailable < overlapFrames)
    throw new MotionError("INVALID_SCHEMA", `incoming handle ${inAvailable} < required ${overlapFrames} — transition consumes source before its bounds`);
}
