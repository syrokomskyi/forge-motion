/** M14-T02 — resource bounds and cancellation.
 * A governor bounds concurrency and tracked resources; every dispatched
 * process belongs to a job's owned set. Cancellation aborts only that
 * job's signal and cleans only that job's stage directory — a late worker
 * cannot publish because its lease is dead before cleanup completes.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MotionError } from "../errors.js";
import { containedPath } from "../media/store.js";
export class ResourceGovernor {
    stagingRoot;
    limits;
    owned = new Map();
    slots = 0;
    constructor(stagingRoot, limits) {
        this.stagingRoot = stagingRoot;
        this.limits = limits;
    }
    /** Acquire a concurrency slot + owned cancellation context. */
    begin(job, stageRel) {
        if (this.slots >= this.limits.maxConcurrent)
            throw new MotionError("DENIED", `resource limit: ${this.limits.maxConcurrent} concurrent jobs`);
        if (this.owned.has(job))
            throw new MotionError("INVALID_SCHEMA", `job ${job} already begun`);
        const stageDir = containedPath(this.stagingRoot, join("jobs", stageRel));
        this.slots += 1;
        const controller = new AbortController();
        this.owned.set(job, { job, controller, stageDir, children: new Set() });
        return { signal: controller.signal, stageDir };
    }
    /** Register an owned child pid — cancellation targets only this set. */
    track(job, pid) {
        const o = this.owned.get(job);
        if (!o)
            throw new MotionError("UNRESOLVED_REF", `job ${job} not begun`);
        o.children.add(pid);
    }
    untrack(job, pid) {
        this.owned.get(job)?.children.delete(pid);
    }
    /** Cancel the job's owned processes and clean ONLY its stage dir. A
     *  cancelled job is removed from the owned set — a late worker holding a
     *  stale reference can no longer resolve its stage for publish. */
    cancel(job) {
        const o = this.owned.get(job);
        if (!o)
            return; // already finished/cancelled — nothing to kill
        o.controller.abort();
        this.owned.delete(job);
        this.slots -= 1;
        if (existsSync(o.stageDir))
            rmSync(o.stageDir, { recursive: true, force: true });
    }
    finish(job) {
        const o = this.owned.get(job);
        if (!o)
            throw new MotionError("UNRESOLVED_REF", `job ${job} not begun`);
        this.owned.delete(job);
        this.slots -= 1;
    }
    /** Publishing check: only a live, uncancelled job may publish. */
    canPublish(job) {
        const o = this.owned.get(job);
        return !!o && !o.controller.signal.aborted;
    }
    get active() {
        return this.slots;
    }
}
