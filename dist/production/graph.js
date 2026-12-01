/** M10-T01 — production graph compiler.
 * Deterministic topological order over versioned job nodes: Kahn's algorithm
 * with a min-heap ready queue (smallest ID first — matches the reference
 * oracle exactly). Duplicate nodes/dependency entries, missing edges and
 * cycles are hard errors; there is no implicit ordering.
 */
import { MotionError } from "../errors.js";
/** Normalize {id:[deps]} | JobNode-ish records into a dep map. */
export function nodeDeps(input) {
    const out = new Map();
    const entries = Array.isArray(input)
        ? input.map((n) => [n.id, n.depends_on])
        : Object.entries(input);
    for (const [id, deps] of entries) {
        if (out.has(id))
            throw new MotionError("INVALID_SCHEMA", `duplicate node ${id}`);
        if (new Set(deps).size !== deps.length)
            throw new MotionError("INVALID_SCHEMA", `duplicate dependency entry in node ${id}`);
        out.set(id, [...deps]);
    }
    return out;
}
/** Binary min-heap over IDs (lexicographic — oracle heapq semantics). */
class MinHeap {
    h = [];
    get size() {
        return this.h.length;
    }
    push(x) {
        const h = this.h;
        h.push(x);
        let i = h.length - 1;
        while (i > 0) {
            const p = (i - 1) >> 1;
            if (h[p] <= x)
                break;
            h[i] = h[p];
            i = p;
        }
        h[i] = x;
    }
    pop() {
        const h = this.h;
        const top = h[0];
        const last = h.pop();
        if (h.length) {
            let i = 0;
            for (;;) {
                let c = 2 * i + 1;
                if (c + 1 < h.length && h[c + 1] < h[c])
                    c++;
                if (c >= h.length || h[c] >= last)
                    break;
                h[i] = h[c];
                i = c;
            }
            h[i] = last;
        }
        return top;
    }
}
/** Compile versioned refs + execution dependencies into an acyclic graph. */
export function compileGraph(input) {
    const nodes = input instanceof Map
        ? input
        : nodeDeps(input);
    const deg = new Map();
    const dependents = new Map();
    for (const id of nodes.keys())
        dependents.set(id, []);
    for (const [id, deps] of nodes) {
        deg.set(id, deps.length);
        for (const dep of deps) {
            if (!nodes.has(dep))
                throw new MotionError("UNRESOLVED_REF", `node ${id} depends on missing node ${dep}`);
            dependents.get(dep).push(id);
        }
    }
    const ready = new MinHeap();
    for (const [id, d] of deg)
        if (d === 0)
            ready.push(id);
    const order = [];
    while (ready.size) {
        const x = ready.pop();
        order.push(x);
        for (const k of dependents.get(x)) {
            const d = deg.get(k) - 1;
            deg.set(k, d);
            if (d === 0)
                ready.push(k);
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
export function staleSet(input, changed) {
    const { dependents, nodes } = compileGraph(input);
    const out = new Set();
    for (const c of changed) {
        if (!nodes.has(c))
            throw new MotionError("UNRESOLVED_REF", `changed node ${c} absent from graph`);
        out.add(c);
    }
    const pending = [...out];
    while (pending.length) {
        for (const k of dependents.get(pending.pop())) {
            if (!out.has(k)) {
                out.add(k);
                pending.push(k);
            }
        }
    }
    return [...out].sort();
}
