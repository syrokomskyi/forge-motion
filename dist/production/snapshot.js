/** M10-T02 — immutable execution snapshots and invalidation.
 * A snapshot binds exact input refs, raw source hashes, adapter id/version and
 * tool digest, environment/lock digest, normalized options, profile and
 * dependency artifact hashes. Its canonical hash is the cache key; unordered
 * sets (inputs, source_hashes, dependencies) are sorted before hashing while
 * ordered arrays keep their sequence. A node may promote only when its stored
 * snapshot hash equals the recomputed hash — a stale snapshot cannot promote.
 */
import { MotionError } from "../errors.js";
import { canonicalJson, sha256Hex } from "../repository/hash.js";
import { staleSet } from "./graph.js";
const refKey = (r) => `${r.id}${r.revision}`;
/** Normalize unordered sets deterministically before canonical hashing. */
export function normalizedSnapshot(s) {
    return {
        ...s,
        inputs: [...s.inputs].sort((a, b) => refKey(a).localeCompare(refKey(b))),
        source_hashes: [...s.source_hashes].sort(),
        dependencies: [...s.dependencies].sort(),
    };
}
export function snapshotHash(s) {
    return sha256Hex(canonicalJson(normalizedSnapshot(s)));
}
/** Promotion gate: the recorded snapshot hash must equal the recomputed hash
 *  of the snapshot being promoted, and the node must not be marked stale. */
export function assertPromotable(node, recordedHash, candidate, stale) {
    if (stale.includes(node))
        throw new MotionError("STALE_BASE", `node ${node} is stale — re-snapshot before promote`);
    const actual = snapshotHash(candidate);
    if (actual !== recordedHash)
        throw new MotionError("STALE_BASE", `snapshot digest ${recordedHash} does not match recomputed ${actual} — promote refused`);
}
/** Compute the invalidation set for changed inputs and drop their cached
 *  entries; unaffected cache entries are kept. */
export function invalidate(nodes, cache, changed) {
    const stale = staleSet(nodes, changed);
    const retained = new Map();
    for (const [id, h] of cache)
        if (!stale.includes(id))
            retained.set(id, h);
    return { stale, retained };
}
