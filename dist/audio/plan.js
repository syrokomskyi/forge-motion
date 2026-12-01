import { sampleBoundary } from "../time/rational.js";
export function validateAudioPlan(cut, resolveSamples) {
    const findings = [];
    const cutSamples = sampleBoundary(cut.frames, cut.profile.rate, cut.profile.sample_rate);
    for (const [i, a] of cut.audio.entries()) {
        const srcLen = BigInt(a.source_samples.end) - BigInt(a.source_samples.start);
        const dstLen = BigInt(a.destination_samples.end) - BigInt(a.destination_samples.start);
        if (srcLen <= 0n || dstLen <= 0n || srcLen !== dstLen)
            findings.push({
                code: "INVALID_SCHEMA", clip: i, field: "source_samples",
                message: `clip ${i} source ${srcLen} != destination ${dstLen} — ranges must match exactly`,
            });
        if (BigInt(a.destination_samples.start) < 0n || BigInt(a.destination_samples.end) > cutSamples)
            findings.push({
                code: "INVALID_SCHEMA", clip: i, field: "destination_samples",
                message: `clip ${i} destination [${a.destination_samples.start},${a.destination_samples.end}) outside cut samples [0,${cutSamples})`,
            });
        const available = resolveSamples(a.asset.id);
        if (available === null)
            findings.push({ code: "UNRESOLVED_REF", clip: i, field: "asset", message: `clip ${i} asset ${a.asset.id} has no probed sample count` });
        else if (BigInt(a.source_samples.end) > available)
            findings.push({
                code: "INVALID_SCHEMA", clip: i, field: "source_samples",
                message: `clip ${i} source end ${a.source_samples.end} beyond asset's probed ${available} samples`,
            });
        if (!Number.isInteger(a.gain_millidb))
            findings.push({ code: "INVALID_SCHEMA", clip: i, field: "gain_millidb", message: `clip ${i} gain ${a.gain_millidb} not integer millidB` });
    }
    return findings;
}
/** Build the cue map: clip index → first destination frame (sample→frame). */
export function cueFrames(cut) {
    const fps = Number(cut.profile.rate.num) / Number(cut.profile.rate.den);
    return cut.audio.map((a, i) => ({
        clip: i,
        frame: BigInt(Math.floor((Number(BigInt(a.destination_samples.start)) / cut.profile.sample_rate) * fps)),
    }));
}
