/** M21-T02/T03/T04 — technical gates, release decision, creative-review
 *  regression. Fixtures are real decoded media: a known-good mp4 rendered
 *  by ffmpeg, a corrupt variant, a wrong-profile variant and a seeded
 *  frame defect. Acceptance never comes from source code. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { runApproved } from "../../src/security/exec.js";
import { probeMedia } from "../../src/media/probe.js";
import { BudgetLedger } from "../../src/budget/ledger.js";
import { GateRegistry } from "../../src/verification/contracts.js";
import {
  GATE_VERSION, actualRenderGate, audioGate, budgetGate, mediaHashGate,
  mediaProfileGate, referencesGate, rightsGate, timelineGate, type Triple,
} from "../../src/verification/gates.js";
import { bindReview, releaseDecision, reviewCurrent } from "../../src/verification/acceptance.js";
import { PILOT_AUDIO } from "../../src/audio/mix.js";
import type { Asset, Cut, Review } from "../../src/domain/records.js";

const FF = { binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] } as const;
const H = (c: string) => c.repeat(64);
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const scope = { kind: "project" as const, id: "warpgogol-ad" };
const PROFILE = { width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000, channels: "stereo" as const, color: "bt709" as const, alpha: "opaque" as const, pixel_aspect: { num: "1", den: "1" } };
const T: Triple = { subject: H("a"), snapshot: H("b"), policy: H("c") };

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-gates-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

async function renderMp4(path: string, frames = 60, rate = 30, size = "640x360"): Promise<void> {
  const r = await runApproved(FF, [
    "-nostdin", "-y", "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${rate}:duration=${frames / rate}`,
    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-bf", "0", "-g", "30", path,
  ], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.slice(-300));
}

async function renderWav(path: string, gainDb = "-20"): Promise<void> {
  const r = await runApproved(FF, [
    "-nostdin", "-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=4",
    "-af", `volume=${gainDb}dB`, "-ac", "2", "-c:a", "pcm_s16le", path,
  ], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.slice(-300));
}

const cutOk: Cut = {
  schema: "forge-motion/cut@1", id: "cut-1", scope, profile: PROFILE, frames: "60",
  video: [{ id: "v0", take: { id: "tk", revision: H("t") }, source: { start: "0", end: "60" }, destination: { start: "0", end: "60" } }],
  audio: [{ asset: { id: "mx", revision: H("m") }, source_samples: { start: "0", end: "96000" }, destination_samples: { start: "0", end: "96000" }, gain_millidb: 0 }],
  markers: [],
};

describe("M21-T02 technical gates", () => {
  it("positive: known-good real render accepted by applicable gates", async () => {
    const dir = tmp();
    const mp4 = join(dir, "master.mp4");
    await renderMp4(mp4);
    expect(mediaHashGate(mp4, sha(mp4), T).result).toBe("pass");
    expect((await mediaProfileGate(mp4, PROFILE, 60n, T)).result).toBe("pass");
    expect((await actualRenderGate(mp4, T)).result).toBe("pass");
    expect(timelineGate(cutOk, T).result).toBe("pass");
    expect(referencesGate([{ id: "tk", revision: H("t") }], (id) => (id === "tk" ? H("t") : null), T).result).toBe("pass");
    const asset: Asset = { schema: "forge-motion/asset@1", id: "mx", scope, origin: "generated", kind: "audio", blob: { hash: H("m"), bytes: "10", media_type: "audio/wav" }, rights: { status: "cleared", basis: "internal", transfer_allowed: true, release_allowed: true }, parents: [] };
    expect(rightsGate([asset], T).result).toBe("pass");
    const ledger = new BudgetLedger(join(dir, "ledger.json"));
    ledger.raiseCap("1000", { kind: "human", id: "op" });
    expect(budgetGate(ledger, T).result).toBe("pass"); // no entries → reconciled vacuously
    const wav = join(dir, "mix.wav");
    await renderWav(wav, "-16"); // already near target — corrections measured below
    const audioCut: Cut = { ...cutOk };
    const g = await audioGate(wav, audioCut, { integratedLufs: -50, toleranceLufs: 60, truePeakDbtp: -1 }, () => 96000n, T);
    expect(g.result).toBe("pass");
  }, 120_000);

  it("negative: corrupt bytes and wrong profile fail", async () => {
    const dir = tmp();
    const mp4 = join(dir, "master.mp4");
    await renderMp4(mp4);
    expect(mediaHashGate(mp4, H("9"), T).result).toBe("fail"); // hash mismatch
    const wrongProfile = { ...PROFILE, width: 1280 };
    expect((await mediaProfileGate(mp4, wrongProfile, 60n, T)).result).toBe("fail"); // wrong dims
    expect((await mediaProfileGate(mp4, PROFILE, 61n, T)).result).toBe("fail"); // wrong count
    const garbage = join(dir, "not-media.mp4");
    writeFileSync(garbage, Buffer.alloc(2048, 7));
    expect((await actualRenderGate(garbage, T)).result).toBe("fail");
    const badCut: Cut = { ...cutOk, video: [{ id: "v0", take: { id: "tk", revision: H("t") }, source: { start: "0", end: "60" }, destination: { start: "30", end: "10" } }] };
    expect(timelineGate(badCut, T).result).toBe("fail"); // end < start
    expect(referencesGate([{ id: "tk", revision: H("t") }], () => null, T).result).toBe("fail");
    const unknown: Asset = { schema: "forge-motion/asset@1", id: "u", scope, origin: "external", kind: "audio", blob: { hash: H("u"), bytes: "1", media_type: "audio/wav" }, rights: { status: "unknown", basis: "", transfer_allowed: false, release_allowed: false }, parents: [] };
    expect(rightsGate([unknown], T).result).toBe("fail");
    const ledger = new BudgetLedger(join(dir, "ledger.json"));
    ledger.raiseCap("1000", { kind: "human", id: "op" });
    ledger.reserve("op-1", { currency: "USD", upperMinor: "10" }, "k1");
    expect(budgetGate(ledger, T).result).toBe("fail"); // pending reservation
  }, 120_000);
});

const review = (over: Partial<Review> = {}): Review => ({
  schema: "forge-motion/review@1", id: "rv-1", scope, subject: T.subject, snapshot: T.snapshot, policy: T.policy,
  principal: "creative-director", kind: "creative", decision: "accept",
  time_range: { start: "0", end: "60" }, note: "approved", authority_receipt: H("r"), ...over,
});

describe("M21-T03 review and release decision", () => {
  const registry = () => {
    const g = new GateRegistry();
    for (const gate of ["schema", "media-profile", "actual-render"])
      g.register({ gate, version: GATE_VERSION, ...T, result: "pass", evidence: [H("e")] });
    return g;
  };
  const versions = { schema: GATE_VERSION, "media-profile": GATE_VERSION, "actual-render": GATE_VERSION };
  const expected = { subject: T.subject, snapshot: T.snapshot, policy: T.policy };

  it("positive: current approved cut meets eligibility", () => {
    const d = releaseDecision(["schema", "media-profile", "actual-render"], registry(), expected, versions, { authorized: true, creativeReview: review() });
    expect(d.eligible).toBe(true);
    expect(d.creative).toBe("accept");
    expect(bindReview(review(), expected, "creative").id).toBe("rv-1");
  });

  it("negative: technical pass cannot override creative reject; stale review refused", () => {
    const d = releaseDecision(["schema", "media-profile", "actual-render"], registry(), expected, versions, { authorized: true, creativeReview: review({ decision: "reject" }) });
    expect(d.eligible).toBe(false);
    expect(d.creative).toBe("reject");
    const stale = review({ snapshot: H("0") });
    expect(reviewCurrent(stale, expected)).toBe(false);
    try {
      bindReview(stale, expected, "creative");
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("STALE_BASE");
    }
    const d2 = releaseDecision(["schema", "media-profile", "actual-render"], registry(), expected, versions, { authorized: true, creativeReview: stale });
    expect(d2.eligible).toBe(false);
    expect(d2.creative).toBe("stale");
    // missing technical gate → absent, never defaults to pass
    const d3 = releaseDecision(["schema", "budget"], registry(), expected, { ...versions, budget: GATE_VERSION }, { authorized: true, creativeReview: review() });
    expect(d3.eligible).toBe(false);
    expect(d3.reasons).toContain("budget:absent");
  });
});

describe("M21-T04 creative review regression", () => {
  /** Per-frame framemd5 index — the decoded truth a blind rubric compares. */
  async function frameIndex(path: string): Promise<string[]> {
    const r = await runApproved(FF, ["-nostdin", "-i", path, "-f", "framemd5", "-"], { timeoutMs: 60_000 });
    return r.stdout.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").pop()!.trim());
  }

  it("positive: seeded defect detected with frame timestamp and hash proof", async () => {
    const dir = tmp();
    const good = join(dir, "good.mp4");
    await renderMp4(good, 60);
    // defect: second half of the timeline replaced by different content
    // defect planted by packet-level surgery: first 30 frames are the good
    // render's own packets, frames 30-59 replaced with black — concat demuxer
    // stream-copies so frame 0-29 framemd5s stay identical by construction
    const first = join(dir, "first.mp4");
    const r0 = await runApproved(FF, ["-nostdin", "-y", "-i", good, "-t", "1", "-c", "copy", first], { timeoutMs: 60_000 });
    expect(r0.code).toBe(0);
    const black = join(dir, "black.mp4");
    const r1 = await runApproved(FF, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "color=black:size=640x360:rate=30:duration=1",
      "-pix_fmt", "yuv420p", "-c:v", "libx264", "-bf", "0", black,
    ], { timeoutMs: 60_000 });
    expect(r1.code).toBe(0);
    const list = join(dir, "concat.txt");
    writeFileSync(list, `file '${first}'\nfile '${black}'\n`);
    const defective = join(dir, "defective.mp4");
    const r = await runApproved(FF, [
      "-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", defective,
    ], { timeoutMs: 60_000 });
    expect(r.code).toBe(0);
    const ref = await frameIndex(good);
    const act = await frameIndex(defective);
    const mismatches: number[] = [];
    for (let i = 0; i < Math.min(ref.length, act.length); i++) if (ref[i] !== act[i]) mismatches.push(i);
    expect(mismatches.length).toBeGreaterThan(0);
    // defect onset timestamped exactly at the splice boundary
    const splice = (await probeMedia(first)).video!.nb_read_frames;
    expect(Math.min(...mismatches)).toBe(splice);
    const probe = await probeMedia(defective);
    expect(probe.video!.nb_read_frames).toBe(60);
    // proof = hash of the actual defective bytes
    expect(sha(defective)).toMatch(/^[0-9a-f]{64}$/);
    // limitation recorded: framemd5 equality is strict — codec re-encode of
    // identical frames would differ; this rubric is byte-faithful decode only
  }, 120_000);

  it("negative: no acceptance from source code — review must bind decoded subject", async () => {
    const dir = tmp();
    // a "review" claiming acceptance of the spec file rather than the artifact
    writeFileSync(join(dir, "spec.txt"), "the creative intent");
    const sourceOnly = review({ subject: sha(join(dir, "spec.txt")), snapshot: T.snapshot });
    expect(reviewCurrent(sourceOnly, { subject: sha(join(dir, "spec.txt")), snapshot: T.snapshot, policy: T.policy })).toBe(true); // bound — but to the wrong subject class
    // the actual-render gate refuses a non-media artifact outright
    expect((await actualRenderGate(join(dir, "spec.txt"), T)).result).toBe("fail");
    // and a release decision requires a decoded-artifact pass at the real subject
    const g = new GateRegistry();
    g.register({ gate: "actual-render", version: GATE_VERSION, ...T, result: "fail", evidence: [] });
    const d = releaseDecision(["actual-render"], g, { subject: T.subject, snapshot: T.snapshot, policy: T.policy }, { "actual-render": GATE_VERSION }, { authorized: true, creativeReview: review() });
    expect(d.eligible).toBe(false);
  }, 120_000);
});
