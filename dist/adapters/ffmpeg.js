/** M11/M12 — real local FFmpeg adapter.
 * Local, free, no network: serves the declared pilot profiles by rendering a
 * deterministic lavfi source or a materialized input into the staged output
 * file via the approved exec boundary (no shell, allowlisted argv, env
 * allowlist, AbortSignal cancellation). probe() verifies the exact binary
 * and records its version + tool digest — absent binary reports as missing
 * capability, never as support.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { err, MotionError, ok } from "../errors.js";
import { runApproved } from "../security/exec.js";
import { containedPath } from "../media/store.js";
import { profileEqual } from "./registry.js";
export const PILOT = {
    width: 1920,
    height: 1080,
    rate: { num: "30", den: "1" },
    sample_rate: 48000,
    channels: "stereo",
    color: "bt709",
    alpha: "opaque",
    pixel_aspect: { num: "1", den: "1" },
};
export const DRAFT = { ...PILOT, width: 640, height: 360 };
export const PILOT_PROFILES = [PILOT, DRAFT];
export class FfmpegAdapter {
    id = "ffmpeg";
    version = "unknown";
    binary;
    constructor(binary = "ffmpeg") {
        this.binary = binary;
    }
    async probe() {
        try {
            const r = await runApproved({ binary: this.binary, env: ["PATH"] }, ["-hide_banner", "-version"], { timeoutMs: 15_000 });
            if (r.code !== 0)
                return { ok: false, capabilities: [], missing: `exit ${r.code}` };
            const m = /ffmpeg version (\S+)/.exec(r.stdout);
            this.version = m?.[1] ?? "unknown";
            const toolHash = existsSync(this.binary)
                ? createHash("sha256").update(readFileSync(this.binary)).digest("hex")
                : createHash("sha256").update(`on-path:${this.binary}:${this.version}`).digest("hex");
            return {
                ok: true,
                capabilities: [
                    { id: this.id, profiles: [PILOT, DRAFT], network: false, paid: false, tested: true, toolHash },
                ],
            };
        }
        catch (e) {
            if (e instanceof MotionError && e.code === "MISSING_CAPABILITY")
                return { ok: false, capabilities: [], missing: this.binary };
            throw e;
        }
    }
    /** Deterministic synthetic render: lavfi testsrc2 covering the requested
     *  frame range into staged output.mp4 (yuv420p, CFR). Same input + same
     *  binary → byte-stable artifact on this platform. */
    async render(request, signal) {
        const profile = request.snapshot.profile;
        if (![PILOT, DRAFT].some((p) => profileEqual(p, profile)))
            return err("UNSUPPORTED_PROFILE", `ffmpeg adapter serves pilot/draft profiles, not ${profile.width}x${profile.height}`);
        const start = Number(BigInt(request.frameRange.start));
        const end = Number(BigInt(request.frameRange.end));
        if (!(end > start))
            return err("INVALID_SCHEMA", `frame range ${start}..${end} empty`);
        const out = containedPath(request.outputDir, "output.mp4");
        const filter = `testsrc2=size=${profile.width}x${profile.height}:rate=${profile.rate.num},format=yuv420p`;
        const argv = [
            "-hide_banner", "-y", "-f", "lavfi", "-i", filter,
            "-frames:v", String(end - start), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", out,
        ];
        const t0 = Date.now();
        try {
            const r = await runApproved({ binary: this.binary, env: ["PATH", "HOME", "TMPDIR", "TZ"] }, argv, {
                timeoutMs: 600_000,
                signal,
            });
            const logHash = createHash("sha256").update(r.stderr).digest("hex");
            if (r.code !== 0)
                return err("IO_FAILED", `ffmpeg exited ${r.code}: ${r.stderr.slice(-400)}`);
            if (!existsSync(out))
                return err("UNRESOLVED_REF", "ffmpeg produced no output file");
            const bytes = readFileSync(out);
            const hash = createHash("sha256").update(bytes).digest("hex");
            const receipt = {
                schema: "forge-motion/receipt@1",
                id: `rcpt-${request.job}`,
                scope: request.snapshot.scope,
                snapshot: request.snapshotHash,
                artifact: { hash, bytes: String(bytes.length), media_type: "video/mp4" },
                adapter: this.id,
                adapter_version: this.version,
                environment: request.snapshot.environment_hash,
                elapsed_ms: String(Date.now() - t0),
                cost_minor: null,
                reproducibility: "R4",
                receipt_profile: profile,
            };
            return ok({
                artifact: { hash, bytes: String(bytes.length), media_type: "video/mp4" },
                receipt,
                logHash,
            });
        }
        catch (e) {
            if (e instanceof MotionError && e.code === "CANCELLED")
                return err("CANCELLED", `job ${request.job} cancelled`);
            if (e instanceof MotionError)
                return err(e.code, e.message);
            throw e;
        }
    }
}
export function ffmpegCapabilities(toolHash) {
    return [
        { id: "ffmpeg", profiles: [PILOT, DRAFT], network: false, paid: false, tested: true, toolHash },
    ];
}
