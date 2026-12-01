import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { compileGraph, nodeDeps, staleSet } from "../../src/production/graph.js";
import { revisionOf } from "../../src/repository/hash.js";
import { assertPromotable, invalidate, normalizedSnapshot, snapshotHash } from "../../src/production/snapshot.js";
import { ProductionLifecycle } from "../../src/production/lifecycle.js";
import type { Change, Grant, Policy, Review, Scope, Snapshot } from "../../src/domain/records.js";

const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

// blueprint fixtures/vectors.yaml — the oracle-verified DAG
const NODES = { a: [], b: ["a"], c: ["a"], d: ["b", "c"], e: [] };

describe("M10-T01 graph compiler", () => {
  it("positive: DAG oracle order matches fixtures/vectors.yaml", () => {
    const g = compileGraph(NODES);
    expect(g.order).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("JobNode array input compiles identically", () => {
    const g = compileGraph([
      { id: "a", depends_on: [] }, { id: "e", depends_on: [] },
      { id: "b", depends_on: ["a"] }, { id: "c", depends_on: ["a"] }, { id: "d", depends_on: ["b", "c"] },
    ]);
    expect(g.order).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("negative: cycle fails CYCLE", () => {
    fail(() => compileGraph({ x: ["y"], y: ["z"], z: ["x"] }), "CYCLE");
    fail(() => compileGraph({ s: ["s"] }), "CYCLE");
  });
  it("negative: missing node fails UNRESOLVED_REF", () => {
    fail(() => compileGraph({ a: ["ghost"] }), "UNRESOLVED_REF");
  });
  it("negative: duplicate node or duplicate dep fails INVALID_SCHEMA", () => {
    fail(() => nodeDeps([{ id: "a", depends_on: [] }, { id: "a", depends_on: [] }]), "INVALID_SCHEMA");
    fail(() => compileGraph({ a: [], b: ["a", "a"] }), "INVALID_SCHEMA");
  });
});

const H = (c: string) => c.repeat(64);
const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  scope,
  inputs: [
    { id: "shot-01", revision: H("1") },
    { id: "shot-02", revision: H("2") },
  ],
  source_hashes: [H("3"), H("4")],
  adapter: "ffmpeg",
  adapter_version: "8.0.1",
  tool_hash: H("5"),
  environment_hash: H("6"),
  options_hash: H("7"),
  profile: {
    width: 1920, height: 1080, rate: { num: "30", den: "1" }, sample_rate: 48000,
    channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" },
  },
  dependencies: [H("8")],
  ...over,
});

describe("M10-T02 snapshot and invalidation", () => {
  it("unordered sets hash identically regardless of order", () => {
    const a = snap();
    const b = snap({
      inputs: [...a.inputs].reverse(),
      source_hashes: [...a.source_hashes].reverse(),
    });
    expect(snapshotHash(a)).toBe(snapshotHash(b));
    expect(normalizedSnapshot(a).inputs[0].id).toBe("shot-01");
  });
  it("changing an input ref changes the digest", () => {
    expect(snapshotHash(snap())).not.toBe(snapshotHash(snap({ inputs: [{ id: "shot-01", revision: H("9") }] })));
  });
  it("positive: changing b invalidates b,d only (oracle vector)", () => {
    expect(staleSet(nodeDeps(NODES), ["b"])).toEqual(["b", "d"]);
    const cache = new Map([["a", H("a")], ["b", H("b")], ["c", H("c")], ["d", H("d")], ["e", H("e")]]);
    const { stale, retained } = invalidate(nodeDeps(NODES), cache, ["b"]);
    expect(stale).toEqual(["b", "d"]);
    expect([...retained.keys()].sort()).toEqual(["a", "c", "e"]);
  });
  it("negative: stale snapshot cannot promote", () => {
    const s = snap();
    const h = snapshotHash(s);
    expect(() => assertPromotable("b", h, s, ["a", "c"])).not.toThrow();
    fail(() => assertPromotable("b", h, s, ["b"]), "STALE_BASE");
    fail(() => assertPromotable("b", H("0"), s, []), "STALE_BASE");
  });
});

const NOW = "2026-12-01T12:00:00Z";
const ISSUER = H("b");
const grant = (over: Partial<Grant> = {}): Grant => ({
  principal: "operator", scope, actions: ["read", "write", "render", "approve"],
  expires_at: "2027-01-01T00:00:00Z", authority_receipt: ISSUER, ...over,
});
const policy = (grants: Grant[]): Policy => ({
  schema: "forge-motion/policy@1", id: "policy-01", scope, autonomy: "A2",
  quality: 8, speed: 5, economy: 5, currency: "USD", cap_minor: "0", grants, required_gates: [],
});
const review = (over: Partial<Review> = {}): Review => ({
  schema: "forge-motion/review@1", id: "rev-01", scope,
  subject: H("c"), snapshot: H("d"), policy: H("e"),
  principal: "operator", kind: "creative", decision: "accept",
  time_range: { start: "0", end: "900" }, note: "accepted cut", authority_receipt: ISSUER, ...over,
});

describe("M10-T03 lifecycle and locks", () => {
  const bound = { subject: H("c"), snapshot: H("d"), policy: H("e") };
  it("positive: brief reaches fixture accepted cut under authorized policy", () => {
    const lc = new ProductionLifecycle(
      { scope, policy: policy([grant()]), trustedReceipts: [ISSUER], now: NOW },
      bound,
    );
    expect(lc.state).toBe("development");
    lc.submitForReview(H("d"));
    lc.acceptCut(review(), { id: "operator", kind: "human" });
    expect(lc.state).toBe("accepted");
    lc.lock();
    expect(lc.state).toBe("locked");
    lc.markReleased();
    expect(lc.state).toBe("released");
  });
  it("negative: rejected take returns to development, stays history", () => {
    const lc = new ProductionLifecycle(
      { scope, policy: policy([grant()]), trustedReceipts: [ISSUER], now: NOW }, bound,
    );
    lc.submitForReview(H("d"));
    fail(() => lc.acceptCut(review({ decision: "reject" }), { id: "operator", kind: "human" }), "GATE_FAILED");
    expect(lc.state).toBe("development");
    expect(lc.rejectedTakes).toEqual([H("c")]);
  });
  it("negative: accept without approve grant denied; stale review denied", () => {
    const noApprove = policy([grant({ actions: ["read", "write"] })]);
    const lc = new ProductionLifecycle({ scope, policy: noApprove, trustedReceipts: [ISSUER], now: NOW }, bound);
    lc.submitForReview(H("d"));
    fail(() => lc.acceptCut(review(), { id: "operator", kind: "human" }), "DENIED");
    const lc2 = new ProductionLifecycle({ scope, policy: policy([grant()]), trustedReceipts: [ISSUER], now: NOW }, bound);
    lc2.submitForReview(H("d"));
    fail(() => lc2.acceptCut(review({ snapshot: H("f") }), { id: "operator", kind: "human" }), "STALE_BASE");
  });
  it("negative: lock bypass denied; approved intent change requires scoped Change", () => {
    const lc = new ProductionLifecycle(
      { scope, policy: policy([grant()]), trustedReceipts: [ISSUER], now: NOW }, bound,
    );
    lc.submitForReview(H("d"));
    lc.acceptCut(review(), { id: "operator", kind: "human" });
    lc.lock();
    fail(() => lc.directWrite({ id: "cut-01", revision: H("9") }), "DENIED");
    const staleChange: Change = {
      schema: "forge-motion/change@1", id: "chg-01", scope, base: H("0"),
      reads: [], writes: [{ id: "intent-01", revision: H("a") }], intent: "reword objective",
      protected: [],
    };
    fail(() => lc.applyChange(staleChange, { id: "operator", kind: "human" }, [{ id: "intent-01", revision: H("a") }]), "STALE_BASE");
    const escalation: Change = { ...staleChange, base: lc.head, writes: [{ id: "policy-01", revision: H("a") }] };
    fail(() => lc.applyChange(escalation, { id: "operator", kind: "human" }, [{ id: "intent-01", revision: H("a") }]), "DENIED");
    const good: Change = { ...staleChange, base: lc.head };
    lc.applyChange(good, { id: "operator", kind: "human" }, [{ id: "intent-01", revision: H("a") }]);
    expect(lc.state).toBe("development"); // re-verification round required
    expect(lc.head).toBe(revisionOf(good));
  });
});
