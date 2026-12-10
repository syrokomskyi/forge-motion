/*
<MODULE_CONTRACT>
<purpose>M19-T02 — mix and measurement within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M19-T02 — mix and measurement.
 * PCM mix renders sample-exact (atrim/adelay/volume/amix/apad) into a
 * staged WAV — no compressed intermediate. Loudness and true peak are
 * measured with FFmpeg ebur128, never assumed: the measured values go on
 * the receipt. If the approved target isn't met, one declared gain
 * correction is applied and the mix is re-measured; a clip that still
 * exceeds tolerance or true-peak ceiling fails. Missing required audio
 * fails — silence is a declared asset, not a fallback.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { MotionError } from "../errors.js";
import { runApproved } from "../security/exec.js";
import type { AudioClip, Cut } from "../domain/records.js";
import { sampleBoundary } from "../time/rational.js";

export interface MixInput {
  path: string;
  clip: AudioClip;
}

export interface AudioProfile {
  integratedLufs: number; // target, e.g. -16
  toleranceLufs: number; // ±, e.g. 1
  truePeakDbtp: number; // ceiling, e.g. -1
}

export const PILOT_AUDIO: AudioProfile = { integratedLufs: -16, toleranceLufs: 1, truePeakDbtp: -1 };

const ENV = { binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"], dataArgs: ["-filter_complex"] } as const;

/** Render the PCM mix to a staged WAV at exactly the cut sample total. */
export async function renderMix(cut: Cut, inputs: MixInput[], outPath: string): Promise<{ samples: number }> {
  const total = sampleBoundary(cut.frames, cut.profile.rate, cut.profile.sample_rate);
  if (!inputs.length) throw new MotionError("UNRESOLVED_REF", "cut declares no audio inputs — silence must be a declared asset");
  const filters: string[] = [];
  const ins: string[] = [];
  for (const [i, a] of inputs.entries()) {
    const dst = Number(BigInt(a.clip.destination_samples.start));
    const delayMs = Math.round((dst * 1000) / cut.profile.sample_rate);
    filters.push(
      `[${i}:a]atrim=start_sample=${BigInt(a.clip.source_samples.start)}:end_sample=${BigInt(a.clip.source_samples.end)},asetpts=PTS-STARTPTS,adelay=${delayMs}|${delayMs},volume=${a.clip.gain_millidb / 1000}dB[a${i}]`,
    );
    ins.push(`[a${i}]`);
  }
  if (inputs.length === 1) filters.push(`${ins[0]}apad=whole_len=${total}[out]`);
  else filters.push(`${ins.join("")}amix=inputs=${inputs.length}:normalize=0,apad=whole_len=${total}[out]`);
  const argv = [
    "-nostdin", "-y",
    ...inputs.flatMap((a) => ["-i", a.path]),
    "-filter_complex", filters.join(";"),
    "-map", "[out]", "-c:a", "pcm_s16le", "-ar", String(cut.profile.sample_rate), "-ac", "2",
    outPath,
  ];
  const r = await runApproved(ENV, argv, { timeoutMs: 600_000 });
  if (r.code !== 0) throw new MotionError("IO_FAILED", `mix ffmpeg exited ${r.code}: ${r.stderr.slice(-400)}`);
  if (!existsSync(outPath)) throw new MotionError("UNRESOLVED_REF", "mix produced no WAV");
  return { samples: Number(total) };
}

export interface Measured {
  integrated_lufs: number;
  true_peak_dbtp: number;
  loudness_range_lu: number;
}

/** Measure with ebur128 — real decoded values, not inference. */
export async function measure(path: string): Promise<Measured> {
  const r = await runApproved(ENV, [
    "-nostdin", "-i", path, "-filter_complex", "ebur128=peak=true", "-f", "null", "-",
  ], { timeoutMs: 300_000 });
  const text = r.stderr + r.stdout;
  // progress lines also carry `I:`/`LRA:` fields — anchor to the summary sections
  const i = /Integrated loudness:\s*\n\s*I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(text);
  const tp = /True peak:\s*\n\s*Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/.exec(text);
  const lra = /Loudness range:\s*\n\s*LRA:\s*(\d+(?:\.\d+)?)\s*LU/.exec(text);
  if (!i || !tp) throw new MotionError("IO_FAILED", `ebur128 measurement unparsable: ${text.slice(-300)}`);
  return { integrated_lufs: Number(i[1]), true_peak_dbtp: Number(tp[1]), loudness_range_lu: lra ? Number(lra[1]) : 0 };
}

/** Mix to the approved target with one declared correction pass, then
 *  re-measure — the returned values are the final measured truth. */
export async function mixToTarget(cut: Cut, inputs: MixInput[], outPath: string, target: AudioProfile): Promise<{ measured: Measured; hash: string; corrected_db: number }> {
  await renderMix(cut, inputs, outPath);
  let m = await measure(outPath);
  let corrected = 0;
  const delta = target.integratedLufs - m.integrated_lufs;
  if (Math.abs(delta) > target.toleranceLufs || m.true_peak_dbtp > target.truePeakDbtp) {
    corrected = delta;
    const r = await runApproved(ENV, [
      "-nostdin", "-y", "-i", outPath, "-filter_complex", `volume=${delta}dB`, "-c:a", "pcm_s16le", `${outPath}.corr.wav`,
    ], { timeoutMs: 300_000 });
    if (r.code !== 0) throw new MotionError("IO_FAILED", `correction pass exited ${r.code}`);
    const { renameSync } = await import("node:fs");
    renameSync(`${outPath}.corr.wav`, outPath);
    m = await measure(outPath);
    if (m.true_peak_dbtp > target.truePeakDbtp)
      throw new MotionError("GATE_FAILED", `true peak ${m.true_peak_dbtp} dBTP exceeds ceiling ${target.truePeakDbtp} — clipping`);
    if (Math.abs(m.integrated_lufs - target.integratedLufs) > target.toleranceLufs)
      throw new MotionError("GATE_FAILED", `integrated ${m.integrated_lufs} LUFS outside ${target.integratedLufs}±${target.toleranceLufs}`);
  }
  const hash = createHash("sha256").update(readFileSync(outPath)).digest("hex");
  return { measured: m, hash, corrected_db: corrected };
}
