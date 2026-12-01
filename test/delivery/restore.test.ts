/** M23-T01/T02 — portable package + one-way OTIO handoff.
 * Real renders in the blob store, real archive round-trip with rehash
 * verification, real opentimelineio parse of the exported timeline. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { runApproved } from "../../src/security/exec.js";
import { ScopedBlobStore } from "../../src/media/store.js";
import { probeMedia } from "../../src/media/probe.js";
import { archiveExternal, makeManifest, restorePackage, serializeManifest, type DeliveryItem } from "../../src/delivery/package.js";
import { exportOtio, probeEditorLoad } from "../../src/delivery/otio.js";
import type { Blob, Cut, Rights, Scope } from "../../src/domain/records.js";

const FF = { binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] } as const;
const H = (c: string) => c.repeat(64);
const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const CLEARED: Rights = { status: "cleared", basis: "internal production", transfer_allowed: true, release_allowed: true };
const PROFILE = { width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000, channels: "stereo" as const, color: "bt709" as const, alpha: "opaque" as const, pixel_aspect: { num: "1", den: "1" } };

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-dlv-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

async function renderMp4(path: string): Promise<void> {
  const r = await runApproved(FF, [
    "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=2",
    "-pix_fmt", "yuv420p", "-c:v", "libx264", path,
  ], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.slice(-200));
}
async function renderWav(path: string): Promise<void> {
  const r = await runApproved(FF, [
    "-nostdin", "-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2",
    "-ac", "2", "-c:a", "pcm_s16le", path,
  ], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(r.stderr.slice(-200));
}
const readFile = (p: string) => new Uint8Array(readFileSync(p));

const cut: Cut = {
  schema: "forge-motion/cut@1", id: "cut-delivery", scope, profile: PROFILE, frames: "60",
  video: [
    { id: "v-a", take: { id: "tk-a", revision: H("a") }, source: { start: "0", end: "30" }, destination: { start: "0", end: "30" } },
    { id: "v-b", take: { id: "tk-b", revision: H("b") }, source: { start: "0", end: "30" }, destination: { start: "30", end: "60" } },
  ],
  audio: [
    { asset: { id: "mx", revision: H("m") }, source_samples: { start: "0", end: "96000" }, destination_samples: { start: "0", end: "96000" }, gain_millidb: -3000 },
  ],
  markers: [{ frame: "30", label: "handoff point" }],
};

describe("M23-T01 master and portable package", () => {
  it("positive: restore portable project — rehash-verified blobs and playable master", async () => {
    const dir = tmp();
    const store = new ScopedBlobStore(join(dir, "blobs"), scope);
    const masterPath = join(dir, "master.mp4");
    const mixPath = join(dir, "mix.wav");
    await renderMp4(masterPath);
    await renderWav(mixPath);
    const master = store.publish(readFile(masterPath), "video/mp4");
    const mix = store.publish(readFile(mixPath), "audio/wav");
    const items: DeliveryItem[] = [
      { ref: { id: "cut-delivery", revision: H("c") }, blob: mix, kind: "audio-mix", rights: CLEARED, reproducibility: "deterministic" },
    ];
    const m = makeManifest(store, scope, H("s"), H("n"), { ref: { id: "rel-1", revision: H("r") }, blob: master, rights: CLEARED }, items, [H("x")]);
    expect(m.master.path).toBe(`media/${master.hash}.mp4`);
    expect(m.checksum).toMatch(/^[0-9a-f]{64}$/);
    const out = join(dir, "pkg");
    const { written } = archiveExternal(store, m, out);
    expect(written).toBe(2);
    // no absolute path leaked into the package
    expect(readFileSync(join(out, "manifest.json"), "utf8")).not.toContain(dir);
    const restored = restorePackage(out);
    expect(restored.verified).toBe(2);
    // playable master — decoded, not named
    const probe = await probeMedia(join(out, m.master.path));
    expect(probe.video!.nb_read_frames).toBe(60);
  }, 120_000);

  it("negative: missing required source or unclear rights blocks release", async () => {
    const dir = tmp();
    const store = new ScopedBlobStore(join(dir, "blobs"), scope);
    const blob = store.publish(new Uint8Array([1, 2, 3]), "video/mp4");
    const ghost: Blob = { hash: H("9"), bytes: "3", media_type: "video/mp4" };
    expect(() =>
      makeManifest(store, scope, H("s"), H("n"), { ref: { id: "r", revision: H("r") }, blob: ghost, rights: CLEARED }, [], []),
    ).toThrowError(expect.objectContaining({ code: "UNRESOLVED_REF" }) as never);
    const unknown: Rights = { status: "unknown", basis: "", transfer_allowed: false, release_allowed: false };
    expect(() =>
      makeManifest(store, scope, H("s"), H("n"), { ref: { id: "r", revision: H("r") }, blob, rights: unknown }, [], []),
    ).toThrowError(expect.objectContaining({ code: "RIGHTS_UNKNOWN" }) as never);
    // absolute path in a manifest refuses serialization
    const m = makeManifest(store, scope, H("s"), H("n"), { ref: { id: "r", revision: H("r") }, blob, rights: CLEARED }, [], []);
    m.master.path = dir + "/leak.mp4";
    expect(() => serializeManifest(m)).toThrowError(expect.objectContaining({ code: "DENIED" }) as never);
  });
});

describe("M23-T02 one-way editorial handoff", () => {
  it("positive: real opentimelineio loads intended duration and clip order", async () => {
    const mediaFor = (c: { id: string; kind: "video" | "audio" }) =>
      c.kind === "video" ? `media/${H("a").slice(0, 8)}.mp4` : `media/${H("m").slice(0, 8)}.wav`;
    const { json, losses, durationSeconds } = exportOtio(cut, mediaFor);
    expect(durationSeconds).toBe(2);
    const probe = await probeEditorLoad(json);
    expect(probe.available).toBe(true); // opentimelineio 0.18.1 from the M02-T03 venv
    expect(probe.clips).toEqual(["v-a", "v-b"]); // intended order preserved
    expect(Math.abs((probe.durationSeconds ?? 0) - 2)).toBeLessThan(0.01);
    // audio gain has no base-schema mapping → listed loss, not silently dropped
    expect(losses.some((l) => l.feature === "gain")).toBe(true);
  }, 120_000);

  it("negative: unmaterialized clip → Gap + listed loss; module exports no reverse import", async () => {
    const mediaFor = (c: { id: string; kind: "video" | "audio" }) => (c.id === "v-b" ? null : "media/x.mp4");
    const { json, losses } = exportOtio(cut, mediaFor);
    const gapLoss = losses.find((l) => l.item === "v-b");
    expect(gapLoss?.action).toBe("gap");
    expect(json).toContain('"Gap.1"');
    const mod = await import("../../src/delivery/otio.js");
    expect(Object.keys(mod).some((k) => /import/i.test(k))).toBe(false); // one-way only
  });
});
