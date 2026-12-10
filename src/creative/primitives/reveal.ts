/*
<MODULE_CONTRACT>
<purpose>M17-T02 — primitive: "foundry reveal" (original, seekable) within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M17-T02 — primitive: "foundry reveal" (original, seekable).
 * A reveal that reads as molten light pouring across the frame: a diagonal
 * luminance front with a hot leading edge sweeps the scene, then cools to
 * the brand surface. Fully parameterized and deterministic — the same
 * frame index always seeks the same state. Private brand parameters are
 * scope-bound: a brand palette may only be used inside its own
 * client/project scope, never in a public composition. Parameter ranges
 * are validated, not clamped.
 */
import { MotionError } from "../../errors.js";
import type { Id, Scope } from "../../domain/records.js";

export interface RevealParams {
  id: Id;
  scope: Scope;
  durationFrames: number; // 12..300
  direction: "left-to-right" | "right-to-left" | "top-to-bottom" | "bottom-to-top";
  feather: number; // 0..1 — edge softness fraction of travel
  heat: number; // 0..1 — leading-edge luminance overshoot
  accentHex: string; // #rrggbb — cooled surface accent
  brandScope?: Scope; // when set, accent belongs to a private brand
}

const DIR_VECTOR: Record<RevealParams["direction"], { x: number; y: number }> = {
  "left-to-right": { x: 1, y: 0.25 },
  "right-to-left": { x: -1, y: 0.25 },
  "top-to-bottom": { x: 0.15, y: 1 },
  "bottom-to-top": { x: -0.15, y: -1 },
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function validateRevealParams(p: RevealParams, callerScope: Scope): void {
  if (p.durationFrames < 12 || p.durationFrames > 300)
    throw new MotionError("INVALID_SCHEMA", `reveal duration ${p.durationFrames} outside 12..300 frames`);
  if (p.feather < 0 || p.feather > 1) throw new MotionError("INVALID_SCHEMA", `feather ${p.feather} outside 0..1`);
  if (p.heat < 0 || p.heat > 1) throw new MotionError("INVALID_SCHEMA", `heat ${p.heat} outside 0..1`);
  if (!HEX_RE.test(p.accentHex)) throw new MotionError("INVALID_SCHEMA", `accent ${p.accentHex} is not #rrggbb`);
  if (p.brandScope && (p.brandScope.kind !== callerScope.kind || p.brandScope.id !== callerScope.id))
    throw new MotionError("DENIED", `brand palette of ${p.brandScope.kind}:${p.brandScope.id} cannot be used in ${callerScope.kind}:${callerScope.id} — private brand never crosses scope`);
  if (!DIR_VECTOR[p.direction]) throw new MotionError("INVALID_SCHEMA", `direction ${p.direction} unknown`);
}

export interface RevealState {
  frame: number;
  progress: number; // 0..1 eased (smoothstep)
  front: { x: number; y: number }; // leading-edge position in normalized coords
  edgeHeat: number; // 0..1 luminance of the front
  coverage: number; // 0..1 revealed fraction
  accentMix: number; // 0..1 cooling toward brand accent
}

const smoothstep = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Seek the exact state at a frame index — pure function, deterministic. */
export function seekReveal(p: RevealParams, frame: number): RevealState {
  if (!Number.isInteger(frame)) throw new MotionError("INVALID_SCHEMA", `frame ${frame} not an integer`);
  const raw = frame / (p.durationFrames - 1);
  const progress = smoothstep(Math.min(1, Math.max(0, raw)));
  const v = DIR_VECTOR[p.direction];
  const span = 1 + p.feather; // front travels past the frame by the feather amount
  const front = {
    x: (v.x >= 0 ? -p.feather + progress * span : 1 + p.feather - progress * span) * Math.abs(v.x) || 0,
    y: (v.y >= 0 ? -p.feather + progress * span : 1 + p.feather - progress * span) * Math.abs(v.y),
  };
  const edgeHeat = p.heat * (1 - progress) * (frame >= 0 && frame < p.durationFrames ? 1 : 0);
  const coverage = Math.min(1, Math.max(0, progress * span - p.feather * 0.5)) ;
  const accentMix = smoothstep(Math.min(1, Math.max(0, progress * 1.5 - 0.5))); // cools during second half
  return { frame, progress, front, edgeHeat, coverage, accentMix };
}

/** Emit a deterministic HyperFrames composition previewing the reveal —
 *  timed elements with data-start, paused root timeline, no wall clock. */
export function emitRevealComposition(p: RevealParams, fps: number): string {
  const dur = p.durationFrames / fps;
  const dir = DIR_VECTOR[p.direction];
  const sweepX = Math.round(dir.x * 120);
  const sweepY = Math.round(dir.y * 120);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#0b0e14;overflow:hidden}
.clip{position:absolute;inset:0}
#surface{position:absolute;inset:0;background:${p.accentHex}}
#front{position:absolute;inset:-20%;background:linear-gradient(115deg, transparent 42%, rgba(255,196,90,.95) 50%, transparent 58%);}
</style></head><body data-fps="${fps}">
<div id="surface" class="clip" data-start="0" data-duration="${dur}"></div>
<div id="front" class="clip" data-start="0" data-duration="${dur}"></div>
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></scr` + `ipt>
<script>
window.__timelines = window.__timelines || {};
const tl = gsap.timeline({ paused: true });
window.__timelines["main"] = tl;
tl.fromTo("#front", { xPercent: ${-sweepX}, yPercent: ${-sweepY}, opacity: ${p.heat} },
  { xPercent: ${sweepX}, yPercent: ${sweepY}, opacity: 0, duration: ${dur}, ease: "power2.inOut" }, 0);
</script></body></html>`;
}
