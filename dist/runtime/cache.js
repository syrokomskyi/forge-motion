import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export class SnapshotCache {
    dir;
    store;
    constructor(dir, store) {
        this.dir = dir;
        this.store = store;
        mkdirSync(dir, { recursive: true });
    }
    path(snapshot) {
        return join(this.dir, `${snapshot}.json`);
    }
    put(entry) {
        writeFileSync(this.path(entry.snapshot), JSON.stringify(entry));
    }
    /** A hit needs: entry exists, bytes rehash exactly, authorization matches
     *  the caller's current grant, and every dependency digest the entry
     *  recorded still matches the caller's current dependency set. Anything
     *  else is a miss — including tampered or stale entries, which drop. */
    lookup(snapshot, currentAuthorization, currentDependencies) {
        const p = this.path(snapshot);
        if (!existsSync(p))
            return null;
        let entry;
        try {
            entry = JSON.parse(readFileSync(p, "utf8"));
        }
        catch {
            return null; // unreadable entry — treated as absent, not served
        }
        if (entry.authorization !== currentAuthorization)
            return null;
        const depSet = new Set(entry.dependencies);
        if (depSet.size !== currentDependencies.length || !currentDependencies.every((d) => depSet.has(d)))
            return null;
        if (!this.store.has(entry.artifact.hash))
            return null;
        try {
            this.store.read(entry.artifact); // exact rehash inside read
        }
        catch {
            // tampered or truncated — drop the entry so callers recompute
            this.drop(snapshot);
            return null;
        }
        return entry;
    }
    drop(snapshot) {
        const p = this.path(snapshot);
        if (existsSync(p))
            writeFileSync(p, JSON.stringify({ schema: "forge-motion/cache-entry@1", tombstone: true }));
    }
}
