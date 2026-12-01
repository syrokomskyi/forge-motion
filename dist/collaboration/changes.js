/** M13 — change-set planner and integration guard.
 * planChange resolves the read/write ref sets for an intended edit,
 * including timing/audio/continuity neighbours via graph closure, plus
 * protected constraints, and binds the current accepted head as base.
 * integrateChange re-reads head and affected refs under the integration
 * lock and rejects a stale base or a changed read — never last-writer-wins.
 */
import { MotionError } from "../errors.js";
import { staleSet } from "../production/graph.js";
const refEq = (a, b) => a.id === b.id && a.revision === b.revision;
export function planChange(input) {
    const targetIds = [...new Set(input.targets.map((t) => t.id))];
    const affected = staleSet(input.graph, targetIds); // changed + transitive dependents
    const currentById = new Map(input.current.map((r) => [r.id, r]));
    const writes = affected.map((id) => {
        const r = currentById.get(id);
        if (!r)
            throw new MotionError("UNRESOLVED_REF", `affected node ${id} has no current ref`);
        return r;
    });
    if (!input.allowProtected)
        for (const p of input.protectedRefs ?? [])
            if (writes.some((w) => w.id === p.id))
                throw new MotionError("DENIED", `change touches protected ref ${p.id} — authorization required first`);
    // reads = targets + every direct dependency of an affected node outside the write set
    const reads = new Map();
    for (const t of input.targets)
        reads.set(t.id, t);
    for (const id of affected)
        for (const dep of input.graph.get(id) ?? [])
            if (!affected.includes(dep)) {
                const r = currentById.get(dep);
                if (r)
                    reads.set(dep, r);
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
/** M13-T02 — integration guard. Expected read revisions and write base are
 *  compared against the CURRENT head inside the lock; any drift rejects.
 *  Rebase means a new plan + new verification — never an automatic merge. */
export function integrateChange(port, change, expectedBase) {
    return port.underLock(() => {
        const view = port.read();
        if (view.head !== expectedBase || change.base !== view.head)
            throw new MotionError("STALE_BASE", `change ${change.id} base ${change.base.slice(0, 12)}… != accepted head ${view.head.slice(0, 12)}… — rebase and reverify`);
        const current = new Map(view.refs.map((r) => [r.id, r]));
        for (const r of change.reads) {
            const cur = current.get(r.id);
            if (!cur)
                throw new MotionError("UNRESOLVED_REF", `read ref ${r.id} no longer resolves at head`);
            if (!refEq(cur, r))
                throw new MotionError("STALE_BASE", `read ${r.id} moved to ${cur.revision.slice(0, 12)}… since plan — reject, do not merge`);
        }
        return port.appendDecision(change);
    });
}
