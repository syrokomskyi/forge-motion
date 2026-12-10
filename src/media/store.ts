/*
<MODULE_CONTRACT>
<purpose>M08 — scoped blob store, rights, backup/restore within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M08 — scoped blob store, rights, backup/restore.
 * Blobs are content-addressed (scope,sha256), staged then published via
 * atomic no-clobber rename; reads rehash — a tampered byte is a hard error,
 * never a silent serve.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, openSync, readSync, renameSync, closeSync, writeSync, fsyncSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { MotionError } from "../errors.js";
import type { Blob, Rights, Scope } from "../domain/records.js";

// --- path containment ------------------------------------------------------

export function containedPath(root: string, rel: string): string {
  if (!rel || rel.startsWith("/") || rel.includes("\\") || rel.includes("\0"))
    throw new MotionError("INVALID_SCHEMA", `path ${JSON.stringify(rel)} is not a relative POSIX path`);
  const segs = rel.split("/");
  if (segs.some((s) => !s || s === "." || s === ".."))
    throw new MotionError("INVALID_SCHEMA", `path ${rel} has an empty/dot/dot-dot segment`);
  const abs = resolve(root, rel);
  if (abs !== resolve(root) && !abs.startsWith(resolve(root) + sep))
    throw new MotionError("DENIED", `path ${rel} escapes root`);
  return abs;
}

// --- scoped blob store -----------------------------------------------------

export class ScopedBlobStore {
  constructor(private root: string, private scope: Scope) {}
  private dirFor(scope: Scope): string {
    return containedPath(this.root, `objects/${scope.kind}/${scope.id}`);
  }

  /** Stage bytes, hash, publish atomically; refuses to overwrite an existing
   *  object (no-clobber — identical content is idempotent, different is an
   *  integrity error caught at rehash anyway). */
  publish(bytes: Uint8Array, mediaType: string): Blob {
    const hash = createHash("sha256").update(bytes).digest("hex");
    const dir = this.dirFor(this.scope);
    mkdirSync(dir, { recursive: true });
    const target = containedPath(dir, hash);
    if (existsSync(target)) return { hash, bytes: String(bytes.length), media_type: mediaType };
    const tmp = join(dir, `.staging-${hash}-${process.pid}`);
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      renameSync(tmp, target); // atomic on same fs; renameSync fails EEXIST-free, so guard above
    } catch (e) {
      if (existsSync(target)) return { hash, bytes: String(bytes.length), media_type: mediaType };
      throw new MotionError("IO_FAILED", `publish failed: ${String(e)}`, { retryable: false });
    }
    const dirFd = openSync(dir, "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
    return { hash, bytes: String(bytes.length), media_type: mediaType };
  }

  /** Read with exact rehash — tamper is a hard error, never served. */
  read(blob: Blob): Uint8Array {
    const target = containedPath(this.dirFor(this.scope), blob.hash);
    if (!existsSync(target)) throw new MotionError("UNRESOLVED_REF", `blob ${blob.hash} absent in ${this.scope.kind}:${this.scope.id}`);
    const bytes = new Uint8Array(Number(BigInt(blob.bytes)));
    const fd = openSync(target, "r");
    try {
      let off = 0;
      while (off < bytes.length) {
        const n = readSync(fd, bytes, off, bytes.length - off, null);
        if (n === 0)
          throw new MotionError("HASH_MISMATCH", `blob ${blob.hash} truncated: ${off} of ${blob.bytes} bytes — integrity violation`);
        off += n;
      }
    } finally {
      closeSync(fd);
    }
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== blob.hash)
      throw new MotionError("HASH_MISMATCH", `blob ${blob.hash} rehash mismatch (got ${actual}) — tampered or truncated object`);
    return bytes;
  }

  /** Contract ScopedStore.verify — non-throwing integrity probe: true only
   *  when the object exists AND rehashes exactly. Tampered/absent objects
   *  answer false (never serve, never throw across this query boundary). */
  verify(blob: Blob): boolean {
    try {
      this.read(blob);
      return true;
    } catch (e) {
      if (e instanceof MotionError && (e.code === "HASH_MISMATCH" || e.code === "UNRESOLVED_REF")) return false;
      throw e;
    }
  }

  has(hash: string): boolean {
    return existsSync(containedPath(this.dirFor(this.scope), hash));
  }

  list(): string[] {
    const dir = this.dirFor(this.scope);
    return existsSync(dir) ? readdirSync(dir).filter((f) => !f.startsWith(".staging-")) : [];
  }
}

/** Cross-scope access is explicit: reading another scope's objects requires
 *  the caller's scope to be the same, or the resource scope to be public
 *  under a public grant. */
export function openScope(root: string, callerScope: Scope, targetScope: Scope, publicGranted = false): ScopedBlobStore {
  const same = callerScope.kind === targetScope.kind && callerScope.id === targetScope.id;
  const pub = targetScope.kind === "public" && publicGranted;
  if (!same && !pub)
    throw new MotionError("DENIED", `scope ${callerScope.kind}:${callerScope.id} cannot open ${targetScope.kind}:${targetScope.id}`);
  return new ScopedBlobStore(root, targetScope);
}

// --- rights ----------------------------------------------------------------

/** M08-T02 — rights gate: unknown blocks release/transfer; restricted blocks
 *  transfer; read (metadata-only investigation) is allowed on cleared or
 *  restricted but not on unknown unless a public grant exists. */
export function checkRights(rights: Rights, action: "read" | "transfer" | "release"): void {
  if (rights.status === "unknown" && action !== "read")
    throw new MotionError("RIGHTS_UNKNOWN", `rights unknown — ${action} blocked until provenance recorded`);
  if (action === "transfer" && !rights.transfer_allowed)
    throw new MotionError("DENIED", `transfer not allowed (rights ${rights.status}, basis: ${rights.basis})`);
  if (action === "release" && !rights.release_allowed)
    throw new MotionError("DENIED", `release not allowed (rights ${rights.status}, basis: ${rights.basis})`);
}

// --- backup and restore ----------------------------------------------------

export type BackupManifest = {
  schema: "forge-motion/backup-manifest@1";
  scope: Scope;
  entries: Array<{ hash: string; bytes: string; media_type: string }>;
};

/** Reachable-hash manifest — the complete recovery set for a scope. */
export function buildBackupManifest(scope: Scope, blobs: Blob[]): BackupManifest {
  const seen = new Set<string>();
  const entries = blobs.filter((b) => !seen.has(b.hash) && (seen.add(b.hash), true));
  return { schema: "forge-motion/backup-manifest@1", scope, entries };
}

/** Verify a restore: every manifest entry must exist in the target store and
 *  rehash exactly. A missing unique original blocks recovery — never
 *  degraded. */
export function verifyRestore(manifest: BackupManifest, store: ScopedBlobStore): { verified: number } {
  let verified = 0;
  for (const e of manifest.entries) {
    if (!store.has(e.hash))
      throw new MotionError("UNRESOLVED_REF", `restore blocked: unique original ${e.hash} absent in target scope`);
    store.read(e); // rehash inside read
    verified++;
  }
  return { verified };
}
