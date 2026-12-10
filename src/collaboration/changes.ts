/*
<MODULE_CONTRACT>
<purpose>changes — m13 — change-set planner and integration guard within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M13 — change-set planner and integration guard.
 * planChange resolves the read/write ref sets for an intended edit,
 * including timing/audio/continuity neighbours via graph closure, plus
 * protected constraints, and binds the current accepted head as base.
 * integrateChange re-reads head and affected refs under the integration
 * lock and rejects a stale base or a changed read — never last-writer-wins.
 */
import { MotionError } from "../errors.js";
import { staleSet, type NodeDeps } from "../production/graph.js";
import type { Assignment, Change, Hash, Id, Ref, Release, Review, Scope } from "../domain/records.js";

/** Decision records the integration boundary can append — a Change, a
 *  bound Review, an Assignment or a Release. */
export type Decision = Change | Review | Assignment | Release;

const refEq = (a: Ref, b: Ref): boolean => a.id === b.id && a.revision === b.revision;

/** Records that must appear in the read set whenever a target is touched:
 *  timing neighbours (cut/clips), audio mix, transitions, delivery,
 *  reviews — the blueprint's explicit edge set. */
export interface ChangePlan {
  change: Change;
  affected: Id[];
}

export function planChange(input: {
  scope: Scope;
  id: Id;
  base: Hash; // current accepted head at plan time
  targets: ReadonlyArray<Ref>; // refs the author intends to change
  graph: NodeDeps; // production dependency edges
  current: ReadonlyArray<Ref>; // current refs for all graph nodes
  protectedRefs?: ReadonlyArray<Ref>;
  intent: string;
  /** when true, protected refs may land in the write set — authorization is
   *  then the caller's gate (approve grant), recorded on change.protected.
   *  default false: planning a protected write is refused outright. */
  allowProtected?: boolean;
}): ChangePlan {
  const targetIds = [...new Set(input.targets.map((t) => t.id))];
  const affected = staleSet(input.graph, targetIds); // changed + transitive dependents
  const currentById = new Map(input.current.map((r) => [r.id, r]));
  const writes: Ref[] = affected.map((id) => {
    const r = currentById.get(id);
    if (!r) throw new MotionError("UNRESOLVED_REF", `affected node ${id} has no current ref`);
    return r;
  });
  if (!input.allowProtected)
    for (const p of input.protectedRefs ?? [])
      if (writes.some((w) => w.id === p.id))
        throw new MotionError("DENIED", `change touches protected ref ${p.id} — authorization required first`);
  // reads = targets + every direct dependency of an affected node outside the write set
  const reads = new Map<Id, Ref>();
  for (const t of input.targets) reads.set(t.id, t);
  for (const id of affected)
    for (const dep of input.graph.get(id) ?? [])
      if (!affected.includes(dep)) {
        const r = currentById.get(dep);
        if (r) reads.set(dep, r);
      }
  return {
    affected,
    change: {
      schema: "forge-motion/change@1",
      id: input.id,
      scope: input.scope,
      base: input.base,
      reads: [...reads.values()],
      writes,
      intent: input.intent,
      protected: input.protectedRefs ?? [],
    },
  };
}

/** Current state as the integrator sees it under the lock. */
export interface HeadView {
  head: Hash;
  refs: ReadonlyArray<Ref>; // current accepted refs
}

export interface IntegrationPort {
  /** Runs fn under the native integration lock (Core transaction). */
  underLock<T>(fn: () => T): T;
  read(): HeadView;
  appendDecision(decision: Decision): Hash; // returns new head
}

/** M13-T02 — integration guard. Expected read revisions and write base are
 *  compared against the CURRENT head inside the lock; any drift rejects.
 *  Rebase means a new plan + new verification — never an automatic merge. */
export function integrateChange(port: IntegrationPort, change: Change, expectedBase: Hash): Hash {
  return port.underLock(() => {
    const view = port.read();
    if (view.head !== expectedBase || change.base !== view.head)
      throw new MotionError("STALE_BASE", `change ${change.id} base ${change.base.slice(0, 12)}… != accepted head ${view.head.slice(0, 12)}… — rebase and reverify`);
    const current = new Map(view.refs.map((r) => [r.id, r]));
    for (const r of change.reads) {
      const cur = current.get(r.id);
      if (!cur) throw new MotionError("UNRESOLVED_REF", `read ref ${r.id} no longer resolves at head`);
      if (!refEq(cur, r))
        throw new MotionError("STALE_BASE", `read ${r.id} moved to ${cur.revision.slice(0, 12)}… since plan — reject, do not merge`);
    }
    return port.appendDecision(change);
  });
}
