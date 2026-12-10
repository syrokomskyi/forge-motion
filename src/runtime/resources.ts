/*
<MODULE_CONTRACT>
<purpose>resources — M14-T02 — resource bounds and cancellation within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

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
import type { Id } from "../domain/records.js";

export interface ResourceLimits {
  maxConcurrent: number;
  maxStageBytes?: bigint;
}

interface Owned {
  job: Id;
  controller: AbortController;
  stageDir: string;
  children: Set<number>; // owned pids
}

export class ResourceGovernor {
  private owned = new Map<Id, Owned>();
  private slots = 0;

  constructor(private stagingRoot: string, private limits: ResourceLimits) {}

  /** Acquire a concurrency slot + owned cancellation context. */
  begin(job: Id, stageRel: string): { signal: AbortSignal; stageDir: string } {
    if (this.slots >= this.limits.maxConcurrent)
      throw new MotionError("DENIED", `resource limit: ${this.limits.maxConcurrent} concurrent jobs`);
    if (this.owned.has(job)) throw new MotionError("INVALID_SCHEMA", `job ${job} already begun`);
    const stageDir = containedPath(this.stagingRoot, join("jobs", stageRel));
    this.slots += 1;
    const controller = new AbortController();
    this.owned.set(job, { job, controller, stageDir, children: new Set() });
    return { signal: controller.signal, stageDir };
  }

  /** Register an owned child pid — cancellation targets only this set. */
  track(job: Id, pid: number): void {
    const o = this.owned.get(job);
    if (!o) throw new MotionError("UNRESOLVED_REF", `job ${job} not begun`);
    o.children.add(pid);
  }

  untrack(job: Id, pid: number): void {
    this.owned.get(job)?.children.delete(pid);
  }

  /** Cancel the job's owned processes and clean ONLY its stage dir. A
   *  cancelled job is removed from the owned set — a late worker holding a
   *  stale reference can no longer resolve its stage for publish. */
  cancel(job: Id): void {
    const o = this.owned.get(job);
    if (!o) return; // already finished/cancelled — nothing to kill
    o.controller.abort();
    this.owned.delete(job);
    this.slots -= 1;
    if (existsSync(o.stageDir)) rmSync(o.stageDir, { recursive: true, force: true });
  }

  finish(job: Id): void {
    const o = this.owned.get(job);
    if (!o) throw new MotionError("UNRESOLVED_REF", `job ${job} not begun`);
    this.owned.delete(job);
    this.slots -= 1;
  }

  /** Publishing check: only a live, uncancelled job may publish. */
  canPublish(job: Id): boolean {
    const o = this.owned.get(job);
    return !!o && !o.controller.signal.aborted;
  }

  get active(): number {
    return this.slots;
  }
}
