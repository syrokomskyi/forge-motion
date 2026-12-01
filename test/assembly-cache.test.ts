import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../src/errors.js";
import { assembleCut, stagedFile, verifyIntermediate } from "../src/adapters/ffmpeg-assembly.js";
import { SnapshotCache } from "../src/runtime/cache.js";
import { BudgetLedger } from "../src/budget/ledger.js";
import { MotionProviderAdapter, FixtureProviderTransport } from "../src/adapters/provider.js";
import { authorizeRevision, persistRevision, planRevision, reconstructRevision } from "../src/creative/revision.js";
import { ScopedBlobStore } from "../src/media/store.js";
import { runApproved } from "../src/security/exec.js";
import { nodeDeps } from "../src/production/graph.js";
import type { AudioClip, Cut, Grant, Operation, Policy, Ref, Review, Scope } from "../src/domain/records.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const H = (c: string) => c.repeat(64);
const NOW = "2026-12-01T12:00:00Z";
const ISSUER = H("b");
const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};
const failAsync = async (fn: () => Promise<unknown>, code: string) => {
  try {
    await fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-ac-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const PROFILE = {
  width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000,
  channels: "stereo" as const, color: "bt709" as const, alpha: "opaque" as const,
  pixel_aspect: { num: "1", den: "1" },
};

/** Render a deterministic clip: colored video, exact frame count. */
async function makeClip(dir: string, name: string, color: string, frames: number): Promise<string> {
  const p = join(dir, name);
  const r = await runApproved({ binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] }, [
    "-nostdin", "-y", "-f", "lavfi", "-i", `color=c=${color}:size=640x360:rate=30`,
    "-frames:v", String(frames), "-pix_fmt", "yuv420p", "-c:v", "libx264", p,
  ], { timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`ffmpeg clip failed: ${r.stderr.slice(-200)}`);
  return p;
}

async function makePcm(dir: string, name: string, freq: number, samples: number): Promise<string> {
  const p = join(dir, name);
  const dur = samples / 48000;
  const r = await runApproved({ binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] }, [
    "-nostdin", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:sample_rate=48000:duration=${dur}`,
    "-ac", "2", "-c:a", "pcm_s16le", p,
  ], { timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`ffmpeg pcm failed: ${r.stderr.slice(-200)}`);
  return p;
}

describe("M12-T03 FFmpeg assembly", () => {
  it("positive: hybrid cut of real media + PCM audio at exact length", async () => {
    const dir = tmp();
    const clipA = await makeClip(dir, "a.mp4", "red", 60);
    const clipB = await makeClip(dir, "b.mp4", "blue", 60);
    const pcm = await makePcm(dir, "mix.wav", 440, 192_000); // 4s @48k
    const cut: Cut = {
      schema: "forge-motion/cut@1", id: "cut-01", scope, profile: PROFILE, frames: "120",
      video: [
        { id: "c1", take: { id: "take-a", revision: H("a") }, source: { start: "0", end: "60" }, destination: { start: "0", end: "60" } },
        { id: "c2", take: { id: "take-b", revision: H("b") }, source: { start: "0", end: "60" }, destination: { start: "60", end: "120" } },
      ],
      audio: [
        { asset: { id: "mix", revision: H("m") }, source_samples: { start: "0", end: "192000" }, destination_samples: { start: "0", end: "192000" }, gain_millidb: -6000 },
      ],
      markers: [],
    };
    const out = join(dir, "delivery.mp4");
    const res = await assembleCut({
      cut,
      clips: [{ path: clipA, frames: 60 }, { path: clipB, frames: 60 }],
      audio: [{ path: pcm, clip: cut.audio[0] }],
      outPath: out, deps: { stagingRoot: dir },
    });
    expect(res.frames).toBe(120);
    expect(res.samples).toBe(192_000); // exact PCM length
    expect(res.hash).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);

  it("negative: wrong fps/count/color fails on real intermediates", async () => {
    const dir = tmp();
    const wrong = join(dir, "wrong.mp4");
    await runApproved({ binary: "ffmpeg", env: ["PATH", "HOME", "TMPDIR"] }, [
      "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=red:size=320x240:rate=24",
      "-frames:v", "48", "-pix_fmt", "yuv420p", "-c:v", "libx264", wrong,
    ], { timeoutMs: 60_000 });
    await failAsync(() => verifyIntermediate(wrong, PROFILE, { stagingRoot: dir }), "UNSUPPORTED_PROFILE");
    const good = await makeClip(dir, "good.mp4", "red", 10);
    await expect(verifyIntermediate(good, PROFILE, { stagingRoot: dir })).resolves.toEqual({ frames: 10 });
  }, 60_000);
});

describe("M14-T03 cache and recovery", () => {
  const entry = (snap: string, blob: { hash: string; bytes: string; media_type: string }, auth: string, deps: string[]) => ({
    schema: "forge-motion/cache-entry@1" as const, snapshot: snap, artifact: blob,
    authorization: auth, dependencies: deps,
  });

  it("positive: local revision reuses unaffected verified artifacts", () => {
    const dir = tmp();
    const store = new ScopedBlobStore(join(dir, "objects"), scope);
    const blob = store.publish(new TextEncoder().encode("rendered-bytes"), "video/mp4");
    const cache = new SnapshotCache(join(dir, "cache"), store);
    cache.put(entry(H("s"), blob, H("g"), [H("d1"), H("d2")]));
    const hit = cache.lookup(H("s"), H("g"), [H("d2"), H("d1")]); // order-independent
    expect(hit?.artifact.hash).toBe(blob.hash);
  });
  it("negative: tampered cache bytes, wrong auth or stale dependency all miss", () => {
    const dir = tmp();
    const store = new ScopedBlobStore(join(dir, "objects"), scope);
    const blob = store.publish(new TextEncoder().encode("rendered-bytes"), "video/mp4");
    const cache = new SnapshotCache(join(dir, "cache"), store);
    cache.put(entry(H("s"), blob, H("g"), [H("d1")]));
    expect(cache.lookup(H("s"), H("x"), [H("d1")])).toBeNull(); // different authorization
    expect(cache.lookup(H("s"), H("g"), [H("d9")])).toBeNull(); // stale dependency
    expect(cache.lookup(H("z"), H("g"), [H("d1")])).toBeNull(); // absent
    // tamper the stored bytes
    const objDir = join(dir, "objects", "objects", scope.kind, scope.id);
    writeFileSync(join(objDir, blob.hash), "TAMPERED");
    expect(cache.lookup(H("s"), H("g"), [H("d1")])).toBeNull(); // rehash caught it, entry dropped
  });
});

describe("M15-T03 recovery and reconciliation", () => {
  const op = (over: Partial<Operation> = {}): Operation => ({
    schema: "forge-motion/operation@1", id: "op-1", scope, provider: "prov",
    request_hash: H("r"), currency: "USD", reserve_minor: "100", actual_minor: null,
    state: "SUBMITTED", provider_id: "p-1", idempotency_key: "i1", ...over,
  });

  it("positive: crash after send holds UNKNOWN across restart, reconciles via provider", async () => {
    const path = join(tmp(), "l.json");
    const l = new BudgetLedger(path);
    l.raiseCap("1000", { id: "operator", kind: "human" });
    l.reserve("op-1", { currency: "USD", upperMinor: "100" }, "i1");
    l.markDispatching("op-1", "p-1");
    // simulate restart: close the first writer (every mutation persists
    // synchronously, so closed and crashed states are byte-identical), reopen
    // while DISPATCHING → recover() marks UNKNOWN
    l.close();
    const l2 = new BudgetLedger(path);
    const held = l2.recover();
    expect(held.map((e) => e.operation)).toEqual(["op-1"]);
    expect(l2.totals().reserved).toBe(100n); // reserve stays held
    // reconcile via provider: SUCCEEDED commits actual
    const t = new FixtureProviderTransport();
    t.nextStatus = { state: "SUCCEEDED", actual_minor: "95" };
    const adapter = new MotionProviderAdapter("prov", t, true);
    const r = await l2.reconcileWith("op-1", adapter, op());
    expect(r.ok && r.value.state).toBe("SUCCEEDED");
    expect(l2.totals().committed).toBe(95n);
    expect(l2.totals().reserved).toBe(0n);
  });
  it("negative: no blind retry, no fake refund; release requires proof", async () => {
    const l = new BudgetLedger(join(tmp(), "l.json"));
    l.raiseCap("500", { id: "operator", kind: "human" });
    l.reserve("op-1", { currency: "USD", upperMinor: "100" }, "i1");
    // same idempotency key returns same entry — no second reservation
    const again = l.reserve("op-dup", { currency: "USD", upperMinor: "100" }, "i1");
    expect(again.operation).toBe("op-1");
    fail(() => l.release("op-1", ""), "DENIED"); // no proof
    // manual adjust requires human + reason
    fail(() => l.manualAdjust("op-1", "100", { id: "agent", kind: "agent" }, "guess"), "DENIED");
    fail(() => l.manualAdjust("op-1", "100", { id: "operator", kind: "human" }, "  "), "INVALID_SCHEMA");
    expect(() => l.manualAdjust("op-1", "100", { id: "operator", kind: "human" }, "provider statement #42")).not.toThrow();
  });
});

describe("M16-T03 intent revision", () => {
  const grant = (over: Partial<Grant> = {}): Grant => ({
    principal: "operator", scope, actions: ["write", "approve"], expires_at: "2027-01-01T00:00:00Z", authority_receipt: ISSUER, ...over,
  });
  const policy = (grants: Grant[]): Policy => ({
    schema: "forge-motion/policy@1", id: "p1", scope, autonomy: "A2",
    quality: 8, speed: 5, economy: 5, currency: "USD", cap_minor: "0", grants, required_gates: [],
  });
  const graph = nodeDeps({ intent: [], "shot-01": ["intent"], "cut-01": ["shot-01"], "audio-01": [], "delivery-01": ["cut-01", "audio-01"] });
  const refs = (ids: string[]): Ref[] => ids.map((id) => ({ id, revision: H(id.slice(-2)) }));
  const current = refs(["intent", "shot-01", "cut-01", "audio-01", "delivery-01"]);
  const note = (over: Partial<Review> = {}): Review => ({
    schema: "forge-motion/review@1", id: "rev-1", scope, subject: H("c"), snapshot: H("h"), policy: H("p"),
    principal: "operator", kind: "creative", decision: "request-change",
    time_range: { start: "0", end: "120" }, note: "tighten shot-01", authority_receipt: ISSUER, ...over,
  });

  it("positive: note → Change with protected refs + impact; fresh agent reconstructs from file", () => {
    const dir = tmp();
    const plan = planRevision({
      note: note(), expectedHead: H("h"), subjectIds: ["shot-01"], scope, id: "chg-rev-1",
      base: H("h"), graph, current,
      protectedRefs: [{ id: "audio-01", revision: H("o1") }],
      lockedRequirements: [],
      intent: "tighten shot-01 by 15 frames",
    });
    expect(plan.change.writes.map((w) => w.id).sort()).toEqual(["cut-01", "delivery-01", "shot-01"]);
    expect(plan.change.protected[0].id).toBe("audio-01");
    const path = persistRevision(dir, plan);
    const fresh = reconstructRevision(path); // fresh agent, files only
    expect(fresh.id).toBe("chg-rev-1");
    expect(fresh.base).toBe(H("h"));
    expect(fresh.writes).toHaveLength(3);
  });

  it("negative: protected soundtrack altered without authorization rejects", () => {
    const plan = planRevision({
      note: note(), expectedHead: H("h"), subjectIds: ["shot-01"], scope, id: "chg-rev-2",
      base: H("h"), graph, current,
      protectedRefs: [{ id: "delivery-01", revision: H("y1") }],
      lockedRequirements: [], intent: "x",
    });
    // writes touch delivery-01 which is protected → needs approve grant
    const noApprove = policy([grant({ actions: ["write"] })]);
    fail(() => authorizeRevision(plan, { policy: noApprove, actor: { id: "operator", kind: "human" }, scope, now: NOW, protectedRefs: [{ id: "delivery-01", revision: H("y1") }] }), "DENIED");
    // with approve grant it authorizes
    expect(() => authorizeRevision(plan, { policy: policy([grant()]), actor: { id: "operator", kind: "human" }, scope, now: NOW, protectedRefs: [{ id: "delivery-01", revision: H("y1") }] })).not.toThrow();
    // stale note (bound to a different snapshot) rejects before planning
    fail(() => planRevision({
      note: note({ snapshot: H("z") }), expectedHead: H("h"), subjectIds: ["shot-01"], scope, id: "chg-rev-3",
      base: H("h"), graph, current, protectedRefs: [], lockedRequirements: [], intent: "x",
    }), "STALE_BASE");
  });
});
