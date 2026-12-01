import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import {
  memoryStore, rejectedSubjects, reorderShots, resolveRef, scopeAllows, validateProduction,
} from "../../src/domain/resolver.js";
import type { Asset, Cut, Intent, Policy, Production, RecordKind, Ref, Review, Scope, Shot, Take } from "../../src/domain/records.js";
import { revisionOf } from "../../src/repository/hash.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const H = "a".repeat(64);

const PROFILE = {
  width: 1920, height: 1080, rate: { num: "30", den: "1" }, sample_rate: 48000,
  channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" },
} as const;

const intent: Intent = {
  schema: "forge-motion/intent@1", id: "intent-01", scope,
  objective: "Hybrid Warpgogol ad", locked_requirements: ["36s"], claims: [], exclusions: [],
};
const assetA: Asset = {
  schema: "forge-motion/asset@1", id: "asset-rec-01", scope, origin: "camera",
  kind: "recorded", blob: { hash: H, bytes: "1024", media_type: "video/mp4" },
  rights: { status: "cleared", basis: "own footage", transfer_allowed: true, release_allowed: true }, parents: [],
};
const takeA: Take = {
  schema: "forge-motion/take@1", id: "take-01", scope, shot: { id: "shot-010", revision: "0" },
  adapter: "ffmpeg", source: "media/rec-01.mp4", source_hash: "b".repeat(64),
  artifact: { hash: "c".repeat(64), bytes: "2048", media_type: "video/mp4" }, frames: "180", profile: PROFILE,
};
const shotA: Shot = {
  schema: "forge-motion/shot@1", id: "shot-010", scope, sequence: "seq-1", label: "SH010",
  frames: "180", intent: { id: "intent-01", revision: "0" }, assets: [{ id: "asset-rec-01", revision: "0" }],
  entry: "hard", exit: "hard", capabilities: ["ffmpeg"],
};
const shotB: Shot = { ...shotA, id: "shot-020", label: "SH020", sequence: "seq-1" };
const policy: Policy = {
  schema: "forge-motion/policy@1", id: "policy-01", scope, autonomy: "A2",
  quality: 8, speed: 5, economy: 5, currency: "USD", cap_minor: "0", grants: [], required_gates: [],
};

const rev = (r: RecordKind): string => revisionOf(r);
const refOf = (r: RecordKind): Ref => ({ id: r.id, revision: rev(r) });

function fixture(overrides: { take?: Take; reviews?: Review[] } = {}) {
  const take = overrides.take ?? takeA;
  shotA.intent = refOf(intent);
  shotA.assets = [refOf(assetA)];
  shotB.intent = refOf(intent);
  shotB.assets = [refOf(assetA)];
  take.shot = refOf(shotA);
  const cut: Cut = {
    schema: "forge-motion/cut@1", id: "cut-01", scope, profile: PROFILE, frames: "360",
    video: [{ id: "clip-01", take: refOf(take), source: { start: "0", end: "180" }, destination: { start: "0", end: "180" } }],
    audio: [], markers: [],
  };
  const production: Production = {
    schema: "forge-motion/production@1", id: "prod-01", scope, title: "warpgogol-ad",
    brief: refOf(intent), shots: [refOf(shotA), refOf(shotB)], assets: [refOf(assetA)],
    cut: refOf(cut), policy: refOf(policy), profile: PROFILE,
  };
  const records: RecordKind[] = [intent, assetA, take, shotA, shotB, cut, policy, production, ...(overrides.reviews ?? [])];
  return { production, cut, take, store: memoryStore(records, rev) };
}

describe("M04-T01 domain types + resolver", () => {
  it("positive: synthetic fixture resolves every reference", () => {
    const { production, store } = fixture();
    expect(validateProduction(production, store)).toEqual([]);
    for (const ref of [production.brief, production.cut, production.policy, ...production.shots])
      expect(() => resolveRef(ref, store)).not.toThrow();
  });

  it("negative: wrong digest rejects even when the ID exists", () => {
    const { take, store } = fixture();
    const wrong: Ref = { id: take.id, revision: "f".repeat(64) };
    expect(() => resolveRef(wrong, store)).toThrowError(MotionError);
    try {
      resolveRef(wrong, store);
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("STALE_BASE");
    }
  });

  it("negative: unknown id is UNRESOLVED_REF, not a silent pass", () => {
    const { store } = fixture();
    try {
      resolveRef({ id: "missing", revision: H }, store);
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("UNRESOLVED_REF");
    }
  });
});

describe("M04-T02 shot and take revisions", () => {
  it("positive: reordering labels keeps logical refs identical", () => {
    const { production, store } = fixture();
    const before = production.shots.map((r) => r.id);
    const reordered = reorderShots(production, ["SH020", "SH010"], store);
    expect(reordered.shots.map((r) => r.id)).toEqual([...before].reverse());
    expect(reordered.shots).toEqual([...production.shots].reverse());
  });

  it("negative: rejected take cannot silently replace the selected take", () => {
    const { take } = fixture();
    const rejectReview: Review = {
      schema: "forge-motion/review@1", id: "rev-01", scope, subject: take.artifact.hash,
      snapshot: H, policy: H, principal: "human", kind: "technical", decision: "reject",
      time_range: { start: "0", end: "180" }, note: "flicker", authority_receipt: H,
    };
    const { production, store } = fixture({ reviews: [rejectReview] });
    const findings = validateProduction(production, store);
    expect(findings.some((f) => f.code === "DENIED" && f.path.includes("take"))).toBe(true);
    expect(rejectedSubjects(store).has(take.artifact.hash)).toBe(true);
  });
});

describe("M04-T03 production validation", () => {
  it("positive: synthetic multi-sequence production validates clean", () => {
    const { production, store } = fixture();
    expect(validateProduction(production, store)).toEqual([]);
  });

  it("negative: wrong-kind reference denied (shot slot holding an asset)", () => {
    const { production, store } = fixture();
    const bad: Production = { ...production, shots: [refOf(assetA)] };
    const findings = validateProduction(bad, store);
    expect(findings.some((f) => f.code === "INVALID_SCHEMA" && f.path === "shots[0]")).toBe(true);
  });

  it("negative: cross-scope reference denied", () => {
    const { take } = fixture();
    const foreignScope: Scope = { kind: "client", id: "other-client" };
    const foreignAsset: Asset = { ...assetA, id: "asset-foreign", scope: foreignScope };
    shotA.assets = [refOf(foreignAsset)];
    const store = memoryStore([intent, assetA, take, shotA, shotB, foreignAsset, policy], rev);
    const cut: Cut = {
      schema: "forge-motion/cut@1", id: "cut-01", scope, profile: PROFILE, frames: "360",
      video: [{ id: "clip-01", take: refOf(take), source: { start: "0", end: "180" }, destination: { start: "0", end: "180" } }],
      audio: [], markers: [],
    };
    const production: Production = {
      schema: "forge-motion/production@1", id: "prod-01", scope, title: "p",
      brief: refOf(intent), shots: [refOf(shotA)], assets: [refOf(assetA)],
      cut: refOf(cut), policy: refOf(policy), profile: PROFILE,
    };
    const store2 = memoryStore([intent, assetA, take, shotA, shotB, foreignAsset, cut, policy, production], rev);
    const findings = validateProduction(production, store2);
    expect(findings.some((f) => f.code === "DENIED" && f.path.startsWith("shots[0].assets"))).toBe(true);
    expect(scopeAllows(foreignScope, scope)).toBe(false);
  });
});
