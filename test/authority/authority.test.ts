import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import {
  assertActor, authorizeAssignment, checkApproval, checkAssignmentWrite, requireAction, reviewCurrent, validateGrant,
} from "../../src/authority/authorize.js";
import { evaluateGates, GateRegistry, gateCurrent, releaseEligible } from "../../src/verification/contracts.js";
import type { Assignment, GateResult, Grant, Policy, Review, Scope } from "../../src/domain/records.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const NOW = "2026-12-01T12:00:00Z";
const H = "a".repeat(64);
const ISSUER = "b".repeat(64);

const grant = (over: Partial<Grant> = {}): Grant => ({
  principal: "operator", scope, actions: ["read", "write", "render"], expires_at: "2027-01-01T00:00:00Z", authority_receipt: ISSUER, ...over,
});
const policy = (grants: Grant[]): Policy => ({
  schema: "forge-motion/policy@1", id: "policy-01", scope, autonomy: "A2",
  quality: 8, speed: 5, economy: 5, currency: "USD", cap_minor: "0", grants, required_gates: [],
});
const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

describe("M07-T01 actor and grants", () => {
  const pol = policy([grant()]);
  it("positive: allowed actor requests assigned render", () => {
    expect(requireAction(pol, { id: "operator", kind: "human" }, scope, "render", NOW)).toBe(pol.grants[0]);
  });
  it("negative: agent self-grant is impossible — grant list is policy-bound", () => {
    fail(() => requireAction(pol, { id: "agent-01", kind: "agent" }, scope, "render", NOW), "DENIED");
  });
  it("negative: forged identity — payload principal is never the actor", () => {
    fail(() => assertActor({ id: "operator", kind: "payload" }), "DENIED");
    fail(() => assertActor({ id: "BAD ID" }), "DENIED");
  });
  it("expired grant denies; action-uncovered grant denies", () => {
    fail(() => requireAction(pol, { id: "operator", kind: "human" }, scope, "release", NOW), "DENIED");
    const expired = policy([grant({ expires_at: "2026-01-01T00:00:00Z" })]);
    fail(() => requireAction(expired, { id: "operator", kind: "human" }, scope, "read", NOW), "DENIED");
    fail(() => validateGrant(grant({ authority_receipt: "f".repeat(64) }), [ISSUER], NOW), "DENIED");
  });
  it("cross-scope grant denies", () => {
    fail(() => requireAction(pol, { id: "operator", kind: "human" }, { kind: "client", id: "other" }, "read", NOW), "DENIED");
  });
});

describe("M07-T02 approval binding", () => {
  const review: Review = {
    schema: "forge-motion/review@1", id: "rev-01", scope, subject: "s1", snapshot: "sn1", policy: "p1",
    principal: "operator", kind: "creative", decision: "accept",
    time_range: { start: "0", end: "10" }, note: "", authority_receipt: ISSUER,
  };
  it("positive: authorized current approval accepted", () => {
    checkApproval(review, { subject: "s1", snapshot: "sn1", policy: "p1" }, [ISSUER]);
  });
  it("negative: stale review (different snapshot) denied", () => {
    expect(reviewCurrent(review, { subject: "s1", snapshot: "sn2", policy: "p1" })).toBe(false);
    fail(() => checkApproval(review, { subject: "s1", snapshot: "sn2", policy: "p1" }, [ISSUER]), "STALE_BASE");
  });
  it("negative: untrusted receipt or reject decision denied", () => {
    fail(() => checkApproval({ ...review, authority_receipt: "f".repeat(64) }, { subject: "s1", snapshot: "sn1", policy: "p1" }, [ISSUER]), "DENIED");
    fail(() => checkApproval({ ...review, decision: "reject" }, { subject: "s1", snapshot: "sn1", policy: "p1" }, [ISSUER]), "DENIED");
  });
});

describe("M07-T03 assignment contracts", () => {
  const ref = (id: string) => ({ id, revision: H });
  const shotA = ref("shot-010");
  const shotB = ref("shot-020");
  const readable = [shotA, shotB];
  const writable = [shotA];
  const asg: Assignment = {
    schema: "forge-motion/assignment@1", id: "asg-01", scope, principal: "agent-01", role: "renderer",
    read_scope: [shotA, shotB], write_scope: [shotA], base: "base-hash", authority_receipt: ISSUER,
  };
  it("positive: second principal limited to assigned shot", () => {
    authorizeAssignment(asg, readable, writable, [ISSUER]);
    checkAssignmentWrite(asg, shotA);
    fail(() => checkAssignmentWrite(asg, shotB), "DENIED");
  });
  it("negative: write_scope outside delegator writable set is escalation", () => {
    fail(() => authorizeAssignment({ ...asg, write_scope: [shotA, shotB] }, readable, writable, [ISSUER]), "DENIED");
    fail(() => authorizeAssignment({ ...asg, authority_receipt: "f".repeat(64) }, readable, writable, [ISSUER]), "DENIED");
  });
});

describe("M21-T01 gate contracts first", () => {
  const expected = { subject: "art-01", snapshot: "snap-01", policy: "pol-01" };
  const gate: GateResult = { gate: "technical", version: "v1", subject: "art-01", snapshot: "snap-01", policy: "pol-01", result: "pass", evidence: [] };
  it("positive: current gate matches oracle semantics", () => {
    expect(gateCurrent(gate, expected, "v1")).toBe(true);
    expect(gateCurrent({ ...gate, snapshot: "other" }, expected, "v1")).toBe(false);
    expect(gateCurrent(gate, expected, "v2")).toBe(false);
  });
  it("negative: absent result never defaults to pass", () => {
    const reg = new GateRegistry();
    const { eligible, findings } = evaluateGates(["technical"], reg, expected, { technical: "v1" });
    expect(eligible).toBe(false);
    expect(findings[0].status).toBe("absent");
  });
  it("required gates pass only when current + pass; not-applicable needs approval record", () => {
    const reg = new GateRegistry();
    reg.register(gate);
    expect(evaluateGates(["technical"], reg, expected, { technical: "v1" }).eligible).toBe(true);
    expect(evaluateGates(["technical", "creative"], reg, expected, { technical: "v1", creative: "v1" }).eligible).toBe(false);
    const na = evaluateGates(["technical", "creative"], reg, expected, { technical: "v1", creative: "v1" }, [{ gate: "creative", applicable: false, record: "rec-na-01" }]);
    expect(na.eligible).toBe(true);
    const naUnapproved = evaluateGates(["technical", "creative"], reg, expected, { technical: "v1", creative: "v1" }, [{ gate: "creative", applicable: false }]);
    expect(naUnapproved.eligible).toBe(false);
  });
  it("releaseEligible requires authorized creative accept + all required gates", () => {
    const reg = new GateRegistry();
    reg.register(gate);
    const review = { kind: "creative", decision: "accept", ...expected };
    expect(releaseEligible(["technical"], reg, expected, { technical: "v1" }, true, review)).toBe(true);
    expect(releaseEligible(["technical"], reg, expected, { technical: "v1" }, false, review)).toBe(false);
    expect(releaseEligible(["technical"], reg, expected, { technical: "v1" }, true, { ...review, snapshot: "stale" })).toBe(false);
    expect(releaseEligible(["technical"], reg, expected, { technical: "v1" }, true, { ...review, kind: "technical" })).toBe(false);
  });
});
