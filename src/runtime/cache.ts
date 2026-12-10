/*
<MODULE_CONTRACT>
<purpose>M14-T03 — snapshot cache and recovery within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M14-T03 — snapshot cache and recovery.
 * Cache key is the exact snapshot digest; a hit requires byte verification
 * (rehash via the scoped store), matching current authorization and all
 * dependency digests — never artistic acceptance. Stale dependencies miss
 * and are recomputed; tampered entries miss and are dropped. Pending
 * external operations reconcile through the budget ledger — a cache hit
 * never closes an outstanding spend.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScopedBlobStore } from "../media/store.js";
import type { Blob, Hash } from "../domain/records.js";

export interface CacheEntry {
  schema: "forge-motion/cache-entry@1";
  snapshot: Hash;
  artifact: Blob;
  authorization: Hash; // the grant digest that allowed the original render
  dependencies: ReadonlyArray<Hash>; // artifact digests this result consumed
}

export class SnapshotCache {
  constructor(private dir: string, private store: ScopedBlobStore) {
    mkdirSync(dir, { recursive: true });
  }

  private path(snapshot: Hash): string {
    return join(this.dir, `${snapshot}.json`);
  }

  put(entry: CacheEntry): void {
    writeFileSync(this.path(entry.snapshot), JSON.stringify(entry));
  }

  /** A hit needs: entry exists, bytes rehash exactly, authorization matches
   *  the caller's current grant, and every dependency digest the entry
   *  recorded still matches the caller's current dependency set. Anything
   *  else is a miss — including tampered or stale entries, which drop. */
  lookup(snapshot: Hash, currentAuthorization: Hash, currentDependencies: ReadonlyArray<Hash>): CacheEntry | null {
    const p = this.path(snapshot);
    if (!existsSync(p)) return null;
    let entry: CacheEntry;
    try {
      entry = JSON.parse(readFileSync(p, "utf8")) as CacheEntry;
    } catch {
      return null; // unreadable entry — treated as absent, not served
    }
    if (entry.authorization !== currentAuthorization) return null;
    const depSet = new Set(entry.dependencies);
    if (depSet.size !== currentDependencies.length || !currentDependencies.every((d) => depSet.has(d))) return null;
    if (!this.store.has(entry.artifact.hash)) return null;
    try {
      this.store.read(entry.artifact); // exact rehash inside read
    } catch {
      // tampered or truncated — drop the entry so callers recompute
      this.drop(snapshot);
      return null;
    }
    return entry;
  }

  drop(snapshot: Hash): void {
    const p = this.path(snapshot);
    if (existsSync(p)) writeFileSync(p, JSON.stringify({ schema: "forge-motion/cache-entry@1", tombstone: true }));
  }
}
