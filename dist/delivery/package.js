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
import { checkRights } from "../media/store.js";
const EXT = { "video/mp4": ".mp4", "audio/wav": ".wav", "audio/x-wav": ".wav", "image/png": ".png" };
const relPath = (blob) => `media/${blob.hash}${EXT[blob.media_type] ?? ".bin"}`;
/** Build the manifest — every item's blob must exist AND rehash in the
 *  store, and its rights must clear release. */
export function makeManifest(store, scope, subject, snapshot, master, items, receipts) {
    const all = [{ ref: master.ref, blob: master.blob, kind: "master", rights: master.rights, reproducibility: "deterministic" }, ...items];
    for (const it of all) {
        if (!store.has(it.blob.hash))
            throw new MotionError("UNRESOLVED_REF", `required blob ${it.blob.hash.slice(0, 12)}… (${it.ref.id}) absent — release blocked`);
        store.read(it.blob); // rehash-verified
        checkRights(it.rights, "release");
    }
    const payload = {
        schema: "forge-motion/delivery-manifest@1",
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
export function serializeManifest(m) {
    const s = JSON.stringify(m, null, 2);
    const paths = [m.master.path, ...m.items.map((i) => i.path)];
    for (const p of paths)
        if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p))
            throw new MotionError("DENIED", `manifest path ${p} is absolute — private leak refused`);
    return s;
}
/** Write the portable package: media files + manifest, all relative. */
export function archiveExternal(store, m, outDir) {
    mkdirSync(join(outDir, "media"), { recursive: true });
    const targets = [m.master, ...m.items.map((i) => ({ blob: i.blob, path: i.path }))];
    let written = 0;
    const seen = new Set();
    for (const t of targets) {
        if (seen.has(t.blob.hash))
            continue;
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
export function restorePackage(dir) {
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    let verified = 0;
    const entries = [manifest.master, ...manifest.items.map((i) => ({ blob: i.blob, path: i.path }))];
    const seen = new Set();
    for (const e of entries) {
        if (seen.has(e.blob.hash))
            continue;
        seen.add(e.blob.hash);
        if (e.path.startsWith("/") || e.path.includes(".."))
            throw new MotionError("DENIED", `manifest path ${e.path} escapes package root`);
        const file = join(dir, e.path);
        if (!existsSync(file))
            throw new MotionError("UNRESOLVED_REF", `package missing ${e.path}`);
        const bytes = readFileSync(file);
        if (BigInt(bytes.length) !== BigInt(e.blob.bytes))
            throw new MotionError("HASH_MISMATCH", `${e.path} size ${bytes.length} != declared ${e.blob.bytes}`);
        const hash = createHash("sha256").update(bytes).digest("hex");
        if (hash !== e.blob.hash)
            throw new MotionError("HASH_MISMATCH", `${e.path} rehash mismatch`);
        verified++;
    }
    const recomputed = createHash("sha256").update(JSON.stringify({
        schema: manifest.schema, scope: manifest.scope, subject: manifest.subject, snapshot: manifest.snapshot,
        master: manifest.master, items: manifest.items, receipts: manifest.receipts,
    })).digest("hex");
    if (recomputed !== manifest.checksum)
        throw new MotionError("HASH_MISMATCH", "manifest checksum mismatch — tampered package");
    return { manifest, verified };
}
