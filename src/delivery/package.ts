/*
<MODULE_CONTRACT>
<purpose>M23-T01 — master and portable package within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M23-T01 — master and portable package.
 * The delivery manifest lists every reachable blob and source ref with
 * rehash-verified bytes, cleared rights and a reproducibility class —
 * missing material or unknown rights blocks the release. Archiving writes
 * media by content hash under RELATIVE paths only: a serialized manifest
 * containing an absolute path is a private-leak bug, so the writer itself
 * refuses it. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MotionError } from "../errors.js";
import { checkRights, type ScopedBlobStore } from "../media/store.js";
import type { Blob, Hash, Id, Ref, Rights, Scope } from "../domain/records.js";

export type Reproducibility = "deterministic" | "seeded" | "external";

export interface DeliveryItem {
  ref: Ref;
  blob: Blob;
  kind: string;
  rights: Rights;
  reproducibility: Reproducibility;
}

export interface DeliveryManifest {
  schema: "forge-motion/delivery-manifest@1";
  scope: Scope;
  subject: Hash;
  snapshot: Hash;
  master: { blob: Blob; path: string };
  items: Array<{ ref: Ref; blob: Blob; path: string; kind: string; rights_status: string; reproducibility: Reproducibility }>;
  receipts: Hash[];
  checksum: Hash;
}

const EXT: Record<string, string> = { "video/mp4": ".mp4", "audio/wav": ".wav", "audio/x-wav": ".wav", "image/png": ".png" };
const relPath = (blob: Blob) => `media/${blob.hash}${EXT[blob.media_type] ?? ".bin"}`;

/** Build the manifest — every item's blob must exist AND rehash in the
 *  store, and its rights must clear release. */
export function makeManifest(
  store: ScopedBlobStore,
  scope: Scope,
  subject: Hash,
  snapshot: Hash,
  master: { ref: Ref; blob: Blob; rights: Rights },
  items: ReadonlyArray<DeliveryItem>,
  receipts: ReadonlyArray<Hash>,
): DeliveryManifest {
  const all = [{ ref: master.ref, blob: master.blob, kind: "master", rights: master.rights, reproducibility: "deterministic" as const }, ...items];
  for (const it of all) {
    if (!store.has(it.blob.hash)) throw new MotionError("UNRESOLVED_REF", `required blob ${it.blob.hash.slice(0, 12)}… (${it.ref.id}) absent — release blocked`);
    store.read(it.blob); // rehash-verified
    checkRights(it.rights, "release");
  }
  const payload = {
    schema: "forge-motion/delivery-manifest@1" as const,
    scope, subject, snapshot,
    master: { blob: master.blob, path: relPath(master.blob) },
    items: items.map((i) => ({ ref: i.ref, blob: i.blob, path: relPath(i.blob), kind: i.kind, rights_status: i.rights.status, reproducibility: i.reproducibility })),
    receipts: [...receipts],
  };
  const checksum = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return { ...payload, checksum };
}

/** Serialize a manifest — refuses absolute paths (private leak check at
 *  the boundary, not by audit). */
export function serializeManifest(m: DeliveryManifest): string {
  const s = JSON.stringify(m, null, 2);
  const paths = [m.master.path, ...m.items.map((i) => i.path)];
  for (const p of paths)
    if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p))
      throw new MotionError("DENIED", `manifest path ${p} is absolute — private leak refused`);
  return s;
}

/** Write the portable package: media files + manifest, all relative. */
export function archiveExternal(store: ScopedBlobStore, m: DeliveryManifest, outDir: string): { written: number } {
  mkdirSync(join(outDir, "media"), { recursive: true });
  const targets = [m.master, ...m.items.map((i) => ({ blob: i.blob, path: i.path }))];
  let written = 0;
  const seen = new Set<string>();
  for (const t of targets) {
    if (seen.has(t.blob.hash)) continue;
    seen.add(t.blob.hash);
    const dest = join(outDir, t.path);
    if (dest.split("\\").join("/").indexOf(`${outDir}/`) !== 0 && !join(outDir, t.path).startsWith(outDir))
      throw new MotionError("DENIED", `archive path escapes package root: ${t.path}`);
    writeFileSync(dest, Buffer.from(store.read(t.blob)));
    written++;
  }
  writeFileSync(join(outDir, "manifest.json"), serializeManifest(m));
  return { written };
}

/** Restore + verify a portable package: every manifest entry must exist
 *  under the package root and rehash exactly. */
export function restorePackage(dir: string): { manifest: DeliveryManifest; verified: number } {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as DeliveryManifest;
  let verified = 0;
  const entries = [manifest.master, ...manifest.items.map((i) => ({ blob: i.blob, path: i.path }))];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.blob.hash)) continue;
    seen.add(e.blob.hash);
    if (e.path.startsWith("/") || e.path.includes("..")) throw new MotionError("DENIED", `manifest path ${e.path} escapes package root`);
    const file = join(dir, e.path);
    if (!existsSync(file)) throw new MotionError("UNRESOLVED_REF", `package missing ${e.path}`);
    const bytes = readFileSync(file);
    if (BigInt(bytes.length) !== BigInt(e.blob.bytes))
      throw new MotionError("HASH_MISMATCH", `${e.path} size ${bytes.length} != declared ${e.blob.bytes}`);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== e.blob.hash) throw new MotionError("HASH_MISMATCH", `${e.path} rehash mismatch`);
    verified++;
  }
  const recomputed = createHash("sha256").update(JSON.stringify({
    schema: manifest.schema, scope: manifest.scope, subject: manifest.subject, snapshot: manifest.snapshot,
    master: manifest.master, items: manifest.items, receipts: manifest.receipts,
  })).digest("hex");
  if (recomputed !== manifest.checksum) throw new MotionError("HASH_MISMATCH", "manifest checksum mismatch — tampered package");
  return { manifest, verified };
}
