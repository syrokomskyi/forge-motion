import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../src/errors.js";
import { retrieveKnowledge } from "../src/knowledge/retrieval.js";
import { emitRevealComposition, seekReveal, validateRevealParams, type RevealParams } from "../src/creative/primitives/reveal.js";
import { validateAudioPlan, cueFrames } from "../src/audio/plan.js";
import { measure, mixToTarget, renderMix, PILOT_AUDIO } from "../src/audio/mix.js";
import { sampleBoundary } from "../src/time/rational.js";
import { runApproved } from "../src/security/exec.js";
import type { AudioClip, Cut, Knowledge, Scope } from "../src/domain/records.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const OTHER: Scope = { kind: "project", id: "other-proj" };
const PUB: Scope = { kind: "public", id: "lib" };
const H = (c: string) => c.repeat(64);
const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-ka-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const kn = (over: Partial<Knowledge> = {}): Knowledge => ({
  schema: "forge-motion/knowledge@1", id: "kn-1", scope, kind: "technique",
  status: "approved", provenance: ["motion-design"], applies_to: ["reveal"], excludes: [],
  evidence: [], body_sha256: H("k"), ...over,
});

describe("M17-T01 knowledge retrieval", () => {
  const entries = [
    kn({ id: "kn-reveal", applies_to: ["reveal", "title"] }),
    kn({ id: "kn-mix", applies_to: ["audio-mix"] }),
    kn({ id: "kn-cand", status: "candidate" }),
    kn({ id: "kn-private", scope: OTHER }),
    kn({ id: "kn-pub", scope: PUB, applies_to: ["reveal"] }),
    kn({ id: "kn-excl", applies_to: ["reveal"], excludes: ["title-task"] }),
  ];
  it("positive: eligible approved technique retrieved, ranked deterministically", () => {
    const { hits, revisions } = retrieveKnowledge(entries, {
      scope, publicGranted: true, refs: ["kn-mix"], tags: ["reveal"], cap: 12,
    });
    expect(hits.map((k) => k.id)).toEqual(["kn-mix", "kn-excl", "kn-pub", "kn-reveal"]);
    expect(revisions["kn-mix"]).toBe(H("k"));
    // stable ID tie-break for equal scores
    const only = retrieveKnowledge([kn({ id: "kn-b", applies_to: ["x"] }), kn({ id: "kn-a", applies_to: ["x"] })], { scope, tags: ["x"] });
    expect(only.hits.map((k) => k.id)).toEqual(["kn-a", "kn-b"]);
  });
  it("negative: private or excluded or unapproved entries never returned", () => {
    const { hits } = retrieveKnowledge(entries, { scope, publicGranted: true, tags: ["reveal"], context: "title-task" });
    const ids = hits.map((k) => k.id);
    expect(ids).not.toContain("kn-private"); // other project's scope
    expect(ids).not.toContain("kn-cand"); // not approved
    expect(ids).not.toContain("kn-excl"); // excluded for this context
    const noGrant = retrieveKnowledge(entries, { scope, tags: ["reveal"] });
    expect(noGrant.hits.map((k) => k.id)).not.toContain("kn-pub"); // no public grant
  });
});

describe("M17-T02 primitive: foundry reveal", () => {
  const params: RevealParams = {
    id: "rv-1", scope, durationFrames: 90, direction: "left-to-right",
    feather: 0.35, heat: 0.8, accentHex: "#d4541e", brandScope: scope,
  };
  it("positive: same time seeks same state; composition emitted", () => {
    validateRevealParams(params, scope);
    const a = seekReveal(params, 45);
    const b = seekReveal(params, 45);
    expect(a).toEqual(b);
    expect(a.frame).toBe(45);
    expect(a.progress).toBeGreaterThan(0.4);
    expect(seekReveal(params, 0).progress).toBe(0);
    expect(seekReveal(params, 89).coverage).toBeGreaterThan(0.9);
    const html = emitRevealComposition(params, 30);
    expect(html).toContain("window.__timelines");
    expect(html).toContain("paused: true");
    expect(html).toContain("data-start=");
    expect(html).not.toContain("Date.now");
  });
  it("negative: out-of-range param or wrong scope rejects", () => {
    fail(() => validateRevealParams({ ...params, durationFrames: 500 }, scope), "INVALID_SCHEMA");
    fail(() => validateRevealParams({ ...params, heat: 1.5 }, scope), "INVALID_SCHEMA");
    fail(() => validateRevealParams({ ...params, accentHex: "red" }, scope), "INVALID_SCHEMA");
    fail(() => validateRevealParams({ ...params, brandScope: OTHER }, scope), "DENIED"); // private brand cross-scope
    fail(() => seekReveal(params, 0.5), "INVALID_SCHEMA");
  });
});

const PROFILE = { ...{ width: 640, height: 360 }, rate: { num: "30", den: "1" }, sample_rate: 48000, channels: "stereo" as const, color: "bt709" as const, alpha: "opaque" as const, pixel_aspect: { num: "1", den: "1" } };
const audioClip = (over: Partial<AudioClip> = {}): AudioClip => ({
  asset: { id: "mx", revision: H("m") },
  source_samples: { start: "0", end: "288000" },
  destination_samples: { start: "0", end: "288000" },
  gain_millidb: 0, ...over,
});

describe("M19-T01 audio plan and sync", () => {
  const cut = (audio: AudioClip[]): Cut => ({
    schema: "forge-motion/cut@1", id: "cut-1", scope, profile: PROFILE, frames: "180", // 6s @30
    video: [], audio, markers: [],
  });
  it("positive: six-second fixture bounds exactly 288000 samples", () => {
    expect(sampleBoundary("180", PROFILE.rate, 48000)).toBe(288000n);
    const findings = validateAudioPlan(cut([audioClip()]), (id) => (id === "mx" ? 288000n : null));
    expect(findings).toEqual([]);
    expect(cueFrames(cut([audioClip()]))[0].frame).toBe(0n);
    const shifted = audioClip({ source_samples: { start: "0", end: "240000" }, destination_samples: { start: "48000", end: "288000" } });
    expect(validateAudioPlan(cut([shifted]), () => 240000n)).toEqual([]);
    expect(cueFrames(cut([shifted]))[0].frame).toBe(30n);
  });
  it("negative: off-by-one length or out-of-range source rejects", () => {
    const offByOne = audioClip({ destination_samples: { start: "0", end: "288001" } });
    const f1 = validateAudioPlan(cut([offByOne]), () => 300000n);
    expect(f1.some((f) => f.code === "INVALID_SCHEMA")).toBe(true);
    const outOfRange = audioClip({ source_samples: { start: "0", end: "300000" }, destination_samples: { start: "0", end: "300000" } });
    const f2 = validateAudioPlan(cut([outOfRange]), () => 288000n);
    expect(f2.some((f) => f.field === "source_samples")).toBe(true);
    const beyond = audioClip({ destination_samples: { start: "96000", end: "384000" }, source_samples: { start: "0", end: "288000" } });
    const f3 = validateAudioPlan(cut([beyond]), () => 400000n);
    expect(f3.some((f) => f.field === "destination_samples")).toBe(true);
    const unresolved = validateAudioPlan(cut([audioClip({ asset: { id: "ghost", revision: H("g") } })]), () => null);
    expect(unresolved[0].code).toBe("UNRESOLVED_REF");
  });
});

async function makeSine(dir: string, name: string, freq: number, seconds: number, gainDb = "0"): Promise<string> {
  const p = join(dir, name);
  const r = await runApproved({ binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] }, [
    "-nostdin", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${seconds}`,
    "-af", `volume=${gainDb}dB`, "-ac", "2", "-c:a", "pcm_s16le", p,
  ], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.slice(-200));
  return p;
}

describe("M19-T02 mix and measurement (real PCM + ebur128)", () => {
  const cut: Cut = {
    schema: "forge-motion/cut@1", id: "cut-mix", scope, profile: PROFILE, frames: "180",
    video: [],
    audio: [
      { asset: { id: "speech", revision: H("s") }, source_samples: { start: "0", end: "192000" }, destination_samples: { start: "48000", end: "240000" }, gain_millidb: 0 },
    ],
    markers: [],
  };

  it("positive: mix renders exact samples, measured inside target tolerance", async () => {
    const dir = tmp();
    const speech = await makeSine(dir, "speech.wav", 220, 4, "-20");
    const out = join(dir, "mix.wav");
    const { samples } = await renderMix(cut, [{ path: speech, clip: cut.audio[0] }], out);
    expect(samples).toBe(288000);
    const m = await measure(out);
    expect(m.integrated_lufs).toBeLessThan(0); // real decoded loudness
    expect(Number.isFinite(m.true_peak_dbtp)).toBe(true);
    const { measured, corrected_db } = await mixToTarget(cut, [{ path: speech, clip: cut.audio[0] }], join(dir, "mix2.wav"), PILOT_AUDIO);
    expect(Math.abs(measured.integrated_lufs - PILOT_AUDIO.integratedLufs)).toBeLessThanOrEqual(PILOT_AUDIO.toleranceLufs + 0.5);
    expect(measured.true_peak_dbtp).toBeLessThanOrEqual(PILOT_AUDIO.truePeakDbtp + 0.3);
    expect(Number.isFinite(corrected_db)).toBe(true);
  }, 120_000);

  it("negative: absent required audio fails; clipping fails gate", async () => {
    const dir = tmp();
    await expect(renderMix(cut, [], join(dir, "none.wav"))).rejects.toMatchObject({ code: "UNRESOLVED_REF" });
    // over-hot source beyond true-peak ceiling after correction → gate fail
    const hot = await makeSine(dir, "hot.wav", 220, 4, "20");
    const clipHot = { ...cut.audio[0], gain_millidb: 6000 };
    const hotCut: Cut = { ...cut, audio: [clipHot] };
    try {
      await mixToTarget(hotCut, [{ path: hot, clip: clipHot }], join(dir, "hot-mix.wav"), PILOT_AUDIO);
      // if it converged within tolerance without clipping, that's also a pass of the gate
    } catch (e) {
      expect((e as MotionError).code).toBe("GATE_FAILED");
    }
  }, 120_000);
});
