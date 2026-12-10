/*
<MODULE_CONTRACT>
<purpose>M05-T03 — record layout, version checks and dry-run migration within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M05-T03 — record layout, version checks and dry-run migration.
 * Canonical project manifest `motion.yaml` references versioned record docs;
 * it never redefines forge.yaml (native config stays authoritative).
 */
import { MotionError } from "../errors.js";
import type { Ref } from "./scalars.js";
import { isId } from "./scalars.js";
import { revisionOf } from "./hash.js";

export interface MotionManifest {
  schema: "forge-motion/project@1";
  id: string;
  scope: { kind: "public" | "client" | "project"; id: string };
  production: Ref;
  recordsDir: string; // relative POSIX dir holding versioned record documents
}

export function validateManifest(value: unknown): MotionManifest {
  const m = value as MotionManifest;
  if (m?.schema !== "forge-motion/project@1")
    throw new MotionError("INVALID_SCHEMA", `manifest schema must be forge-motion/project@1, got ${m?.schema}`);
  if (!isId(m.id)) throw new MotionError("INVALID_SCHEMA", `manifest id ${m.id} invalid`);
  if (!["public", "client", "project"].includes(m.scope?.kind) || !isId(m.scope?.id))
    throw new MotionError("INVALID_SCHEMA", "manifest scope invalid");
  if (!isId(m.production?.id) || !/^[0-9a-f]{64}$/.test(m.production?.revision ?? ""))
    throw new MotionError("INVALID_SCHEMA", "manifest production ref invalid");
  if (typeof m.recordsDir !== "string" || m.recordsDir.startsWith("/") || m.recordsDir.includes(".."))
    throw new MotionError("INVALID_SCHEMA", `recordsDir ${m.recordsDir} must be a contained relative path`);
  return m;
}

export function createManifest(input: Omit<MotionManifest, "schema">): MotionManifest {
  return validateManifest({ schema: "forge-motion/project@1", ...input });
}

// --- versioned schema migration -------------------------------------------

export type Migration = {
  from: string; // source schema tag, e.g. forge-motion/shot@1
  to: string; // target schema tag
  apply: (record: Record<string, unknown>) => Record<string, unknown>;
};

const registry = new Map<string, Migration>();

export function registerMigration(m: Migration): void {
  const key = `${m.from}->${m.to}`;
  if (registry.has(key)) throw new MotionError("INVALID_SCHEMA", `migration ${key} already registered`);
  registry.set(key, m);
}

/** Dry-run: compute the migrated record + new revision without mutating
 *  anything. Unknown schema tag or missing migration path => refuse. */
export function migrateDryRun(
  record: Record<string, unknown>,
  targetSchema: string,
): { result: Record<string, unknown>; revision: string; steps: string[] } {
  const from = record.schema;
  if (typeof from !== "string" || !/^forge-motion\/[a-z-]+@\d+$/.test(from))
    throw new MotionError("INVALID_SCHEMA", `record schema tag ${String(from)} unknown — refusing mutation`);
  if (from === targetSchema) {
    const same = structuredClone(record) as Record<string, unknown>;
    return { result: same, revision: revisionOf(same), steps: [] };
  }
  const path = findPath(from, targetSchema);
  if (!path)
    throw new MotionError("UNSUPPORTED_PROFILE", `no migration path ${from} -> ${targetSchema}`);
  let cur = record;
  const steps: string[] = [];
  for (const m of path) {
    cur = m.apply(structuredClone(cur));
    steps.push(`${m.from}->${m.to}`);
  }
  if (cur.schema !== targetSchema) throw new MotionError("INVALID_SCHEMA", "migration produced wrong schema tag");
  return { result: cur, revision: revisionOf(cur), steps };
}

function findPath(from: string, to: string): Migration[] | null {
  const queue: Array<{ tag: string; trail: Migration[] }> = [{ tag: from, trail: [] }];
  const seen = new Set([from]);
  while (queue.length) {
    const { tag, trail } = queue.shift()!;
    for (const m of registry.values())
      if (m.from === tag && !seen.has(m.to)) {
        const next = [...trail, m];
        if (m.to === to) return next;
        seen.add(m.to);
        queue.push({ tag: m.to, trail: next });
      }
  }
  return null;
}
