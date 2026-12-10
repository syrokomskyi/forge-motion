/*
<MODULE_CONTRACT>
<purpose>M14-T01 — durable local jobs. Job records live in a durable directory outside the worktree: each job is one document with snapshot, attempts, lease token and transition history, rewritten atomically</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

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
import type { Hash, Id } from "../domain/records.js";

export type JobState = "queued" | "leased" | "running" | "verifying" | "publishing" | "done" | "failed" | "cancelled";

const EDGES: Record<JobState, JobState[]> = {
  queued: ["leased", "cancelled"],
  leased: ["running", "queued", "cancelled"],
  running: ["verifying", "failed", "cancelled"],
  verifying: ["publishing", "failed", "cancelled"],
  publishing: ["done", "failed"],
  done: [],
  failed: ["queued"], // retry only via explicit requeue check
  cancelled: [],
};

export interface JobRecord {
  schema: "forge-motion/job@1";
  id: Id;
  snapshot: Hash;
  state: JobState;
  attempt: number;
  lease: { token: Hash; owner: string; expires_at_ms: number } | null;
  transitions: Array<{ from: JobState; to: JobState; at_ms: number }>;
  retryable: boolean; // side-effect-free only
}

const writeAtomic = (path: string, data: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.job-${process.pid}-${randomBytes(4).toString("hex")}`);
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
};

export class DurableJobBook {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private path(id: Id): string {
    return join(this.dir, `${id}.json`);
  }
  private load(id: Id): JobRecord {
    const p = this.path(id);
    if (!existsSync(p)) throw new MotionError("UNRESOLVED_REF", `job ${id} unknown`);
    return JSON.parse(readFileSync(p, "utf8")) as JobRecord;
  }
  private store(rec: JobRecord): void {
    writeAtomic(this.path(rec.id), JSON.stringify(rec));
  }

  enqueue(id: Id, snapshot: Hash): JobRecord {
    if (existsSync(this.path(id))) throw new MotionError("INVALID_SCHEMA", `job ${id} already enqueued`);
    const rec: JobRecord = {
      schema: "forge-motion/job@1", id, snapshot, state: "queued",
      attempt: 0, lease: null, transitions: [], retryable: true,
    };
    this.store(rec);
    return rec;
  }

  /** Lease a queued job to a worker; expired leases are reclaimable. */
  acquire(id: Id, owner: string, ttlMs: number, nowMs: number): { token: Hash } {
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

  private transition(rec: JobRecord, to: JobState, nowMs: number): void {
    if (!EDGES[rec.state].includes(to))
      throw new MotionError("DENIED", `illegal transition ${rec.state} → ${to} for job ${rec.id}`);
    rec.transitions.push({ from: rec.state, to, at_ms: nowMs });
    rec.state = to;
  }

  /** Check the live lease token: expired or foreign tokens deny. */
  private requireToken(rec: JobRecord, token: Hash, nowMs: number): void {
    if (!rec.lease || rec.lease.token !== token)
      throw new MotionError("DENIED", `job ${rec.id} token does not match the live lease`);
    if (rec.lease.expires_at_ms <= nowMs)
      throw new MotionError("DENIED", `job ${rec.id} lease expired at ${rec.lease.expires_at_ms}`);
  }

  advance(id: Id, token: Hash, to: JobState, nowMs: number): void {
    const rec = this.load(id);
    this.requireToken(rec, token, nowMs);
    this.transition(rec, to, nowMs);
    if (to === "failed" || to === "cancelled") rec.lease = null;
    this.store(rec);
  }

  heartbeat(id: Id, token: Hash, ttlMs: number, nowMs: number): void {
    const rec = this.load(id);
    this.requireToken(rec, token, nowMs);
    rec.lease!.expires_at_ms = nowMs + ttlMs;
    this.store(rec);
  }

  /** Promotion happens only under the live token from `verifying`. */
  promote(id: Id, token: Hash, nowMs: number): void {
    const rec = this.load(id);
    this.requireToken(rec, token, nowMs);
    this.transition(rec, "done", nowMs);
    rec.lease = null;
    this.store(rec);
  }

  /** Requeue a failed job — only when its side effects were declared free. */
  requeue(id: Id, nowMs: number): void {
    const rec = this.load(id);
    if (rec.state !== "failed") throw new MotionError("DENIED", `job ${id} in state ${rec.state}, not failed`);
    if (!rec.retryable) throw new MotionError("DENIED", `job ${id} is not side-effect-free — no blind retry`);
    this.transition(rec, "queued", nowMs);
    this.store(rec);
  }

  /** Restart recovery: jobs known incomplete (not done/failed/cancelled or
   *  mid-flight) are resumed — an expired lease requeues for a new worker. */
  resumeIncomplete(nowMs: number): JobRecord[] {
    if (!existsSync(this.dir)) return [];
    const out: JobRecord[] = [];
    for (const f of readdirSync(this.dir).filter((x) => x.endsWith(".json"))) {
      const rec = JSON.parse(readFileSync(join(this.dir, f), "utf8")) as JobRecord;
      if (rec.state === "done" || rec.state === "cancelled" || rec.state === "queued") continue;
      if (rec.state === "failed") continue;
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
