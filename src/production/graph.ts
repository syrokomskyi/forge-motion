/*
<MODULE_CONTRACT>
<purpose>M10-T01 — production graph compiler within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M10-T01 — production graph compiler.
 * Deterministic topological order over versioned job nodes: Kahn's algorithm
 * with a min-heap ready queue (smallest ID first — matches the reference
 * oracle exactly). Duplicate nodes/dependency entries, missing edges and
 * cycles are hard errors; there is no implicit ordering.
 */
import { MotionError } from "../errors.js";
import type { Id } from "../domain/records.js";

export type NodeDeps = ReadonlyMap<Id, ReadonlyArray<Id>>;

/** Normalize {id:[deps]} | JobNode-ish records into a dep map. */
export function nodeDeps(input: Record<Id, ReadonlyArray<Id>> | ReadonlyArray<{ id: Id; depends_on: ReadonlyArray<Id> }>): NodeDeps {
  const out = new Map<Id, Id[]>();
  const entries: Array<[Id, ReadonlyArray<Id>]> = Array.isArray(input)
    ? input.map((n) => [n.id, n.depends_on] as [Id, ReadonlyArray<Id>])
    : Object.entries(input);
  for (const [id, deps] of entries) {
    if (out.has(id)) throw new MotionError("INVALID_SCHEMA", `duplicate node ${id}`);
    if (new Set(deps).size !== deps.length) throw new MotionError("INVALID_SCHEMA", `duplicate dependency entry in node ${id}`);
    out.set(id, [...deps]);
  }
  return out;
}

/** Binary min-heap over IDs (lexicographic — oracle heapq semantics). */
class MinHeap {
  private h: Id[] = [];
  get size(): number {
    return this.h.length;
  }
  push(x: Id): void {
    const h = this.h;
    h.push(x);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p] <= x) break;
      h[i] = h[p];
      i = p;
    }
    h[i] = x;
  }
  pop(): Id {
    const h = this.h;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c + 1 < h.length && h[c + 1] < h[c]) c++;
        if (c >= h.length || h[c] >= last) break;
        h[i] = h[c];
        i = c;
      }
      h[i] = last;
    }
    return top;
  }
}

export interface CompiledGraph {
  order: Id[];
  nodes: NodeDeps;
  dependents: Map<Id, Id[]>;
}

/** Compile versioned refs + execution dependencies into an acyclic graph. */
export function compileGraph(
  input: NodeDeps | Record<Id, ReadonlyArray<Id>> | ReadonlyArray<{ id: Id; depends_on: ReadonlyArray<Id> }>,
): CompiledGraph {
  const nodes =
    input instanceof Map
      ? input
      : nodeDeps(input as Record<Id, ReadonlyArray<Id>> | ReadonlyArray<{ id: Id; depends_on: ReadonlyArray<Id> }>);
  const deg = new Map<Id, number>();
  const dependents = new Map<Id, Id[]>();
  for (const id of nodes.keys()) dependents.set(id, []);
  for (const [id, deps] of nodes) {
    deg.set(id, deps.length);
    for (const dep of deps) {
      if (!nodes.has(dep)) throw new MotionError("UNRESOLVED_REF", `node ${id} depends on missing node ${dep}`);
      dependents.get(dep)!.push(id);
    }
  }
  const ready = new MinHeap();
  for (const [id, d] of deg) if (d === 0) ready.push(id);
  const order: Id[] = [];
  while (ready.size) {
    const x = ready.pop();
    order.push(x);
    for (const k of dependents.get(x)!) {
      const d = deg.get(k)! - 1;
      deg.set(k, d);
      if (d === 0) ready.push(k);
    }
  }
  if (order.length !== nodes.size) {
    const remaining = [...nodes.keys()].filter((id) => !order.includes(id));
    throw new MotionError("CYCLE", `dependency cycle involving ${remaining.sort().join(", ")}`);
  }
  return { order, nodes, dependents };
}

/** M10-T02 invalidation — changed nodes plus all transitive dependents,
 * sorted. Changed ⊆ nodes is required. O(V+E). */
export function staleSet(input: NodeDeps | ReadonlyMap<Id, ReadonlyArray<Id>>, changed: ReadonlyArray<Id>): Id[] {
  const { dependents, nodes } = compileGraph(input);
  const out = new Set<Id>();
  for (const c of changed) {
    if (!nodes.has(c)) throw new MotionError("UNRESOLVED_REF", `changed node ${c} absent from graph`);
    out.add(c);
  }
  const pending = [...out];
  while (pending.length) {
    for (const k of dependents.get(pending.pop()!)!) {
      if (!out.has(k)) {
        out.add(k);
        pending.push(k);
      }
    }
  }
  return [...out].sort();
}
