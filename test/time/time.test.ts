import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { frameAt, frameSeconds, intervalSamples, rate, sampleBoundary, uint } from "../../src/time/rational.js";
import { validateCut } from "../../src/editorial/validate.js";
import { checkAssembleProfile, colorTransform, normalizePts } from "../../src/media/vfr.js";
import { memoryStore } from "../../src/domain/resolver.js";
import { revisionOf } from "../../src/repository/hash.js";
import type { Cut, Take } from "../../src/domain/records.js";

const NTSC = { num: "30000", den: "1001" };
const FPS30 = { num: "30", den: "1" };

const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

describe("M06-T01 exact arithmetic (oracle vectors)", () => {
  it("sample_boundary matches oracle vectors", () => {
    expect(sampleBoundary("1", NTSC, 48000)).toBe(1602n);
    expect(sampleBoundary("2", NTSC, 48000)).toBe(3203n);
    expect(sampleBoundary("108000", NTSC, 48000)).toBe(172972800n);
    expect(sampleBoundary("216000", FPS30, 48000)).toBe(345600000n);
  });
  it("negative: zero denominator or nonreduced rate rejects", () => {
    fail(() => rate({ num: "30", den: "0" }), "INVALID_SCHEMA");
    fail(() => rate({ num: "60", den: "30" }), "INVALID_SCHEMA"); // nonreduced
    fail(() => rate({ num: "0", den: "30" }), "INVALID_SCHEMA");
  });
  it("frame_at floor/ceil mapping", () => {
    expect(frameAt({ num: "1", den: "2" }, FPS30)).toBe(15n);
    expect(frameAt({ num: "1", den: "3" }, FPS30)).toBe(10n);
    expect(frameAt({ num: "1", den: "10" }, FPS30, "ceil")).toBe(3n);
    expect(frameAt({ num: "1", den: "10" }, FPS30)).toBe(3n);
    expect(frameAt({ num: "1", den: "60" }, FPS30)).toBe(0n);
    expect(frameAt({ num: "1", den: "60" }, FPS30, "ceil")).toBe(1n);
  });
  it("frame boundary seconds round-trips as reduced rational", () => {
    // frame 1001 at 30000/1001 = 1001*1001/30000 s (already reduced)
    expect(frameSeconds("1001", NTSC)).toEqual({ num: 1002001n, den: 30000n });
    expect(frameSeconds("180", FPS30)).toEqual({ num: 6n, den: 1n });
  });
});

describe("M06-T02 timeline validation", () => {
  const scope = { kind: "project", id: "p" } as const;
  const PROFILE = { width: 1920, height: 1080, rate: FPS30, sample_rate: 48000, channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" } } as const;
  const take: Take = {
    schema: "forge-motion/take@1", id: "take-01", scope, shot: { id: "s", revision: "a".repeat(64) },
    adapter: "ffmpeg", source: "m.mp4", source_hash: "b".repeat(64),
    artifact: { hash: "c".repeat(64), bytes: "1", media_type: "video/mp4" }, frames: "180", profile: PROFILE,
  };
  const store = memoryStore([take], revisionOf);
  const takeRef = { id: "take-01", revision: revisionOf(take) };
  const cut = (video: Cut["video"], frames = "360"): Cut => ({
    schema: "forge-motion/cut@1", id: "cut-01", scope, profile: PROFILE, frames,
    video, audio: [], markers: [],
  });
  const clip = (src: [string, string], dst: [string, string]) => ({ id: `c${dst[0]}`, take: takeRef, source: { start: src[0], end: src[1] }, destination: { start: dst[0], end: dst[1] } });

  it("positive: six-second cut holds exactly 288000 samples", () => {
    expect(intervalSamples({ start: "0", end: "180" }, FPS30, 48000)).toBe(288000n);
    const ok = cut([clip(["0", "180"], ["0", "180"]), clip(["0", "180"], ["180", "360"])]);
    expect(validateCut(ok, store)).toEqual([]);
  });
  it("negative: gap rejects", () => {
    const gapped = cut([clip(["0", "180"], ["0", "180"]), clip(["0", "180"], ["200", "380"])], "380");
    expect(validateCut(gapped, store).some((f) => f.message.includes("gap"))).toBe(true);
  });
  it("negative: overlap rejects", () => {
    const overlap = cut([clip(["0", "180"], ["0", "180"]), clip(["0", "180"], ["100", "280"])], "360");
    expect(validateCut(overlap, store).some((f) => f.code === "INVALID_SCHEMA")).toBe(true);
  });
  it("negative: source overrun past take frames rejects", () => {
    const over = cut([clip(["0", "200"], ["0", "200"]), clip(["0", "160"], ["200", "360"])]);
    expect(validateCut(over, store).some((f) => f.code === "UNRESOLVED_REF" && f.path === "video[0].source")).toBe(true);
  });
});

describe("M06-T03 VFR and profiles", () => {
  it("positive: VFR fixture yields a documented CFR map", () => {
    // 3 VFR frames at 0, 0.05, 0.12s; target 30fps, 5 frames at 0, 0.033, 0.067, 0.1, 0.133
    const src = [
      { pts: "0", den: "1", decodeOrder: 0 },
      { pts: "5", den: "100", decodeOrder: 1 },
      { pts: "12", den: "100", decodeOrder: 2 },
    ];
    const { map } = normalizePts(src, FPS30, "5", "5");
    expect(map).toEqual([0, 0, 1, 1, 2]);
  });
  it("negative: uncovered instant inside declared duration rejects", () => {
    const src = [{ pts: "1", den: "1", decodeOrder: 0 }];
    fail(() => normalizePts(src, FPS30, "30", "30"), "UNRESOLVED_REF");
  });
  it("negative: unknown color or alpha blocks assembly", () => {
    const p = { width: 1, height: 1, rate: FPS30, sample_rate: 48000, channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" } } as const;
    checkAssembleProfile(p);
    fail(() => checkAssembleProfile({ ...p, color: "bt2020" as never }), "UNSUPPORTED_PROFILE");
    fail(() => checkAssembleProfile({ ...p, alpha: "premult" as never }), "UNSUPPORTED_PROFILE");
    fail(() => checkAssembleProfile({ ...p, pixel_aspect: { num: "4", den: "3" } }), "UNSUPPORTED_PROFILE");
  });
  it("color transforms require an explicit assumption record", () => {
    colorTransform("bt709", "bt709");
    colorTransform("bt709", "srgb", "receipt:assumption-01");
    fail(() => colorTransform("bt709", "srgb"), "INVALID_SCHEMA");
  });
});
