/*
<MODULE_CONTRACT>
<purpose>Shared media probe — decoded-stream facts from ffprobe, never filename or adapter claims</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** Shared media probe — decoded-stream facts from ffprobe, never filename
 *  or adapter claims. Used by adapters to verify rendered output before
 *  receipts are issued. */
import { MotionError } from "../errors.js";
import { runApproved } from "../security/exec.js";

export interface StreamFacts {
  nb_read_frames: number;
  avg_frame_rate: { num: number; den: number };
  width: number;
  height: number;
  pix_fmt: string;
  codec_name: string;
}

export interface ProbeResult {
  video: StreamFacts | null;
  audio: { sample_rate: number; channels: number; codec_name: string } | null;
  raw: unknown;
}

const parseRate = (s: string): { num: number; den: number } => {
  const [n, d] = s.split("/").map(Number);
  return { num: n || 0, den: d || 1 };
};

/** ffprobe with counted frames — the decoded-truth check. */
export async function probeMedia(path: string, ffprobe = "ffprobe"): Promise<ProbeResult> {
  const r = await runApproved(
    { binary: ffprobe, env: ["PATH", "HOME", "TMPDIR"] },
    ["-v", "error", "-count_frames", "-show_streams", "-of", "json", path],
    { timeoutMs: 60_000 },
  );
  if (r.code !== 0) throw new MotionError("IO_FAILED", `ffprobe ${path} exited ${r.code}: ${r.stderr.slice(-300)}`);
  const doc = JSON.parse(r.stdout) as { streams?: Array<Record<string, unknown>> };
  let video: StreamFacts | null = null;
  let audio: ProbeResult["audio"] = null;
  for (const s of doc.streams ?? []) {
    if (s.codec_type === "video" && !video) {
      video = {
        nb_read_frames: Number(s.nb_read_frames ?? s.nb_frames ?? 0),
        avg_frame_rate: parseRate(String(s.avg_frame_rate ?? "0/1")),
        width: Number(s.width ?? 0),
        height: Number(s.height ?? 0),
        pix_fmt: String(s.pix_fmt ?? ""),
        codec_name: String(s.codec_name ?? ""),
      };
    } else if (s.codec_type === "audio" && !audio) {
      audio = {
        sample_rate: Number(s.sample_rate ?? 0),
        channels: Number(s.channels ?? 0),
        codec_name: String(s.codec_name ?? ""),
      };
    }
  }
  return { video, audio, raw: doc };
}
