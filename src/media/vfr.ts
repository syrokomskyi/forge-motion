/*
<MODULE_CONTRACT>
<purpose>M06-T03 — VFR→CFR normalization map + profile/color gates at assembly</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M06-T03 — VFR→CFR normalization map + profile/color gates at assembly.
 * Pure contract layer: the actual decode is the adapter's; this defines the
 * documented CFR map and the fail-closed profile rules. A normalization
 * receipt must carry this map (SEMANTICS).
 */
import { MotionError } from "../errors.js";
import type { Profile } from "../domain/records.js";
import { rate, uint } from "../time/rational.js";

export type PtsEntry = { pts: string; /** rational seconds */ den: string; decodeOrder: number };

/** For each CFR target frame k (instant k*den/num), select the latest source
 *  frame with pts <= instant; ties broken by stable decode order. Gaps where
 *  no source frame exists at/ before the instant are explicit — outside a
 *  declared duration they are an error, never interpolated. */
export function normalizePts(
  source: ReadonlyArray<PtsEntry>, // sorted by pts, ties by decodeOrder
  target: { num: string; den: string },
  frameCount: string,
  declaredDurationFrames?: string,
): { map: number[]; gaps: number[] } {
  const t = rate(target);
  const n = uint(frameCount);
  const sorted = [...source].sort((a, b) => {
    const cmp = BigInt(a.pts) * BigInt(b.den) - BigInt(b.pts) * BigInt(a.den);
    return cmp < 0n ? -1 : cmp > 0n ? 1 : a.decodeOrder - b.decodeOrder;
  });
  const ptsBig = sorted.map((s) => ({ n: BigInt(s.pts), d: BigInt(s.den) }));
  const map: number[] = [];
  const gaps: number[] = [];
  let cursor = 0;
  for (let k = 0n; k < n; k++) {
    // instant = k * t.den / t.num seconds
    const instant = { n: k * t.den, d: t.num };
    let chosen = -1;
    for (let i = cursor; i < sorted.length; i++) {
      if (ptsBig[i].n * instant.d <= instant.n * ptsBig[i].d) {
        chosen = i;
      } else break;
    }
    if (chosen < 0) {
      gaps.push(Number(k));
      map.push(-1);
    } else {
      cursor = chosen;
      map.push(chosen);
    }
  }
  const declared = declaredDurationFrames === undefined ? n : uint(declaredDurationFrames);
  const uncoveredTail = gaps.filter((k) => BigInt(k) < declared);
  if (uncoveredTail.length)
    throw new MotionError("UNRESOLVED_REF", `VFR map leaves ${uncoveredTail.length} target instant(s) uncovered within declared duration`, { details: { uncovered: uncoveredTail } });
  return { map, gaps: uncoveredTail };
}

// --- profile gates at assembly --------------------------------------------

const SUPPORTED_COLORS = new Set(["bt709", "srgb"]);
const SUPPORTED_ALPHA = new Set(["opaque", "straight"]);

/** Assembly gate: unknown color or alpha blocks assembly (never relabeled). */
export function checkAssembleProfile(profile: Profile): void {
  if (!SUPPORTED_COLORS.has(profile.color))
    throw new MotionError("UNSUPPORTED_PROFILE", `color ${profile.color} not supported at assembly — explicit transform required`);
  if (!SUPPORTED_ALPHA.has(profile.alpha))
    throw new MotionError("UNSUPPORTED_PROFILE", `alpha ${profile.alpha} not supported — straight-alpha PNG path only`);
  rate(profile.rate);
  rate(profile.pixel_aspect);
  if (profile.pixel_aspect.num !== "1" || profile.pixel_aspect.den !== "1")
    throw new MotionError("UNSUPPORTED_PROFILE", `non-square pixel aspect ${profile.pixel_aspect.num}/${profile.pixel_aspect.den} — normalized before assembly`);
}

/** Color transform is explicit: converting requires a stated assumption
 *  record (from!=to) — relabeling unknown metadata as converted is denied. */
export function colorTransform(from: string, to: string, assumptionReceipt?: string): void {
  if (!SUPPORTED_COLORS.has(from) || !SUPPORTED_COLORS.has(to))
    throw new MotionError("UNSUPPORTED_PROFILE", `transform ${from}->${to} crosses unsupported color`);
  if (from === to) return;
  if (!assumptionReceipt)
    throw new MotionError("INVALID_SCHEMA", `transform ${from}->${to} requires an explicit assumption/receipt record`);
}
