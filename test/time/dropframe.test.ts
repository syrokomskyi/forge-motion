/** M06-T04 — DF display + transition handles; M12-T04 — layer
 *  compositing + crossfades. Golden vectors from ADVANCED-PROFILES. */
import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { dfFrame, dfLabel, requireHandles } from "../../src/time/dropframe.js";
import { compositeFrame, crossfadeFrame, overPixel, validateCutV2, type CutV2 } from "../../src/editorial/layers.js";

const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

describe("M06-T04 advanced timing", () => {
  it("positive: 29.97 DF goldens + 10-minute boundary", () => {
    expect(dfLabel(1799n, "30000/1001")).toBe("00:00:59;29");
    expect(dfLabel(1800n, "30000/1001")).toBe("00:01:00;02");
    expect(dfLabel(17982n, "30000/1001")).toBe("00:10:00;00");
    expect(dfLabel(107892n, "30000/1001")).toBe("01:00:00;00");
    // inverse — round-trip is exact
    expect(dfFrame("00:01:00;02", "30000/1001")).toBe(1800n);
    expect(dfFrame("00:10:00;00", "30000/1001")).toBe(17982n);
    expect(dfFrame("01:00:00;00", "30000/1001")).toBe(107892n);
    // 59.94 doubled constants
    expect(dfLabel(3596n, "60000/1001")).toBe("00:00:59;56");
    expect(dfLabel(3600n, "60000/1001")).toBe("00:01:00;04");
    expect(dfLabel(35964n, "60000/1001")).toBe("00:10:00;00");
  });
  it("negative: nonexistent labels and insufficient handles reject", () => {
    fail(() => dfFrame("00:01:00;00", "30000/1001"), "INVALID_SCHEMA"); // skipped at non-tenth minute
    fail(() => dfFrame("00:01:00;01", "30000/1001"), "INVALID_SCHEMA");
    // tenth-minute labels all exist — nothing dropped there
    expect(dfFrame("00:10:00;00", "30000/1001")).toBe(17982n);
    expect(dfFrame("00:10:00;01", "30000/1001")).toBe(17983n);
    fail(() => dfLabel(0n, "24000/1001" as never), "INVALID_SCHEMA"); // unsupported rate
    fail(() => dfFrame("99:99:99;99", "30000/1001"), "INVALID_SCHEMA");
    // handles: transition consuming 30 frames needs 30 tail + 30 head
    fail(
      () =>
        requireHandles(
          { sourceStart: 0n, sourceEnd: 90n, lastVisibleSource: 89n }, // 0 tail
          { sourceStart: 100n, sourceEnd: 190n, firstVisibleSource: 130n }, // 30 head
          30n,
        ),
      "INVALID_SCHEMA",
    );
    expect(() =>
      requireHandles(
        { sourceStart: 0n, sourceEnd: 120n, lastVisibleSource: 89n }, // 30 tail
        { sourceStart: 100n, sourceEnd: 190n, firstVisibleSource: 130n }, // 30 head
        30n,
      ),
    ).not.toThrow();
    fail(() => requireHandles({ sourceStart: 0n, sourceEnd: 90n, lastVisibleSource: 89n }, { sourceStart: 0n, sourceEnd: 90n, firstVisibleSource: 0n }, 0n), "INVALID_SCHEMA");
  });
});

const take = (id: string) => ({ id, revision: "t".repeat(64) });
const clip = (id: string, dstS: bigint, dstE: bigint, srcS: bigint, srcE: bigint) => ({
  id, take: take(`tk-${id}`), source: { start: srcS, end: srcE }, destination: { start: dstS, end: dstE },
  opacityPermille: 1000, blend: "over" as const,
});

describe("M12-T04 layer and transitions", () => {
  const base: CutV2 = {
    schema: "forge-motion/cut@2", id: "c2",
    video_tracks: [
      {
        id: "V1", order: 0,
        clips: [clip("a", 0n, 40n, 0n, 40n), clip("b", 30n, 70n, 30n, 70n)],
      },
    ],
    transitions: [{ kind: "crossfade", id: "xf-1", outgoing: "a", incoming: "b", frames: 10n }],
    background: null,
  };

  it("positive: valid cut@2 with exactly-covering crossfade validates", () => {
    expect(() => validateCutV2(base)).not.toThrow();
    // alpha fixture: opaque red over opaque blue → red; 50% red over blue
    expect(overPixel([255, 0, 0, 255], [0, 0, 255, 255])).toEqual([255, 0, 0, 255]);
    const half = overPixel([255, 0, 0, 128], [0, 0, 255, 255]);
    expect(half[0]).toBeGreaterThan(180);
    expect(half[0]).toBeLessThan(195);
    expect(half[2]).toBeGreaterThan(180);
    expect(half[3]).toBe(255);
    // transparent fg over opaque bg → bg
    expect(overPixel([255, 0, 0, 0], [0, 0, 255, 255])).toEqual([0, 0, 255, 255]);
    // compositeFrame over a real RGBA buffer
    const fg = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128]);
    const bg = new Uint8Array([0, 0, 255, 255, 0, 0, 255, 255]);
    const out = compositeFrame(fg, bg);
    expect(out.subarray(0, 4)).toEqual(new Uint8Array([255, 0, 0, 255]));
    expect(out[7]).toBe(255);
    // crossfade midpoint weights: i=1 of N=3 → w=0.5
    const o = new Uint8Array([200, 200, 200, 255]);
    const i2 = new Uint8Array([100, 100, 100, 255]);
    expect(crossfadeFrame(o, i2, 1n, 3n)[0]).toBe(150);
    expect(crossfadeFrame(o, i2, 0n, 3n)[0]).toBe(175); // w=0.25
    expect(crossfadeFrame(o, i2, 2n, 3n)[0]).toBe(125); // w=0.75
  });

  it("negative: unimplemented blend/transition explicitly rejects", () => {
    fail(() => validateCutV2({ ...base, video_tracks: [{ id: "V1", order: 0, clips: [{ ...clip("a", 0n, 40n, 0n, 40n), blend: "multiply" as never }] }], transitions: [] }), "INVALID_SCHEMA");
    fail(() => validateCutV2({ ...base, transitions: [{ kind: "wipe", id: "w", outgoing: "a", incoming: "b", frames: 10n }] }), "INVALID_SCHEMA");
    // transition not covering exactly the overlap
    fail(() => validateCutV2({ ...base, transitions: [{ kind: "crossfade", id: "x", outgoing: "a", incoming: "b", frames: 5n }] }), "INVALID_SCHEMA");
    // overlap without a transition → reject
    fail(() => validateCutV2({ ...base, transitions: [] }), "INVALID_SCHEMA");
    // transition referencing an unknown clip → UNRESOLVED_REF
    fail(() => validateCutV2({ ...base, transitions: [{ kind: "crossfade", id: "x", outgoing: "a", incoming: "ghost", frames: 10n }] }), "UNRESOLVED_REF");
    // base-track gap without declared background
    const gap: CutV2 = { ...base, video_tracks: [{ id: "V1", order: 0, clips: [clip("a", 0n, 30n, 0n, 30n), clip("b", 40n, 70n, 0n, 30n)] }], transitions: [] };
    fail(() => validateCutV2(gap), "INVALID_SCHEMA");
    expect(() => validateCutV2({ ...gap, background: { color: [0, 0, 0, 255] } })).not.toThrow();
  });
});
