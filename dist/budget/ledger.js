/** M15-T01 — budget ledger.
 * Integer minor units only, BigInt math, single currency. An atomic file
 * transaction reads cap + committed + unresolved reserves and appends a
 * reservation only when cap >= committed + reserved + quote upper bound —
 * parallel oversubscription is impossible by construction. Reservations
 * and unknowns survive restarts (durable ledger file, atomic rewrite);
 * an unknown outcome retains its reserve forever — no blind retry, no
 * fake refund. Actual overrun is recorded and freezes all further spend;
 * cap increase requires a human actor.
 */
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, closeSync, unlinkSync, writeSync, fsyncSync } from "node:fs";
import { dirname, join } from "node:path";
import { MotionError } from "../errors.js";
const writeAtomic = (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = join(dirname(path), `.ledger-${process.pid}`);
    const fd = openSync(tmp, "w", 0o600);
    try {
        writeSync(fd, data);
        fsyncSync(fd);
    }
    finally {
        closeSync(fd);
    }
    renameSync(tmp, path);
};
/** Held lock paths for this process — one exit hook reclaims all. */
const heldLocks = new Set();
let exitHookArmed = false;
function armExitHook() {
    if (exitHookArmed)
        return;
    exitHookArmed = true;
    process.on("exit", () => {
        for (const p of heldLocks) {
            try {
                unlinkSync(p);
            }
            catch {
                /* best-effort — a crashed process leaves reclaim to the next opener */
            }
        }
    });
}
export class BudgetLedger {
    path;
    doc; // definitely assigned via loadOrCreate() in constructor
    lockPath;
    closed = false;
    constructor(path) {
        this.path = path;
        // I07 money invariant: exactly one authoritative writer may hold a ledger
        // (S09 — aggregate must never exceed cap). Cross-process exclusion is an
        // atomic create-exclusive lockfile; contention fails closed. A lock whose
        // recorded pid is dead is reclaimed automatically; a lock held by a live
        // process (or by this same process — in-process double-open is a bug)
        // denies with a visible remediation path.
        this.lockPath = `${path}.lock`;
        this.acquireLock();
        try {
            this.loadOrCreate();
        }
        catch (e) {
            this.releaseLock();
            throw e;
        }
    }
    loadOrCreate() {
        if (existsSync(this.path)) {
            this.doc = JSON.parse(readFileSync(this.path, "utf8"));
            if (this.doc.schema !== "forge-motion/budget-ledger@1")
                throw new MotionError("INVALID_SCHEMA", `ledger ${this.path} is not a forge-motion/budget-ledger@1 document`);
        }
        else {
            this.doc = { schema: "forge-motion/budget-ledger@1", currency: "USD", cap_minor: "0", frozen: false, entries: [] };
            this.persist();
        }
    }
    acquireLock() {
        armExitHook();
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const fd = openSync(this.lockPath, "wx", 0o600); // atomic create-exclusive — the cross-process mutex
                try {
                    writeSync(fd, JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }));
                    fsyncSync(fd);
                }
                finally {
                    closeSync(fd);
                }
                heldLocks.add(this.lockPath);
                return;
            }
            catch (e) {
                if (e.code !== "EEXIST")
                    throw new MotionError("IO_FAILED", `ledger lock acquisition failed: ${String(e)}`, { retryable: false });
                if (attempt === 0 && this.reclaimDeadLock())
                    continue;
                throw new MotionError("DENIED", `ledger ${this.path} locked by a live writer — exactly one authoritative writer may hold a budget ledger (I07/S09). If the holder crashed, remove ${this.lockPath} after verifying the process is dead.`, { retryable: false });
            }
        }
    }
    /** Reclaim only when the recorded holder is provably dead (or the lock is a
     *  partial write from a constructor-time crash). A live pid — including this
     *  same process double-opening — is never reclaimed. */
    reclaimDeadLock() {
        let holderPid = null;
        try {
            const parsed = JSON.parse(readFileSync(this.lockPath, "utf8"));
            holderPid = typeof parsed.pid === "number" ? parsed.pid : null;
        }
        catch {
            holderPid = null; // unparsable partial write — creator crashed before use
        }
        if (holderPid !== null) {
            try {
                process.kill(holderPid, 0);
                return false; // alive — never reclaim (pid-reuse residual documented in the audit)
            }
            catch {
                /* dead — fall through to reclaim */
            }
        }
        try {
            unlinkSync(this.lockPath);
            return true;
        }
        catch {
            return false;
        }
    }
    releaseLock() {
        heldLocks.delete(this.lockPath);
        try {
            unlinkSync(this.lockPath);
        }
        catch {
            /* already gone — release is idempotent */
        }
    }
    /** Release the single-writer lock. After close() the instance must not be
     *  mutated — a reopen creates a fresh instance (the restart pattern). */
    close() {
        if (this.closed)
            return;
        this.closed = true;
        this.releaseLock();
    }
    assertOpen() {
        if (this.closed)
            throw new MotionError("DENIED", "ledger instance closed — reopen the path for a fresh writer session", { retryable: false });
    }
    persist() {
        this.assertOpen();
        writeAtomic(this.path, JSON.stringify(this.doc));
    }
    get currency() {
        return this.doc.currency;
    }
    get frozen() {
        return this.doc.frozen;
    }
    /** Non-terminal entries — RESERVED/DISPATCHING/SUBMITTED/UNKNOWN — that
     *  must reconcile before a release gate can pass. */
    pendingEntries() {
        return this.doc.entries.filter((e) => e.state !== "COMMITTED" && e.state !== "RELEASED" && e.state !== "CANCELLED");
    }
    totals() {
        let committed = 0n;
        let reserved = 0n;
        for (const e of this.doc.entries) {
            const v = BigInt(e.actual_minor ?? e.reserve_minor);
            if (e.state === "COMMITTED")
                committed += v;
            else if (e.state !== "RELEASED" && e.state !== "CANCELLED")
                reserved += BigInt(e.reserve_minor);
        }
        return { cap: BigInt(this.doc.cap_minor), committed, reserved };
    }
    /** Oracle can_reserve: cap >= committed + reserved + request. */
    canReserve(requestMinor) {
        const t = this.totals();
        return t.cap >= t.committed + t.reserved + BigInt(requestMinor);
    }
    /** Cap increase requires a human — agents can only lower the cap. */
    raiseCap(newCap, actor) {
        const next = BigInt(newCap);
        if (next > BigInt(this.doc.cap_minor) && actor.kind !== "human")
            throw new MotionError("DENIED", `cap increase to ${newCap} requires a human actor`);
        this.doc.cap_minor = newCap;
        this.persist();
    }
    /** Atomic check+reserve. Same idempotency_key returns the existing
     *  entry — a retried call never double-reserves. */
    reserve(operation, quote, idempotencyKey) {
        const existing = this.doc.entries.find((e) => e.idempotency_key === idempotencyKey);
        if (existing)
            return existing;
        if (quote.currency !== this.doc.currency)
            throw new MotionError("BUDGET_EXCEEDED", `quote currency ${quote.currency} != ledger ${this.doc.currency}`);
        if (this.doc.frozen)
            throw new MotionError("BUDGET_EXCEEDED", `ledger frozen by an overrun — spending blocked`);
        if (this.doc.entries.some((e) => e.operation === operation))
            throw new MotionError("INVALID_SCHEMA", `operation ${operation} already reserved`);
        if (!this.canReserve(quote.upperMinor))
            throw new MotionError("BUDGET_EXCEEDED", `cap ${this.doc.cap_minor} insufficient for reserve ${quote.upperMinor}`);
        const entry = {
            operation, reserve_minor: quote.upperMinor, actual_minor: null,
            state: "RESERVED", idempotency_key: idempotencyKey, provider_id: null,
        };
        this.doc.entries.push(entry);
        this.persist();
        return entry;
    }
    entry(operation) {
        const e = this.doc.entries.find((x) => x.operation === operation);
        if (!e)
            throw new MotionError("UNRESOLVED_REF", `operation ${operation} has no ledger entry`);
        return e;
    }
    markDispatching(operation, providerId) {
        const e = this.entry(operation);
        if (e.state !== "RESERVED")
            throw new MotionError("DENIED", `operation ${operation} in state ${e.state}, not RESERVED`);
        e.state = "DISPATCHING";
        if (providerId)
            e.provider_id = providerId;
        this.persist();
    }
    markSubmitted(operation, providerId) {
        const e = this.entry(operation);
        if (e.state !== "DISPATCHING")
            throw new MotionError("DENIED", `operation ${operation} in state ${e.state}, not DISPATCHING`);
        e.state = "SUBMITTED";
        e.provider_id = providerId;
        this.persist();
    }
    /** Failure after transmission is uncertain — the reserve stays held. */
    markUnknown(operation) {
        const e = this.entry(operation);
        if (e.state !== "DISPATCHING" && e.state !== "SUBMITTED")
            throw new MotionError("DENIED", `operation ${operation} in state ${e.state} cannot become UNKNOWN`);
        e.state = "UNKNOWN";
        this.persist();
    }
    /** Reconcile to a proven actual; overrun freezes the ledger. */
    reconcileCommitted(operation, actualMinor) {
        const e = this.entry(operation);
        if (e.state !== "SUBMITTED" && e.state !== "UNKNOWN" && e.state !== "DISPATCHING")
            throw new MotionError("DENIED", `operation ${operation} in state ${e.state} cannot commit`);
        e.actual_minor = actualMinor;
        e.state = "COMMITTED";
        const t = this.totals();
        if (t.committed > t.cap)
            this.doc.frozen = true; // overrun recorded, spending frozen
        this.persist();
    }
    /** Provider proved the operation never executed — release is legitimate
     *  only on evidence, never as a fake refund. */
    release(operation, evidence) {
        if (!evidence || evidence.length !== 64)
            throw new MotionError("DENIED", `release of ${operation} requires provider proof hash`);
        const e = this.entry(operation);
        if (e.state === "COMMITTED")
            throw new MotionError("DENIED", `committed ${operation} cannot be released`);
        e.state = "RELEASED";
        this.persist();
    }
    /** M15-T03 — crash-after-send recovery run at restart: a DISPATCHING
     *  entry may or may not have reached the provider → UNKNOWN (held).
     *  RESERVED never dispatched → stays RESERVED. SUBMITTED stays
     *  SUBMITTED (provider must answer reconcile). No blind retry. */
    recover() {
        const held = [];
        for (const e of this.doc.entries)
            if (e.state === "DISPATCHING") {
                e.state = "UNKNOWN";
                held.push(e);
            }
            else if (e.state === "UNKNOWN")
                held.push(e);
        if (held.length)
            this.persist();
        return held;
    }
    /** Reconcile an UNKNOWN via the provider adapter: provider truth moves it
     *  to SUCCEEDED (commit actual), FAILED/never-seen (release with proof),
     *  or stays UNKNOWN (still held — never force-released). */
    reconcileWith(operation, adapter, operationRecord) {
        const e = this.entry(operation);
        if (e.state !== "UNKNOWN" && e.state !== "SUBMITTED")
            throw new MotionError("DENIED", `operation ${operation} in state ${e.state} does not reconcile`);
        return adapter.reconcile(operationRecord).then((r) => {
            if (r.ok && r.value.state === "SUCCEEDED" && r.value.actual_minor != null)
                this.reconcileCommitted(operation, r.value.actual_minor);
            // FAILED/other states stay as-is; release() still requires proof
            return r;
        });
    }
    /** Manual adjustment — owner authority only, with a recorded reason. */
    manualAdjust(operation, actualMinor, actor, reason) {
        if (actor.kind !== "human")
            throw new MotionError("DENIED", `manual adjustment of ${operation} requires a human actor`);
        if (!reason.trim())
            throw new MotionError("INVALID_SCHEMA", "manual adjustment requires a recorded reason");
        const e = this.entry(operation);
        e.actual_minor = actualMinor;
        e.state = "COMMITTED";
        const t = this.totals();
        if (t.committed > t.cap)
            this.doc.frozen = true;
        this.persist();
    }
}
