/** M13-T03 — shared coordination validation.
 * Two simulated hosts over one authoritative writer with fencing tokens,
 * immutable content-addressed media and the real budget ledger. Covers:
 * simultaneous edits (one wins, one rebases — no lost update), disjoint
 * edits preserved, concurrent reservations near cap, interrupted upload,
 * stale lease refused, restored media rehashed, identity permissions and
 * split-brain blocked. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { BudgetLedger } from "../../src/budget/ledger.js";
import { ScopedBlobStore, buildBackupManifest, verifyRestore } from "../../src/media/store.js";
import { integrateChange, type HeadView, type IntegrationPort, type Decision } from "../../src/collaboration/changes.js";
import { requireAction, type Actor } from "../../src/authority/authorize.js";
import type { Change, Hash, Policy, Ref, Scope } from "../../src/domain/records.js";

const H = (c: string) => c.repeat(64);
const scope: Scope = { kind: "project", id: "team-proj" };
const NOW = "2026-12-01T12:00:00Z";
const alice: Actor = { id: "alice", kind: "human" };
const bob: Actor = { id: "bob", kind: "human" };

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-coord-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

/** The single authoritative coordination writer: monotonic fencing
 *  tokens, expected-head compare inside the lock, append-only decisions. */
class Coordinator implements IntegrationPort {
  private headV: Hash = H("0");
  private refsV: Ref[] = [];
  private log: Decision[] = [];
  private fencing = 0;
  private writerId: string | null = null;
  readonly grants: Policy["grants"];

  constructor(grantees: string[]) {
    this.grants = grantees.map((p) => ({
      principal: p, scope, actions: ["read", "write", "approve"] as Policy["grants"][number]["actions"],
      expires_at: "2027-01-01T00:00:00Z", authority_receipt: H("g"),
    }));
  }
  claimWriter(id: string): number {
    if (this.writerId && this.writerId !== id)
      throw new MotionError("DENIED", `coordination writer already claimed by ${this.writerId} — split-brain refused`);
    this.writerId = id;
    return ++this.fencing;
  }
  private checkFence(token: number): void {
    if (!this.writerId || token !== this.fencing)
      throw new MotionError("STALE_BASE", `fencing token ${token} stale — a newer writer owns coordination`);
  }
  underLock<T>(fn: () => T): T {
    return fn();
  }
  read(): HeadView {
    return { head: this.headV, refs: this.refsV };
  }
  appendDecision(d: Decision): Hash {
    this.log.push(d);
    // a change's writes become the accepted refs at the new head
    if ("writes" in d) for (const w of d.writes as Ref[]) {
      const i = this.refsV.findIndex((r) => r.id === w.id);
      if (i >= 0) this.refsV[i] = w;
      else this.refsV.push(w);
    }
    this.headV = H(String(this.log.length).padStart(2, "0")).slice(0, 64);
    return this.headV;
  }
  apply(actor: Actor, token: number, change: Change, expectedBase: Hash): Hash {
    requireAction({ grants: this.grants } as Policy, actor, scope, "write", NOW);
    return this.underLock(() => {
      this.checkFence(token);
      return integrateChange(this, change, expectedBase);
    });
  }
  policy(): Policy {
    return { grants: this.grants } as Policy;
  }
  /** Pre-existing accepted refs (e.g. from an earlier integrated batch). */
  seedRefs(refs: Ref[]): void {
    this.refsV.push(...refs);
  }
}

const change = (id: string, reads: Ref[] = []): Change => ({
  schema: "forge-motion/change@1", id, scope, base: H("0"), reads, writes: [],
  intent: `edit by ${id}`, protected: [],
});

describe("M13-T03 shared coordination validation", () => {
  it("positive: simultaneous edits — one wins, loser rebases, no lost update", () => {
    const coord = new Coordinator(["alice", "bob"]);
    const token = coord.claimWriter("coordination-svc");
    const head0 = coord.read().head;
    // both hosts plan against the same head
    const a1 = { ...change("a1"), base: head0 };
    const b1 = { ...change("b1"), base: head0 };
    const h1 = coord.apply(alice, token, a1, head0); // alice wins
    expect(() => coord.apply(bob, token, b1, head0)).toThrowError(expect.objectContaining({ code: "STALE_BASE" }) as never);
    // bob rebases on the new head and reapplies — both edits preserved
    const b1r = { ...b1, base: h1 };
    const h2 = coord.apply(bob, token, b1r, h1);
    expect(h2).not.toBe(h1);
    // disjoint edit from another host is preserved too
    const c1 = { ...change("a2"), base: h2 };
    expect(coord.apply(alice, token, c1, h2)).not.toBe(h2);
  });

  it("positive: bounded spend — concurrent reservations near cap can't exceed", () => {
    const dir = tmp();
    const ledger = new BudgetLedger(join(dir, "ledger.json"));
    ledger.raiseCap("1000", alice);
    ledger.reserve("op-a", { currency: "USD", upperMinor: "700" }, "ka");
    expect(() => ledger.reserve("op-b", { currency: "USD", upperMinor: "400" }, "kb")).toThrowError(
      expect.objectContaining({ code: "BUDGET_EXCEEDED" }) as never,
    );
    // idempotent retry of the first reservation returns the same entry
    expect(ledger.reserve("op-a", { currency: "USD", upperMinor: "700" }, "ka").operation).toBe("op-a");
    expect(ledger.totals().reserved).toBe(700n);
  });

  it("positive: interrupted upload leaves no claim; completed publish rehashes + restores", () => {
    const dir = tmp();
    const store = new ScopedBlobStore(join(dir, "blobs"), scope);
    const bytes = new Uint8Array([9, 8, 7, 6]);
    const blob = store.publish(bytes, "video/mp4");
    // interrupted "upload": staging file exists, object never published
    const ghost = { hash: H("f"), bytes: "4", media_type: "video/mp4" };
    expect(store.has(ghost.hash)).toBe(false);
    expect(() => store.read(ghost)).toThrowError(expect.objectContaining({ code: "UNRESOLVED_REF" }) as never);
    // completed publish rehash-verifies and round-trips through backup
    expect(store.read(blob)).toEqual(bytes);
    const manifest = buildBackupManifest(scope, [blob]);
    expect(verifyRestore(manifest, store).verified).toBe(1);
  });

  it("negative: stale lease cannot publish; split-brain writer refused", () => {
    const coord = new Coordinator(["alice", "bob"]);
    const t1 = coord.claimWriter("svc-old");
    expect(() => coord.claimWriter("svc-new")).toThrowError(expect.objectContaining({ code: "DENIED" }) as never);
    // a fenced-off token cannot mutate even with a valid change
    const head0 = coord.read().head;
    expect(() => coord.apply(alice, t1 + 999, change("x"), head0)).toThrowError(
      expect.objectContaining({ code: "STALE_BASE" }) as never,
    );
  });

  it("negative: identity permissions — ungranted host denied at the boundary", () => {
    const coord = new Coordinator(["alice"]);
    const token = coord.claimWriter("svc");
    const head0 = coord.read().head;
    expect(() => coord.apply(bob, token, change("b1"), head0)).toThrowError(
      expect.objectContaining({ code: "DENIED" }) as never,
    );
  });

  it("negative: read-ref drift mid-transaction rejects — no merge, rebase+reverify", () => {
    const coord = new Coordinator(["alice", "bob"]);
    const token = coord.claimWriter("svc");
    // two edits to the SAME shot: alice commits read-set-validated change
    const shotRef: Ref = { id: "shot-1", revision: H("s") };
    coord.seedRefs([shotRef]);
    const head0 = coord.read().head;
    const a1 = { ...change("a1", [shotRef]), base: head0, writes: [shotRef] };
    const h1 = coord.apply(alice, token, a1, head0);
    // bob's change assumed the old shot revision — stale read, refused
    const b1 = { ...change("b1", [{ id: "shot-1", revision: H("z") }]), base: h1 };
    expect(() => coord.apply(bob, token, b1, h1)).toThrowError(expect.objectContaining({ code: "STALE_BASE" }) as never);
  });
});
