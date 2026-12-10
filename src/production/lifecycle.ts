/*
<MODULE_CONTRACT>
<purpose>M10-T03 — production lifecycle and locks through native state within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M10-T03 — production lifecycle and locks through native state.
 * development → review → accepted → locked → released; a rejected review
 * returns the subject to development and the rejected take stays history.
 * Once locked, subject/snapshot/policy digests are bound: the only mutation
 * path is a scoped Change whose base equals the bound head — approved intent
 * changes never bypass it (no lock bypass, no borrowed approvals).
 */
import { MotionError } from "../errors.js";
import type { Actor } from "../authority/authorize.js";
import { checkApproval, requireAction } from "../authority/authorize.js";
import { revisionOf } from "../repository/hash.js";
import type { Change, Hash, Policy, Ref, Review, Scope } from "../domain/records.js";

export type LifecycleState = "development" | "review" | "accepted" | "locked" | "released";

export interface LifecycleContext {
  scope: Scope;
  policy: Policy;
  trustedReceipts: ReadonlyArray<string>;
  now: string; // trusted clock
}

export class ProductionLifecycle {
  private state_: LifecycleState = "development";
  private bound: { subject: Hash; snapshot: Hash; policy: Hash } | null = null;
  private head_: Hash;
  readonly rejectedTakes: Hash[] = [];

  constructor(
    private ctx: LifecycleContext,
    initial: { subject: Hash; snapshot: Hash; policy: Hash },
  ) {
    this.bound = { ...initial };
    this.head_ = initial.snapshot;
  }

  get state(): LifecycleState {
    return this.state_;
  }
  get head(): Hash {
    return this.head_;
  }
  get binding(): { subject: Hash; snapshot: Hash; policy: Hash } | null {
    return this.bound;
  }

  /** development → review: the assembled cut is submitted for evaluation. */
  submitForReview(snapshot: Hash): void {
    if (this.state_ !== "development")
      throw new MotionError("DENIED", `cannot submit for review from state ${this.state_}`);
    this.bound = { ...this.bound!, snapshot };
    this.state_ = "review";
  }

  /** review → accepted: requires a current, trusted, creative accept for the
   *  bound subject+snapshot+policy and an actor holding approve in scope. */
  acceptCut(review: Review, actor: Actor): void {
    if (this.state_ !== "review") throw new MotionError("DENIED", `accept requires state review, got ${this.state_}`);
    if (review.kind !== "creative")
      throw new MotionError("DENIED", `accept requires a creative review, got ${review.kind}`);
    if (review.decision === "reject") {
      this.rejectedTakes.push(review.subject);
      this.state_ = "development";
      throw new MotionError("GATE_FAILED", `review ${review.id} rejected the take — returned to development`);
    }
    requireAction(this.ctx.policy, actor, this.ctx.scope, "approve", this.ctx.now);
    checkApproval(review, this.bound!, this.ctx.trustedReceipts);
    this.state_ = "accepted";
    this.head_ = review.snapshot;
  }

  /** review → development on request-change / technical reject. */
  recordRejection(review: Review): void {
    if (review.decision !== "accept") {
      this.rejectedTakes.push(review.subject);
      this.state_ = "development";
    }
  }

  /** accepted → locked: bind exact subject+snapshot+policy; nothing mutates
   *  afterwards except a scoped Change on the bound base. */
  lock(): void {
    if (this.state_ !== "accepted") throw new MotionError("DENIED", `lock requires accepted state, got ${this.state_}`);
    this.state_ = "locked";
  }

  /** The only mutation path once accepted/locked: a scoped Change whose base
   *  equals the current head. A stale base is rejected, never merged. The
   *  actor needs write in scope; writes must stay inside the declared set. */
  applyChange(change: Change, actor: Actor, declaredWrites: ReadonlyArray<Ref>): void {
    if (this.state_ !== "locked" && this.state_ !== "accepted")
      throw new MotionError("DENIED", `change application requires accepted/locked state, got ${this.state_}`);
    if (change.base !== this.head_)
      throw new MotionError("STALE_BASE", `change ${change.id} base ${change.base.slice(0, 12)}… != head ${this.head_.slice(0, 12)}… — rebase and reverify`);
    requireAction(this.ctx.policy, actor, this.ctx.scope, "write", this.ctx.now);
    const inScope = (r: Ref) => declaredWrites.some((w) => w.id === r.id);
    for (const w of change.writes)
      if (!inScope(w))
        throw new MotionError("DENIED", `change ${change.id} writes ${w.id} outside the declared write set — escalation`);
    this.head_ = revisionOf(change); // new head is the change record digest
    this.state_ = "development"; // changed intent requires a fresh verification round
  }

  /** Direct write attempt — the lock-bypass path that must always deny. */
  directWrite(_ref: Ref): never {
    if (this.state_ === "locked" || this.state_ === "accepted")
      throw new MotionError("DENIED", `state ${this.state_} is locked — writes require a scoped Change on base ${this.head_.slice(0, 12)}…`);
    throw new MotionError("DENIED", "writes go through the repository integration path, not direct mutation");
  }

  /** locked → released: only via the caller's gate-verified path. */
  markReleased(): void {
    if (this.state_ !== "locked") throw new MotionError("DENIED", `release requires locked state, got ${this.state_}`);
    this.state_ = "released";
  }
}
