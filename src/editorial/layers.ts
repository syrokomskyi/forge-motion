/*
<MODULE_CONTRACT>
<purpose>layers — M12-T04 — layer compositing and transitions (cut@2) within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M12-T04 — layer compositing and transitions (cut@2).
 * Alpha-over runs in linear premultiplied space exactly as the contract
 * fixes it: out.a = fg.a + bg.a(1-fg.a), out.rgb_p = fg.rgb_p +
 * bg.rgb_p(1-fg.a), unpremultiply iff alpha nonzero. Crossfade consumes
 * N>0 overlapping frames with valid handles on BOTH sources; weight at
 * overlap frame i is (i+1)/(N+1). Any other blend or transition type
 * rejects explicitly — unknowns are never approximated.
 */
import { MotionError } from "../errors.js";
import type { Ref } from "../domain/records.js";

export interface LayerClip {
  id: string;
  take: Ref;
  source: { start: bigint; end: bigint };
  destination: { start: bigint; end: bigint };
  opacityPermille: number; // 0..1000
  blend: "over";
}

export interface VideoTrack {
  id: string;
  order: number;
  clips: LayerClip[];
}

export type Transition =
  | { kind: "crossfade"; id: string; outgoing: string; incoming: string; frames: bigint }
  | { kind: string; id: string; outgoing: string; incoming: string; frames: bigint };

export interface CutV2 {
  schema: "forge-motion/cut@2";
  id: string;
  video_tracks: VideoTrack[];
  transitions: Transition[];
  /** Declared background required wherever a base-track gap exists. */
  background: { color: [number, number, number, number] } | null;
}

/** Structural validation — unique ids, z-order, half-open ranges,
 *  overlap only inside an exactly-covering declared transition, and
 *  sufficient handles on both sources. */
export function validateCutV2(cut: CutV2): void {
  const clipIds = new Map<string, LayerClip>();
  for (const t of cut.video_tracks) {
    for (const c of t.clips) {
      if (clipIds.has(c.id)) throw new MotionError("INVALID_SCHEMA", `duplicate clip id ${c.id}`);
      if (c.source.end <= c.source.start || c.destination.end <= c.destination.start)
        throw new MotionError("INVALID_SCHEMA", `clip ${c.id} has an inverted range`);
      if (c.source.end - c.source.start !== c.destination.end - c.destination.start)
        throw new MotionError("INVALID_SCHEMA", `clip ${c.id} source/destination length mismatch — no implicit respeed`);
      if (!Number.isInteger(c.opacityPermille) || c.opacityPermille < 0 || c.opacityPermille > 1000)
        throw new MotionError("INVALID_SCHEMA", `clip ${c.id} opacity ${c.opacityPermille} outside integer permille`);
      if (c.blend !== "over") throw new MotionError("INVALID_SCHEMA", `clip ${c.id} blend ${c.blend} unimplemented — bake instead`);
      clipIds.set(c.id, c);
    }
  }
  const transitionFor = new Map<string, Transition>();
  for (const t of cut.transitions) {
    if (t.kind !== "crossfade")
      throw new MotionError("INVALID_SCHEMA", `transition ${t.id} kind ${t.kind} unimplemented — new conformance fixture required`);
    if (t.frames <= 0n) throw new MotionError("INVALID_SCHEMA", `transition ${t.id} must consume a positive frame count`);
    const out = clipIds.get(t.outgoing), inc = clipIds.get(t.incoming);
    if (!out || !inc) throw new MotionError("UNRESOLVED_REF", `transition ${t.id} references unknown clip`);
    // the transition must cover exactly the overlap between the two clips
    const overlapStart = inc.destination.start, overlapEnd = out.destination.end;
    const overlap = overlapEnd - overlapStart;
    if (overlap !== t.frames)
      throw new MotionError("INVALID_SCHEMA", `transition ${t.id} covers ${t.frames} but clip overlap is ${overlap} — must match exactly`);
    // both clips supply source for the whole overlap — each needs >=N
    // frames of its mapped source inside declared bounds
    if (out.source.end - out.source.start < t.frames)
      throw new MotionError("INVALID_SCHEMA", `transition ${t.id} outgoing clip has only ${out.source.end - out.source.start} source frames < ${t.frames} — insufficient handle`);
    if (inc.source.end - inc.source.start < t.frames)
      throw new MotionError("INVALID_SCHEMA", `transition ${t.id} incoming clip has only ${inc.source.end - inc.source.start} source frames < ${t.frames} — insufficient handle`);
    transitionFor.set(t.id, t);
  }
  // base track (order 0): overlaps legal only where a transition covers
  // them exactly; uncovered gaps need a declared background
  const base = [...(cut.video_tracks.find((t) => t.order === 0)?.clips ?? [])].sort(
    (a, b) => (a.destination.start < b.destination.start ? -1 : 1),
  );
  for (let i = 1; i < base.length; i++) {
    const prev = base[i - 1], cur = base[i];
    if (cur.destination.start < prev.destination.end) {
      const covered = cut.transitions.some((t) => t.outgoing === prev.id && t.incoming === cur.id);
      if (!covered) throw new MotionError("INVALID_SCHEMA", `overlap ${prev.id}→${cur.id} lacks an exact-covering transition`);
    } else if (cur.destination.start > prev.destination.end && !cut.background) {
      throw new MotionError("INVALID_SCHEMA", `base-track gap ${prev.destination.end}→${cur.destination.start} needs declared background`);
    }
  }
}

const srgbToLinear = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const linearToSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** One pixel of alpha-over in linear premultiplied space — the contract
 *  formula verbatim. Returns straight (unpremultiplied) sRGB bytes. */
export function overPixel(fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] {
  const fa = fg[3] / 255, ba = bg[3] / 255;
  const outA = fa + ba * (1 - fa);
  if (outA === 0) return [0, 0, 0, 0];
  const out: [number, number, number, number] = [0, 0, 0, Math.round(outA * 255)];
  for (let i = 0; i < 3; i++) {
    const f = srgbToLinear(fg[i] / 255) * fa;
    const b = srgbToLinear(bg[i] / 255) * ba;
    const p = f + b * (1 - fa);
    out[i] = Math.round(linearToSrgb(p / outA) * 255);
  }
  return out;
}

/** Composite two same-size straight-alpha RGBA frames. */
export function compositeFrame(fg: Uint8Array, bg: Uint8Array): Uint8Array {
  if (fg.length !== bg.length || fg.length % 4 !== 0)
    throw new MotionError("INVALID_SCHEMA", `composite needs equal-size RGBA buffers (${fg.length} vs ${bg.length})`);
  const out = new Uint8Array(fg.length);
  for (let i = 0; i < fg.length; i += 4) {
    const [r, g, b, a] = overPixel([fg[i], fg[i + 1], fg[i + 2], fg[i + 3]], [bg[i], bg[i + 1], bg[i + 2], bg[i + 3]]);
    out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = a;
  }
  return out;
}

/** Crossfade between two RGBA frames at overlap index i of N — weight
 *  (i+1)/(N+1) applied to the incoming source in sRGB space. */
export function crossfadeFrame(outgoing: Uint8Array, incoming: Uint8Array, i: bigint, n: bigint): Uint8Array {
  if (outgoing.length !== incoming.length) throw new MotionError("INVALID_SCHEMA", "crossfade needs equal-size frames");
  if (i < 0n || i >= n || n <= 0n) throw new MotionError("INVALID_SCHEMA", `crossfade index ${i} outside overlap 0..${n - 1n}`);
  const w = Number(i + 1n) / Number(n + 1n);
  const out = new Uint8Array(outgoing.length);
  for (let p = 0; p < outgoing.length; p++) out[p] = Math.round(outgoing[p] * (1 - w) + incoming[p] * w);
  return out;
}
