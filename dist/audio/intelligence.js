/** M19-T03 — advanced audio intelligence.
 * Pinned local ASR (faster-whisper) and librosa analysis behind the exec
 * boundary. Machine output is advisory: every cue carries confidence and
 * `status:"candidate"`; a low-confidence cue is never promoted to fact —
 * only an explicit human correction sets `status:"confirmed"` (and records
 * the original machine value). The beat map is advisory end-to-end.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runApproved } from "../security/exec.js";
import { MotionError } from "../errors.js";
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(here, "..", "..", "scripts", "audio_intel.py");
const ENV = ["PATH", "HOME", "TMPDIR", "VIRTUAL_ENV", "HF_HOME", "XDG_CACHE_HOME"];
/** Discovery order: explicit path → FORGE_AUDIO_VENV → pinned default. */
export function audioPython(explicit) {
    return explicit ?? process.env.FORGE_AUDIO_PYTHON ?? "/tmp/audio-venv/bin/python";
}
async function run(scriptArgs, python) {
    const py = audioPython(python);
    const r = await runApproved({ binary: py, env: ENV }, [SCRIPT, ...scriptArgs], { timeoutMs: 300_000 });
    return { code: r.code, stdout: r.stdout, stderr: r.stderr };
}
export async function probeAudioStack(python) {
    const py = audioPython(python);
    try {
        const r = await runApproved({ binary: py, env: ENV }, [SCRIPT, "probe"], { timeoutMs: 60_000 });
        if (r.code !== 0)
            return { available: false, python: py, detail: r.stderr.slice(-200) || r.stdout.slice(-200) };
        const v = JSON.parse(r.stdout);
        return { available: true, python: py, librosa: v.librosa, faster_whisper: v.faster_whisper };
    }
    catch (e) {
        if (e instanceof MotionError && e.code === "MISSING_CAPABILITY")
            return { available: false, python: py, detail: String(e.message) };
        throw e;
    }
}
/** seconds → reduced rational Rate on a millisecond grid (no float time). */
const sec = (s) => {
    const ms = BigInt(Math.round(s * 1000));
    const den = 1000n;
    const g = (a, b) => (b === 0n ? a : g(b, a % b));
    const d = g(ms, den);
    return { num: String(ms / d), den: String(den / d) };
};
let seq = 0;
const cueId = (kind) => `cue-${kind}-${++seq}`;
const LOW_CONFIDENCE = 0.5;
export async function transcribe(wav, opts = {}) {
    const r = await run(["asr", wav, ...(opts.model ? [opts.model] : [])], opts.python);
    if (r.code !== 0)
        throw new MotionError("IO_FAILED", `ASR failed: ${(r.stderr || r.stdout).slice(-300)}`);
    const raw = JSON.parse(r.stdout);
    const threshold = opts.lowConfidence ?? LOW_CONFIDENCE;
    let needsReview = false;
    const segments = raw.segments.map((s) => {
        const words = (s.words ?? []).map((w) => ({
            id: cueId("word"),
            kind: "word",
            at: sec(w.start),
            confidence: w.probability,
            source: "faster-whisper",
            status: "candidate",
            advisory: true,
            label: w.word.trim(),
        }));
        const confidence = Math.exp(s.confidence); // avg_logprob → 0..1
        if (confidence < threshold || words.some((w) => (w.confidence ?? 1) < threshold))
            needsReview = true;
        return { text: s.text, start: sec(s.start), end: sec(s.end), confidence, words };
    });
    return { language: raw.language ?? null, segments, needsReview };
}
/** Beat map is advisory by contract — every cue is a candidate, tempo is a
 *  suggestion for editorial rhythm, never a timing fact. */
export async function beatMap(wav, opts = {}) {
    const r = await run(["beats", wav], opts.python);
    if (r.code !== 0)
        throw new MotionError("IO_FAILED", `beat analysis failed: ${(r.stderr || r.stdout).slice(-300)}`);
    const raw = JSON.parse(r.stdout);
    const beats = raw.beats.map((b) => ({ id: cueId("beat"), kind: "beat", at: sec(b), confidence: null, source: "librosa", status: "candidate", advisory: true }));
    const onsets = raw.onsets.map((o) => ({ id: cueId("onset"), kind: "onset", at: sec(o), confidence: null, source: "librosa", status: "candidate", advisory: true }));
    return { tempo: raw.tempo, beats, onsets, advisory: true };
}
/** Human correction: the ONLY path from candidate to confirmed. Records the
 *  machine's original position; never rewrites the cue's provenance. */
export function applyCorrection(cue, correctedAt, by) {
    if (!by)
        throw new MotionError("DENIED", "cue correction requires a human attribution");
    return {
        ...cue,
        at: correctedAt,
        status: "confirmed",
        label: cue.label,
        // provenance preserved: original machine value stays auditable
        ...(cue.confidence !== null ? { confidence: cue.confidence } : {}),
        correctedFrom: cue.at,
        correctedBy: by,
    };
}
