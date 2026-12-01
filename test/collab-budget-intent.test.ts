import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../src/errors.js";
import { BudgetLedger } from "../src/budget/ledger.js";
import { integrateChange, planChange, type IntegrationPort } from "../src/collaboration/changes.js";
import { DurableJobBook } from "../src/runtime/jobs.js";
import { approveIntent, buildIntent, classifyClaim, proposeAlternatives } from "../src/creative/intent.js";
import { nodeDeps } from "../src/production/graph.js";
import type { Change, Grant, Policy, Ref, Scope } from "../src/domain/records.js";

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
  const d = mkdtempSync(join(tmpdir(), "fm-cb-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const H = (c: string) => c.repeat(64);

describe("M15-T01 budget ledger", () => {
  it("positive: oracle vectors — can_reserve boundary", () => {
    const dir = tmp();
    const l = new BudgetLedger(join(dir, "ledger.json"));
    l.raiseCap("2000", { id: "operator", kind: "human" });
    l.reserve("op-1", { currency: "USD", upperMinor: "800" }, "idem-1");
    l.markDispatching("op-1", "prov-1");
    l.markSubmitted("op-1", "prov-1");
    l.reconcileCommitted("op-1", "800"); // committed 800
    l.reserve("op-2", { currency: "USD", upperMinor: "700" }, "idem-2"); // reserved 700
    // vector: cap 2000, committed 800, reserved 700 → 500 ok, 501 denied
    expect(l.canReserve("500")).toBe(true);
    expect(l.canReserve("501")).toBe(false);
    fail(() => l.reserve("op-3", { currency: "USD", upperMinor: "501" }, "idem-3"), "BUDGET_EXCEEDED");
    expect(() => l.reserve("op-3", { currency: "USD", upperMinor: "500" }, "idem-3")).not.toThrow();
  });
  it("idempotent retry returns same entry, never double-reserves", () => {
    const l = new BudgetLedger(join(tmp(), "l.json"));
    l.raiseCap("100", { id: "operator", kind: "human" });
    const a = l.reserve("op-1", { currency: "USD", upperMinor: "40" }, "idem-x");
    const b = l.reserve("op-2", { currency: "USD", upperMinor: "40" }, "idem-x");
    expect(b.operation).toBe("op-1");
    expect(l.totals().reserved).toBe(40n);
  });
  it("reservations and unknowns survive a restart (durable file)", () => {
    const path = join(tmp(), "l.json");
    const l = new BudgetLedger(path);
    l.raiseCap("1000", { id: "operator", kind: "human" });
    l.reserve("op-1", { currency: "USD", upperMinor: "300" }, "i1");
    l.markDispatching("op-1");
    l.markSubmitted("op-1", "p1");
    l.markUnknown("op-1"); // crash after send
    l.close(); // close before reopen — same-process double-open is denied by the writer lock
    const l2 = new BudgetLedger(path); // "restart"
    expect(l2.totals().reserved).toBe(300n);
    expect(l2.canReserve("701")).toBe(false); // unknown still holds
    fail(() => l2.markUnknown("op-1"), "DENIED"); // already UNKNOWN
    l2.reconcileCommitted("op-1", "300");
    expect(l2.totals().committed).toBe(300n);
  });
  it("S09 writer lock: live double-open denied, close re-enables, stale dead-pid reclaimed", () => {
    const path = join(tmp(), "l.json");
    const l = new BudgetLedger(path);
    l.raiseCap("2000", { id: "operator", kind: "human" });
    // a second writer on the same path while the first is live → DENIED (I07)
    fail(() => new BudgetLedger(path), "DENIED");
    // even read-mostly construction is exclusive — cap arithmetic must never
    // interleave across two in-memory doc copies
    l.close();
    const l2 = new BudgetLedger(path); // close re-enables
    l2.close();
    // stale lock with a dead pid is reclaimed automatically
    const { writeFileSync } = require("node:fs") as typeof import("node:fs");
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: 99999999, acquiredAt: new Date().toISOString() }));
    const l3 = new BudgetLedger(path); // dead pid 99999999 → reclaimed
    l3.close();
    // corrupted lock (partial write from constructor-time crash) is also reclaimable
    writeFileSync(`${path}.lock`, "{partial");
    const l4 = new BudgetLedger(path);
    l4.close();
  });

  it("overrun freezes spend; cap increase needs human; release needs proof", () => {
    const l = new BudgetLedger(join(tmp(), "l.json"));
    l.raiseCap("100", { id: "operator", kind: "human" });
    l.reserve("op-1", { currency: "USD", upperMinor: "100" }, "i1");
    l.markDispatching("op-1");
    l.markSubmitted("op-1", "p1");
    l.reconcileCommitted("op-1", "150"); // overrun
    expect(l.frozen).toBe(true);
    fail(() => l.reserve("op-2", { currency: "USD", upperMinor: "1" }, "i2"), "BUDGET_EXCEEDED");
    fail(() => l.raiseCap("1000", { id: "agent-1", kind: "agent" }), "DENIED");
    const l3 = new BudgetLedger(join(tmp(), "l3.json"));
    l3.raiseCap("100", { id: "operator", kind: "human" });
    l3.reserve("op-9", { currency: "USD", upperMinor: "50" }, "i9");
    fail(() => l3.release("op-9", "noproof"), "DENIED");
    expect(() => l3.release("op-9", H("e"))).not.toThrow();
    fail(() => l.reserve("op-x", { currency: "EUR", upperMinor: "1" }, "ix"), "BUDGET_EXCEEDED");
  });
});

describe("M13-T01 change-set planner", () => {
  const graph = nodeDeps({
    intent: [],
    "shot-01": ["intent"],
    "shot-02": ["intent"],
    "take-01": ["shot-01"],
    "cut-01": ["take-01", "shot-02"],
    "audio-01": [],
    "delivery-01": ["cut-01", "audio-01"],
  });
  const refs = (ids: string[]): Ref[] => ids.map((id) => ({ id, revision: H(id[0] ?? "x") }));
  const current = refs(["intent", "shot-01", "shot-02", "take-01", "cut-01", "audio-01", "delivery-01"]);

  it("positive: intent change touches expected nodes incl. delivery neighbour", () => {
    const { change, affected } = planChange({
      scope, id: "chg-1", base: H("h"),
      targets: [{ id: "intent", revision: H("i") }],
      graph, current, intent: "reword objective",
    });
    expect(affected).toEqual(["cut-01", "delivery-01", "intent", "shot-01", "shot-02", "take-01"].sort());
    expect(change.writes.map((w) => w.id).sort()).toEqual(affected);
    expect(change.reads.some((r) => r.id === "audio-01")).toBe(true); // unaffected dependency stays a read
    expect(change.base).toBe(H("h"));
  });
  it("negative: protected unchanged audio in the write path is rejected", () => {
    const { change } = planChange({
      scope, id: "chg-2", base: H("h"),
      targets: [{ id: "audio-01", revision: H("a") }],
      graph, current, intent: "swap soundtrack",
    });
    // targeting audio forces delivery into writes; protecting delivery must reject the plan
    fail(
      () =>
        planChange({
          scope, id: "chg-3", base: H("h"),
          targets: [{ id: "audio-01", revision: H("a") }],
          graph, current,
          protectedRefs: [{ id: "delivery-01", revision: H("d") }],
          intent: "swap soundtrack under protected delivery",
        }),
      "DENIED",
    );
    expect(change.writes.map((w) => w.id)).toContain("delivery-01");
  });
});

describe("M13-T02 integration guard", () => {
  const port = (view: { head: string; refs: Ref[] }): IntegrationPort & { log: string[] } => ({
    log: [],
    underLock: (fn) => fn(),
    read: () => view,
    appendDecision: (c: Change) => {
      return `head-after-${c.id}`;
    },
  });
  const change = (over: Partial<Change> = {}): Change => ({
    schema: "forge-motion/change@1", id: "chg-9", scope, base: H("h"),
    reads: [{ id: "audio-01", revision: H("a") }],
    writes: [{ id: "shot-01", revision: H("s") }],
    intent: "tighten shot", protected: [], ...over,
  });

  it("positive: authorized disjoint current change integrates", () => {
    const view = { head: H("h"), refs: [{ id: "audio-01", revision: H("a") }, { id: "shot-01", revision: H("s") }] };
    const head = integrateChange(port(view), change(), H("h"));
    expect(head).toBe("head-after-chg-9");
  });
  it("negative: stale base or moved read rejects — never merges", () => {
    const movedHead = { head: H("z"), refs: [{ id: "audio-01", revision: H("a") }, { id: "shot-01", revision: H("s") }] };
    fail(() => integrateChange(port(movedHead), change(), H("h")), "STALE_BASE");
    const movedRead = { head: H("h"), refs: [{ id: "audio-01", revision: H("b") }, { id: "shot-01", revision: H("s") }] };
    fail(() => integrateChange(port(movedRead), change(), H("h")), "STALE_BASE");
    const missingRead = { head: H("h"), refs: [{ id: "shot-01", revision: H("s") }] };
    fail(() => integrateChange(port(missingRead), change(), H("h")), "UNRESOLVED_REF");
  });
});

describe("M14-T01 durable local jobs", () => {
  const NOW = 1_700_000_000_000;
  it("positive: restart resumes known incomplete job (expired lease requeues)", () => {
    const dir = tmp();
    const book = new DurableJobBook(dir);
    book.enqueue("job-1", H("s"));
    const { token } = book.acquire("job-1", "worker-a", 60_000, NOW);
    book.advance("job-1", token, "running", NOW + 1);
    const book2 = new DurableJobBook(dir); // restart, after lease expiry
    const resumed = book2.resumeIncomplete(NOW + 120_000);
    expect(resumed.map((r) => r.id)).toEqual(["job-1"]);
    expect(resumed[0].state).toBe("queued");
    expect(resumed[0].transitions.map((t) => t.to)).toEqual(["leased", "running", "queued"]);
  });
  it("negative: illegal state edge and expired token deny promotion", () => {
    const dir = tmp();
    const book = new DurableJobBook(dir);
    book.enqueue("job-2", H("s"));
    const { token } = book.acquire("job-2", "worker-a", 1_000, NOW);
    fail(() => book.advance("job-2", token, "publishing", NOW + 1), "DENIED"); // leased→publishing illegal
    book.advance("job-2", token, "running", NOW + 1);
    book.advance("job-2", token, "verifying", NOW + 2);
    book.advance("job-2", token, "publishing", NOW + 3);
    fail(() => book.promote("job-2", "f".repeat(64), NOW + 3), "DENIED"); // foreign token
    fail(() => book.promote("job-2", token, NOW + 2_000), "DENIED"); // expired lease
    expect(() => book.promote("job-2", token, NOW + 999)).not.toThrow(); // live token ok
  });
  it("non-side-effect-free job cannot be blindly retried", async () => {
    const dir = tmp();
    const book = new DurableJobBook(dir);
    book.enqueue("job-3", H("s"));
    const { token } = book.acquire("job-3", "w", 60_000, NOW);
    book.advance("job-3", token, "running", NOW + 1);
    book.advance("job-3", token, "failed", NOW + 2);
    // mark non-retryable by rewriting record as external-side-effect job
    const path = join(dir, "job-3.json");
    const rec = JSON.parse((await import("node:fs")).readFileSync(path, "utf8"));
    rec.retryable = false;
    (await import("node:fs")).writeFileSync(path, JSON.stringify(rec));
    fail(() => book.requeue("job-3", NOW + 3), "DENIED");
  });
});

describe("M16-T01 brief and alternatives", () => {
  const ISSUER = H("b");
  const NOW_ISO = "2026-12-01T12:00:00Z";
  const grant = (over: Partial<Grant> = {}): Grant => ({
    principal: "operator", scope, actions: ["approve"], expires_at: "2027-01-01T00:00:00Z", authority_receipt: ISSUER, ...over,
  });
  const policy = (grants: Grant[]): Policy => ({
    schema: "forge-motion/policy@1", id: "policy-01", scope, autonomy: "A2",
    quality: 8, speed: 5, economy: 5, currency: "USD", cap_minor: "0", grants, required_gates: [],
  });

  it("positive: natural-language brief resolves to usable approved contract", () => {
    const alts = proposeAlternatives("wg", [
      { concept: "Workshop flythrough", rationale: "product-in-context, lowest risk", cost_band: "low", risk: "low" },
      { concept: "Foundry metaphor", rationale: "strong brand story, heavier CGI", cost_band: "high", risk: "medium" },
    ]);
    expect(alts.map((a) => a.id)).toEqual(["wg-alt-1", "wg-alt-2"]);
    const v = buildIntent({
      id: "intent-wg", scope,
      objective: "36s hybrid ad: Warpgogol turns briefs into verified production",
      locked_requirements: ["36s runtime", "1080p30", "hybrid live+motion"],
      claims: ["Forge verifies every render"],
    });
    expect(v.approvable).toBe(true);
    const approved = approveIntent(v, policy([grant()]), { id: "operator", kind: "human" }, scope, NOW_ISO);
    expect(approved.locked_requirements).toContain("36s runtime");
  });
  it("negative: unsupported commercial claim flagged and blocks approval", () => {
    expect(classifyClaim("increases sales by 40%").class).toBe("unsupported");
    expect(classifyClaim("#1 video platform").class).toBe("unsupported");
    expect(classifyClaim("guaranteed results").class).toBe("unsupported");
    expect(classifyClaim("cures editing headaches").class).toBe("prohibited");
    expect(classifyClaim("beautiful motion design").class).toBe("puffery");
    const v = buildIntent({
      id: "intent-bad", scope, objective: "ad",
      claims: ["increases sales by 40%", "beautiful motion design"],
    });
    expect(v.approvable).toBe(false);
    fail(() => approveIntent(v, policy([grant()]), { id: "operator", kind: "human" }, scope, NOW_ISO), "DENIED");
    // resolved by moving the claim to exclusions
    const fixed = buildIntent({
      id: "intent-good", scope, objective: "ad",
      claims: ["beautiful motion design"], exclusions: ["no quantified sales claims"],
    });
    expect(fixed.approvable).toBe(true);
  });
});
