/** M06-T01 — exact rational time arithmetic. BigInt only, never floats.
 * Mirrors oracle/model.py: rates reduced (gcd=1), sample_boundary rounds
 * half-up (ties toward +∞), frame_at floor/ceil mapping on rational seconds.
 */
import { MotionError } from "../errors.js";
const UINT_RE = /^(0|[1-9][0-9]*)$/;
export const uint = (v) => {
    if (typeof v !== "string" || !UINT_RE.test(v))
        throw new MotionError("INVALID_SCHEMA", `unsigned decimal string expected, got ${JSON.stringify(v)}`);
    return BigInt(v);
};
const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
/** Reduced positive rate {num,den}; zero denominator or non-reduced rejects. */
export function rate(r) {
    const num = uint(r.num);
    const den = uint(r.den);
    if (num === 0n || den === 0n)
        throw new MotionError("INVALID_SCHEMA", "rate components must be positive");
    if (gcd(num, den) !== 1n)
        throw new MotionError("INVALID_SCHEMA", `rate ${r.num}/${r.den} is not reduced`);
    return { num, den };
}
/** Q(n) = floor(n*den*sampleRate/num + 1/2), ties toward +∞ (SEMANTICS). */
export function sampleBoundary(frames, r, sampleRate) {
    const n = uint(frames);
    const { num, den } = rate(r);
    if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0)
        throw new MotionError("INVALID_SCHEMA", `sample_rate ${sampleRate} must be a positive safe integer`);
    // frame duration in seconds = den/num; samples = n * den * sampleRate / num
    const xNum = n * den * BigInt(sampleRate);
    const xDen = num;
    return (2n * xNum + xDen) / (2n * xDen);
}
/** frame_at(t,rate): floor(t*rate) or ceil — t as {num,den} rational seconds. */
export function frameAt(t, r, mode = "floor") {
    const tn = uint(t.num);
    const td = uint(t.den);
    const { num, den } = rate(r);
    if (td === 0n)
        throw new MotionError("INVALID_SCHEMA", "time denominator must be positive");
    const xNum = tn * num;
    const xDen = td * den;
    if (mode === "floor")
        return xNum / xDen;
    return xNum % xDen === 0n ? xNum / xDen : xNum / xDen + 1n;
}
/** Samples in a half-open frame range: Q(end)-Q(start), never a rounded
 *  interval computed independently. */
export function intervalSamples(range, r, sampleRate) {
    return sampleBoundary(range.end, r, sampleRate) - sampleBoundary(range.start, r, sampleRate);
}
/** Seconds for a frame boundary n: n*den/num — returned as reduced rational. */
export function frameSeconds(frames, r) {
    const n = uint(frames);
    const { num, den } = rate(r);
    const xNum = n * den;
    const g = gcd(xNum, num);
    return { num: xNum / g, den: num / g };
}
