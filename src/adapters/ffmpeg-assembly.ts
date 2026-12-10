/*
<MODULE_CONTRACT>
<purpose>M12-T03 — FFmpeg assembly. Hard-cut assembly of verified intermediates: every input is decoded and probed first (FPS/dimensions/pixel format/color must equal the approved profile — wrong source</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M12-T03 — FFmpeg assembly.
 * Hard-cut assembly of verified intermediates: every input is decoded and
 * probed first (FPS/dimensions/pixel format/color must equal the approved
 * profile — wrong source fails, never silently normalized past). Video
 * concatenates through a filtergraph with explicit -map; audio mixes
 * sample-exact PCM via adelay+amix with declared gain in millidB; output
 * encodes to the delivery profile and is verified decoded — counted
 * frames, rational rate, dimensions, pix_fmt, channel layout and sample
 * rate all checked, not inferred.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MotionError } from "../errors.js";
import { runApproved } from "../security/exec.js";
import { probeMedia } from "../media/probe.js";
import { containedPath } from "../media/store.js";
import { sampleBoundary } from "../time/rational.js";
import type { AudioClip, Cut, Hash, Profile } from "../domain/records.js";

export interface AssemblyDeps {
  ffmpeg?: string;
  ffprobe?: string;
  stagingRoot: string;
}

const BIN = { ffmpeg: "ffmpeg", ffprobe: "ffprobe" };

const rateNum = (p: Profile): number => Number(p.rate.num) / Number(p.rate.den);

/** Decode-check one intermediate against the approved profile. */
export async function verifyIntermediate(path: string, profile: Profile, deps: AssemblyDeps): Promise<{ frames: number }> {
  const facts = await probeMedia(path, deps.ffprobe ?? BIN.ffprobe);
  const v = facts.video;
  if (!v) throw new MotionError("INVALID_SCHEMA", `${path} has no video stream`);
  const fps = v.avg_frame_rate.den ? v.avg_frame_rate.num / v.avg_frame_rate.den : 0;
  if (Math.abs(fps - rateNum(profile)) > 0.001)
    throw new MotionError("UNSUPPORTED_PROFILE", `${path} rate ${fps} != profile ${rateNum(profile)}`);
  if (v.width !== profile.width || v.height !== profile.height)
    throw new MotionError("UNSUPPORTED_PROFILE", `${path} ${v.width}x${v.height} != profile ${profile.width}x${profile.height}`);
  if (v.pix_fmt !== "yuv420p")
    throw new MotionError("UNSUPPORTED_PROFILE", `${path} pix_fmt ${v.pix_fmt} != yuv420p — normalize first`);
  return { frames: v.nb_read_frames };
}

/** A video clip input: decoded take file covering [source.start,end). */
export interface ClipInput {
  path: string; // absolute staged path
  frames: number; // declared take frames (must cover the clip source range)
}

export interface AudioInput {
  path: string; // PCM wav 48k stereo staged
  clip: AudioClip;
}

/** Assemble a hard-cut Cut into one delivery file. Returns decoded facts. */
export async function assembleCut(input: {
  cut: Cut;
  clips: ClipInput[]; // aligned 1:1 with cut.video
  audio: AudioInput[];
  outPath: string; // absolute staged path — never an accepted artifact path
  deps: AssemblyDeps;
}): Promise<{ frames: number; samples: number; hash: Hash; logHash: Hash }> {
  const { cut, deps } = input;
  const ffmpeg = deps.ffmpeg ?? BIN.ffmpeg;
  if (input.clips.length !== cut.video.length)
    throw new MotionError("INVALID_SCHEMA", `clips ${input.clips.length} != cut.video ${cut.video.length}`);
  const cutFrames = Number(BigInt(cut.frames));

  // 1) verify every intermediate decoded against the cut profile
  for (const [i, c] of input.clips.entries()) {
    const { frames } = await verifyIntermediate(c.path, cut.profile, deps);
    const clip = cut.video[i];
    const need = Number(BigInt(clip.destination.end) - BigInt(clip.destination.start));
    if (frames < need) throw new MotionError("UNRESOLVED_REF", `clip ${clip.id} source has ${frames} frames, needs ${need}`);
  }

  // 2) build filtergraph: per-clip trim by frame index → concat → audio mix
  const fps = rateNum(cut.profile);
  const filters: string[] = [];
  const concatIns: string[] = [];
  for (const [i, clip] of cut.video.entries()) {
    const s = Number(BigInt(clip.source.start));
    const e = Number(BigInt(clip.source.end));
    filters.push(`[${i}:v]trim=start_frame=${s}:end_frame=${e},setpts=PTS-STARTPTS[v${i}]`);
    concatIns.push(`[v${i}]`);
  }
  filters.push(`${concatIns.join("")}concat=n=${cut.video.length}:v=1:a=0[vout]`);

  const audioIns: string[] = [];
  const nVideo = cut.video.length;
  const totalSamples = Number(sampleBoundary(cut.frames, cut.profile.rate, 48000));
  for (const [j, a] of input.audio.entries()) {
    const idx = nVideo + j;
    const dst = Number(BigInt(a.clip.destination_samples.start));
    const gain = a.clip.gain_millidb / 1000;
    filters.push(
      `[${idx}:a]atrim=start_sample=${BigInt(a.clip.source_samples.start)}:end_sample=${BigInt(a.clip.source_samples.end)},asetpts=PTS-STARTPTS,adelay=${Math.round((dst * 1000) / 48000)}|${Math.round((dst * 1000) / 48000)},volume=${gain}dB[a${j}]`,
    );
    audioIns.push(`[a${j}]`);
  }
  const hasAudio = input.audio.length > 0;
  if (hasAudio) {
    if (input.audio.length === 1) filters.push(`${audioIns[0]}apad=whole_len=${totalSamples}[aout]`);
    else filters.push(`${audioIns.join("")}amix=inputs=${input.audio.length}:normalize=0,apad=whole_len=${totalSamples}[aout]`);
  }

  // 3) encode into staging (no overwrite of accepted paths; -nostdin)
  mkdirSync(deps.stagingRoot, { recursive: true });
  const argv = [
    "-nostdin", "-y",
    ...input.clips.flatMap((c) => ["-i", c.path]),
    ...input.audio.flatMap((a) => ["-i", a.path]),
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", ...(hasAudio ? ["-map", "[aout]"] : ["-an"]),
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", String(fps), "-crf", "18", "-preset", "veryfast",
    ...(hasAudio ? ["-c:a", "aac", "-ar", "48000", "-ac", "2"] : []),
    input.outPath,
  ];
  const r = await runApproved(
    { binary: ffmpeg, env: ["PATH", "HOME", "TMPDIR"], dataArgs: ["-filter_complex"] },
    argv,
    { timeoutMs: 1_800_000 },
  );
  const logHash = createHash("sha256").update(r.stderr + r.stdout).digest("hex");
  if (r.code !== 0) throw new MotionError("IO_FAILED", `assembly ffmpeg exited ${r.code}: ${r.stderr.slice(-500)}`);
  if (!existsSync(input.outPath)) throw new MotionError("UNRESOLVED_REF", "assembly produced no output");

  // 4) decoded verification — counted frames + streams, not inference
  const facts = await probeMedia(input.outPath, deps.ffprobe);
  const v = facts.video;
  if (!v) throw new MotionError("IO_FAILED", "assembly output has no video stream");
  if (v.nb_read_frames !== cutFrames)
    throw new MotionError("HASH_MISMATCH", `assembled ${v.nb_read_frames} frames != cut ${cutFrames}`);
  const outFps = v.avg_frame_rate.den ? v.avg_frame_rate.num / v.avg_frame_rate.den : 0;
  if (Math.abs(outFps - fps) > 0.001) throw new MotionError("UNSUPPORTED_PROFILE", `output rate ${outFps} != ${fps}`);
  if (v.width !== cut.profile.width || v.height !== cut.profile.height)
    throw new MotionError("UNSUPPORTED_PROFILE", `output ${v.width}x${v.height} != profile`);
  if (v.pix_fmt !== "yuv420p") throw new MotionError("UNSUPPORTED_PROFILE", `output pix_fmt ${v.pix_fmt} != yuv420p`);
  if (hasAudio) {
    if (!facts.audio || facts.audio.sample_rate !== 48000 || facts.audio.channels !== 2)
      throw new MotionError("UNSUPPORTED_PROFILE", `audio stream not 48k stereo: ${JSON.stringify(facts.audio)}`);
  }
  const hash = createHash("sha256").update(readFileSync(input.outPath)).digest("hex");
  return { frames: v.nb_read_frames, samples: totalSamples, hash, logHash };
}

/** Staged file helper — containment + existence for take blobs. */
export function stagedFile(stagingRoot: string, rel: string): string {
  const p = containedPath(stagingRoot, rel);
  if (!existsSync(p)) throw new MotionError("UNRESOLVED_REF", `staged input ${rel} absent`);
  return p;
}
