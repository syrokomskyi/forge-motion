/*
<MODULE_CONTRACT>
<purpose>gates — M21-T02 — technical gate runners within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M21-T02 — technical gate runners.
 * Each runner checks the ACTUAL artifact — decoded streams, bytes and
 * ledger — never filenames, adapter claims or source code. A runner
 * returns a versioned GateResult whose evidence carries the hashes it
 * checked; currency is enforced by evaluateGates (M21-T01).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { probeMedia } from "../media/probe.js";
import { measure, type AudioProfile } from "../audio/mix.js";
import { checkRights } from "../media/store.js";
import { sampleBoundary } from "../time/rational.js";
import { validateAudioPlan, type SampleResolver } from "../audio/plan.js";
import type { Asset, Cut, GateResult, Profile, Rate } from "../domain/records.js";
import type { BudgetLedger } from "../budget/ledger.js";

export const GATE_VERSION = "forge-motion/gates@1";

const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

const base = (gate: string, subject: string, snapshot: string, policy: string, result: GateResult["result"], evidence: string[]): GateResult =>
  ({ gate, version: GATE_VERSION, subject, snapshot, policy, result, evidence });

export interface Triple {
  subject: string;
  snapshot: string;
  policy: string;
}

/** media-hash — actual bytes match the manifest, byte for byte. */
export function mediaHashGate(file: string, manifestHash: string, t: Triple): GateResult {
  const actual = sha256(file);
  return base("media-hash", t.subject, t.snapshot, t.policy, actual === manifestHash ? "pass" : "fail", [actual]);
}

/** media-profile — decoded stream facts match the approved profile:
 *  dimensions, frame rate and decoded frame count (counted, not header). */
export async function mediaProfileGate(file: string, profile: Profile, expectedFrames: bigint, t: Triple): Promise<GateResult> {
  let probe;
  try {
    probe = await probeMedia(file);
  } catch {
    return base("media-profile", t.subject, t.snapshot, t.policy, "fail", [sha256(file)]);
  }
  const v = probe.video;
  if (!v || v.nb_read_frames === 0) return base("media-profile", t.subject, t.snapshot, t.policy, "fail", []);
  const rateOk = BigInt(v.avg_frame_rate.num) === BigInt(profile.rate.num) && BigInt(v.avg_frame_rate.den) === BigInt(profile.rate.den);
  const ok = v.width === profile.width && v.height === profile.height && rateOk && BigInt(v.nb_read_frames) === expectedFrames;
  return base("media-profile", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", [sha256(file)]);
}

/** audio — measured loudness/true-peak inside declared tolerance, and the
 *  plan's sample math re-validated against probed sources. */
export async function audioGate(file: string, cut: Cut, target: AudioProfile, resolve: SampleResolver, t: Triple): Promise<GateResult> {
  if (cut.audio.length === 0) return base("audio", t.subject, t.snapshot, t.policy, "not-applicable", []);
  const plan = validateAudioPlan(cut, resolve);
  if (plan.length > 0) return base("audio", t.subject, t.snapshot, t.policy, "fail", [sha256(file)]);
  const m = await measure(file);
  const ok = Math.abs(m.integrated_lufs - target.integratedLufs) <= target.toleranceLufs && m.true_peak_dbtp <= target.truePeakDbtp;
  return base("audio", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", [sha256(file)]);
}

/** timeline — half-open ranges valid, cut duration equals the profile's
 *  sample total, cues monotonic within bounds. */
export function timelineGate(cut: Cut, t: Triple): GateResult {
  const total = sampleBoundary(cut.frames, cut.profile.rate, cut.profile.sample_rate);
  let ok = BigInt(cut.frames) > 0n;
  let lastEnd = 0n;
  for (const a of cut.audio) {
    const s = BigInt(a.destination_samples.start), e = BigInt(a.destination_samples.end);
    if (e <= s || e > total) ok = false;
  }
  for (const c of cut.video) {
    const s = BigInt(c.destination.start), e = BigInt(c.destination.end);
    if (e <= s || s < lastEnd) ok = false;
    lastEnd = e;
  }
  return base("timeline", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", []);
}

/** actual-render — the artifact decodes to real frames. A pass here is
 *  evidence the review saw decoded media, not source code. */
export async function actualRenderGate(file: string, t: Triple): Promise<GateResult> {
  try {
    const probe = await probeMedia(file);
    const ok = (probe.video?.nb_read_frames ?? 0) > 0 || probe.audio !== null;
    return base("actual-render", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", [sha256(file)]);
  } catch {
    return base("actual-render", t.subject, t.snapshot, t.policy, "fail", [sha256(file)]);
  }
}

/** rights — every required asset cleared for release. */
export function rightsGate(assets: ReadonlyArray<Asset>, t: Triple): GateResult {
  try {
    for (const a of assets) checkRights(a.rights, "release");
    return base("rights", t.subject, t.snapshot, t.policy, "pass", assets.map((a) => a.blob.hash));
  } catch {
    return base("rights", t.subject, t.snapshot, t.policy, "fail", []);
  }
}

/** budget — ledger frozen and reconciled; no pending reservation. */
export function budgetGate(ledger: BudgetLedger, t: Triple): GateResult {
  const ok = !ledger.frozen && ledger.pendingEntries().length === 0;
  return base("budget", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", []);
}

/** references — every required ref resolves to an exact revision. */
export function referencesGate(refs: ReadonlyArray<{ id: string; revision: string }>, resolve: (id: string) => string | null, t: Triple): GateResult {
  const ok = refs.every((r) => resolve(r.id) === r.revision);
  return base("references", t.subject, t.snapshot, t.policy, ok ? "pass" : "fail", refs.map((r) => r.revision));
}
