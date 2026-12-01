/** M10-T03 — production lifecycle and locks through native state.
 * development → review → accepted → locked → released; a rejected review
 * returns the subject to development and the rejected take stays history.
 * Once locked, subject/snapshot/policy digests are bound: the only mutation
 * path is a scoped Change whose base equals the bound head — approved intent
 * changes never bypass it (no lock bypass, no borrowed approvals).
 */
import { MotionError } from "../errors.js";
import { checkApproval, requireAction } from "../authority/authorize.js";
import { revisionOf } from "../repository/hash.js";
export class ProductionLifecycle {
    ctx;
    state_ = "development";
    bound = null;
    head_;
    rejectedTakes = [];
    constructor(ctx, initial) {
        this.ctx = ctx;
        this.bound = { ...initial };
        this.head_ = initial.snapshot;
    }
    get state() {
        return this.state_;
    }
    get head() {
        return this.head_;
    }
    get binding() {
        return this.bound;
    }
    /** development → review: the assembled cut is submitted for evaluation. */
    submitForReview(snapshot) {
        if (this.state_ !== "development")
            throw new MotionError("DENIED", `cannot submit for review from state ${this.state_}`);
        this.bound = { ...this.bound, snapshot };
        this.state_ = "review";
    }
    /** review → accepted: requires a current, trusted, creative accept for the
     *  bound subject+snapshot+policy and an actor holding approve in scope. */
    acceptCut(review, actor) {
        if (this.state_ !== "review")
            throw new MotionError("DENIED", `accept requires state review, got ${this.state_}`);
        if (review.kind !== "creative")
            throw new MotionError("DENIED", `accept requires a creative review, got ${review.kind}`);
        if (review.decision === "reject") {
            this.rejectedTakes.push(review.subject);
            this.state_ = "development";
            throw new MotionError("GATE_FAILED", `review ${review.id} rejected the take — returned to development`);
        }
        requireAction(this.ctx.policy, actor, this.ctx.scope, "approve", this.ctx.now);
        checkApproval(review, this.bound, this.ctx.trustedReceipts);
        this.state_ = "accepted";
        this.head_ = review.snapshot;
    }
    /** review → development on request-change / technical reject. */
    recordRejection(review) {
        if (review.decision !== "accept") {
            this.rejectedTakes.push(review.subject);
            this.state_ = "development";
        }
    }
    /** accepted → locked: bind exact subject+snapshot+policy; nothing mutates
     *  afterwards except a scoped Change on the bound base. */
    lock() {
        if (this.state_ !== "accepted")
            throw new MotionError("DENIED", `lock requires accepted state, got ${this.state_}`);
        this.state_ = "locked";
    }
    /** The only mutation path once accepted/locked: a scoped Change whose base
     *  equals the current head. A stale base is rejected, never merged. The
     *  actor needs write in scope; writes must stay inside the declared set. */
    applyChange(change, actor, declaredWrites) {
        if (this.state_ !== "locked" && this.state_ !== "accepted")
            throw new MotionError("DENIED", `change application requires accepted/locked state, got ${this.state_}`);
        if (change.base !== this.head_)
            throw new MotionError("STALE_BASE", `change ${change.id} base ${change.base.slice(0, 12)}… != head ${this.head_.slice(0, 12)}… — rebase and reverify`);
        requireAction(this.ctx.policy, actor, this.ctx.scope, "write", this.ctx.now);
        const inScope = (r) => declaredWrites.some((w) => w.id === r.id);
        for (const w of change.writes)
            if (!inScope(w))
                throw new MotionError("DENIED", `change ${change.id} writes ${w.id} outside the declared write set — escalation`);
        this.head_ = revisionOf(change); // new head is the change record digest
        this.state_ = "development"; // changed intent requires a fresh verification round
    }
    /** Direct write attempt — the lock-bypass path that must always deny. */
    directWrite(_ref) {
        if (this.state_ === "locked" || this.state_ === "accepted")
            throw new MotionError("DENIED", `state ${this.state_} is locked — writes require a scoped Change on base ${this.head_.slice(0, 12)}…`);
        throw new MotionError("DENIED", "writes go through the repository integration path, not direct mutation");
    }
    /** locked → released: only via the caller's gate-verified path. */
    markReleased() {
        if (this.state_ !== "locked")
            throw new MotionError("DENIED", `release requires locked state, got ${this.state_}`);
        this.state_ = "released";
    }
}
