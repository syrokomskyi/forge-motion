/** M14-T01 — durable local jobs.
 * Job records live in a durable directory outside the worktree: each job is
 * one document with snapshot, attempts, lease token and transition history,
 * rewritten atomically (tmp+fsync+rename). A restart resumes known
 * incomplete jobs; promotion requires the live lease token — an expired or
 * foreign token denies, and illegal state edges deny outright.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, closeSync, writeSync, fsyncSync } from "node:fs";
import { dirname, join } from "node:path";
import { MotionError } from "../errors.js";
const EDGES = {
    queued: ["leased", "cancelled"],
    leased: ["running", "queued", "cancelled"],
    running: ["verifying", "failed", "cancelled"],
    verifying: ["publishing", "failed", "cancelled"],
    publishing: ["done", "failed"],
    done: [],
    failed: ["queued"], // retry only via explicit requeue check
    cancelled: [],
};
const writeAtomic = (path, data) => {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = join(dirname(path), `.job-${process.pid}-${randomBytes(4).toString("hex")}`);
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
export class DurableJobBook {
    dir;
    constructor(dir) {
        this.dir = dir;
        mkdirSync(dir, { recursive: true });
    }
    path(id) {
        return join(this.dir, `${id}.json`);
    }
    load(id) {
        const p = this.path(id);
        if (!existsSync(p))
            throw new MotionError("UNRESOLVED_REF", `job ${id} unknown`);
        return JSON.parse(readFileSync(p, "utf8"));
    }
    store(rec) {
        writeAtomic(this.path(rec.id), JSON.stringify(rec));
    }
    enqueue(id, snapshot) {
        if (existsSync(this.path(id)))
            throw new MotionError("INVALID_SCHEMA", `job ${id} already enqueued`);
        const rec = {
            schema: "forge-motion/job@1", id, snapshot, state: "queued",
            attempt: 0, lease: null, transitions: [], retryable: true,
        };
        this.store(rec);
        return rec;
    }
    /** Lease a queued job to a worker; expired leases are reclaimable. */
    acquire(id, owner, ttlMs, nowMs) {
        const rec = this.load(id);
        if (rec.state === "leased" || rec.state === "running" || rec.state === "verifying" || rec.state === "publishing") {
            if (rec.lease && rec.lease.expires_at_ms > nowMs)
                throw new MotionError("DENIED", `job ${id} leased to ${rec.lease.owner} until ${rec.lease.expires_at_ms}`);
            // expired lease — reclaim into queued first
            rec.transitions.push({ from: rec.state, to: "queued", at_ms: nowMs });
            rec.state = "queued";
            rec.lease = null;
        }
        this.transition(rec, "leased", nowMs);
        rec.attempt += 1;
        const token = randomBytes(32).toString("hex");
        rec.lease = { token, owner, expires_at_ms: nowMs + ttlMs };
        this.store(rec);
        return { token };
    }
    transition(rec, to, nowMs) {
        if (!EDGES[rec.state].includes(to))
            throw new MotionError("DENIED", `illegal transition ${rec.state} → ${to} for job ${rec.id}`);
        rec.transitions.push({ from: rec.state, to, at_ms: nowMs });
        rec.state = to;
    }
    /** Check the live lease token: expired or foreign tokens deny. */
    requireToken(rec, token, nowMs) {
        if (!rec.lease || rec.lease.token !== token)
            throw new MotionError("DENIED", `job ${rec.id} token does not match the live lease`);
        if (rec.lease.expires_at_ms <= nowMs)
            throw new MotionError("DENIED", `job ${rec.id} lease expired at ${rec.lease.expires_at_ms}`);
    }
    advance(id, token, to, nowMs) {
        const rec = this.load(id);
        this.requireToken(rec, token, nowMs);
        this.transition(rec, to, nowMs);
        if (to === "failed" || to === "cancelled")
            rec.lease = null;
        this.store(rec);
    }
    heartbeat(id, token, ttlMs, nowMs) {
        const rec = this.load(id);
        this.requireToken(rec, token, nowMs);
        rec.lease.expires_at_ms = nowMs + ttlMs;
        this.store(rec);
    }
    /** Promotion happens only under the live token from `verifying`. */
    promote(id, token, nowMs) {
        const rec = this.load(id);
        this.requireToken(rec, token, nowMs);
        this.transition(rec, "done", nowMs);
        rec.lease = null;
        this.store(rec);
    }
    /** Requeue a failed job — only when its side effects were declared free. */
    requeue(id, nowMs) {
        const rec = this.load(id);
        if (rec.state !== "failed")
            throw new MotionError("DENIED", `job ${id} in state ${rec.state}, not failed`);
        if (!rec.retryable)
            throw new MotionError("DENIED", `job ${id} is not side-effect-free — no blind retry`);
        this.transition(rec, "queued", nowMs);
        this.store(rec);
    }
    /** Restart recovery: jobs known incomplete (not done/failed/cancelled or
     *  mid-flight) are resumed — an expired lease requeues for a new worker. */
    resumeIncomplete(nowMs) {
        if (!existsSync(this.dir))
            return [];
        const out = [];
        for (const f of readdirSync(this.dir).filter((x) => x.endsWith(".json"))) {
            const rec = JSON.parse(readFileSync(join(this.dir, f), "utf8"));
            if (rec.state === "done" || rec.state === "cancelled" || rec.state === "queued")
                continue;
            if (rec.state === "failed")
                continue;
            if (rec.lease && rec.lease.expires_at_ms <= nowMs) {
                rec.transitions.push({ from: rec.state, to: "queued", at_ms: nowMs });
                rec.state = "queued";
                rec.lease = null;
                this.store(rec);
                out.push(rec);
                continue;
            }
            out.push(rec); // still leased — report as in-flight, do not steal
        }
        return out;
    }
}
