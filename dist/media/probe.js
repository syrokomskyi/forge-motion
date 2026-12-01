/** Shared media probe — decoded-stream facts from ffprobe, never filename
 *  or adapter claims. Used by adapters to verify rendered output before
 *  receipts are issued. */
import { MotionError } from "../errors.js";
import { runApproved } from "../security/exec.js";
const parseRate = (s) => {
    const [n, d] = s.split("/").map(Number);
    return { num: n || 0, den: d || 1 };
};
/** ffprobe with counted frames — the decoded-truth check. */
export async function probeMedia(path, ffprobe = "ffprobe") {
    const r = await runApproved({ binary: ffprobe, env: ["PATH", "HOME", "TMPDIR"] }, ["-v", "error", "-count_frames", "-show_streams", "-of", "json", path], { timeoutMs: 60_000 });
    if (r.code !== 0)
        throw new MotionError("IO_FAILED", `ffprobe ${path} exited ${r.code}: ${r.stderr.slice(-300)}`);
    const doc = JSON.parse(r.stdout);
    let video = null;
    let audio = null;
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
        }
        else if (s.codec_type === "audio" && !audio) {
            audio = {
                sample_rate: Number(s.sample_rate ?? 0),
                channels: Number(s.channels ?? 0),
                codec_name: String(s.codec_name ?? ""),
            };
        }
    }
    return { video, audio, raw: doc };
}
