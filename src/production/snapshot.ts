/*
<MODULE_CONTRACT>
<purpose>snapshot — M10-T02 — immutable execution snapshots and invalidation within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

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
import type { Hash, Id, Ref, Snapshot } from "../domain/records.js";

export type { Snapshot };

const refKey = (r: Ref): string => `${r.id}${r.revision}`;

/** Normalize unordered sets deterministically before canonical hashing. */
export function normalizedSnapshot(s: Snapshot): Snapshot {
  return {
    ...s,
    inputs: [...s.inputs].sort((a, b) => refKey(a).localeCompare(refKey(b))),
    source_hashes: [...s.source_hashes].sort(),
    dependencies: [...s.dependencies].sort(),
  };
}

export function snapshotHash(s: Snapshot): Hash {
  return sha256Hex(canonicalJson(normalizedSnapshot(s)));
}

/** Promotion gate: the recorded snapshot hash must equal the recomputed hash
 *  of the snapshot being promoted, and the node must not be marked stale. */
export function assertPromotable(node: Id, recordedHash: Hash, candidate: Snapshot, stale: ReadonlyArray<Id>): void {
  if (stale.includes(node)) throw new MotionError("STALE_BASE", `node ${node} is stale — re-snapshot before promote`);
  const actual = snapshotHash(candidate);
  if (actual !== recordedHash)
    throw new MotionError("STALE_BASE", `snapshot digest ${recordedHash} does not match recomputed ${actual} — promote refused`);
}

/** Compute the invalidation set for changed inputs and drop their cached
 *  entries; unaffected cache entries are kept. */
export function invalidate(
  nodes: ReadonlyMap<Id, ReadonlyArray<Id>>,
  cache: ReadonlyMap<Id, Hash>,
  changed: ReadonlyArray<Id>,
): { stale: Id[]; retained: Map<Id, Hash> } {
  const stale = staleSet(nodes, changed);
  const retained = new Map<Id, Hash>();
  for (const [id, h] of cache) if (!stale.includes(id)) retained.set(id, h);
  return { stale, retained };
}
