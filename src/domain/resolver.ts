/*
<MODULE_CONTRACT>
<purpose>M04-T01..T03 — typed record resolver + production validation within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M04-T01..T03 — typed record resolver + production validation.
 * A Ref is {id, revision=SHA-256 of normalized record bytes}: exact pinning,
 * never "latest". Wrong digest rejects even when the ID exists.
 */
import { MotionError } from "../errors.js";
import { kindOf, type Cut, type Finding, type Production, type RecordKind, type Ref, type Review, type SchemaTag, type Scope, type Take } from "./records.js";

/** Indexed record: the stored bytes' revision is a property of the store, not
 *  of the record body (the revision field lives outside — SEMANTICS). */
export type StoredRecord = { record: RecordKind; revision: string };

/** Read-only record view — a RepositoryPort implementation supplies the
 *  lookup; domain code never touches storage internals. */
export interface RecordStore {
  get(id: string): StoredRecord | undefined;
  all(): Iterable<StoredRecord>;
}

export const memoryStore = (records: RecordKind[], revisionOf: (r: RecordKind) => string): RecordStore => {
  const map = new Map<string, StoredRecord>();
  for (const record of records) map.set(record.id, { record, revision: revisionOf(record) });
  return { get: (id) => map.get(id), all: () => map.values() };
};

export const schemaTagOf = (record: RecordKind): SchemaTag => record.schema as SchemaTag;
export const kindMatches = (record: RecordKind, kind: string): boolean => kindOf(schemaTagOf(record)) === kind;

/** Exact ID+digest resolution. Denies when the ID is absent, the stored
 *  revision differs, or the record is a different kind than required. */
export function resolveRef(
  ref: Ref,
  store: RecordStore,
  opts: { kind?: string; scope?: Scope; publicGranted?: boolean } = {},
): StoredRecord {
  const stored = store.get(ref.id);
  if (!stored)
    throw new MotionError("UNRESOLVED_REF", `no record for id ${ref.id}`, { details: { ref } });
  if (stored.revision !== ref.revision)
    throw new MotionError("STALE_BASE", `revision mismatch for ${ref.id}: ref pins ${ref.revision}, store has ${stored.revision}`, { details: { ref } });
  if (opts.kind && !kindMatches(stored.record, opts.kind))
    throw new MotionError("INVALID_SCHEMA", `record ${ref.id} is ${stored.record.schema}, required kind ${opts.kind}`, { details: { ref } });
  if (opts.scope && !scopeAllows(stored.record.scope, opts.scope, opts.publicGranted))
    throw new MotionError("DENIED", `record ${ref.id} scope ${stored.record.scope.kind} not reachable from ${opts.scope.kind}:${opts.scope.id}`, { details: { ref } });
  return stored;
}

/** Scope reachability (oracle semantics): same scope, or a public record
 *  under an explicit public grant — never cross-tenant, never implicit. */
export function scopeAllows(recordScope: Scope, from: Scope, publicGranted = false): boolean {
  if (recordScope.kind === "public") return publicGranted;
  return recordScope.kind === from.kind && recordScope.id === from.id;
}

/** All reject-Review revisions by subject hash (take rejections keep the take
 *  in history but bar its selection in a new accepted cut). */
export function rejectedSubjects(store: RecordStore): Set<string> {
  const out = new Set<string>();
  for (const { record } of store.all())
    if (kindMatches(record, "review") && (record as Review).decision === "reject")
      out.add((record as Review).subject);
  return out;
}

/** M04-T02 — a take selected by a cut must resolve and must not be rejected. */
export function validateTakeSelection(clip: { take: Ref }, cutScope: Scope, store: RecordStore): Finding[] {
  const findings: Finding[] = [];
  try {
    const { record } = resolveRef(clip.take, store, { kind: "take", scope: cutScope });
    const take = record as Take;
    if (rejectedSubjects(store).has(take.source_hash))
      findings.push({ code: "DENIED", path: "take", message: `take ${take.id} carries a reject review on its source hash` });
    if (rejectedSubjects(store).has(take.artifact.hash))
      findings.push({ code: "DENIED", path: "take", message: `take ${take.id} artifact hash is reject-reviewed` });
  } catch (e) {
    findings.push({ code: e instanceof MotionError ? e.code : "INVALID_SCHEMA", path: "take", message: e instanceof Error ? e.message : String(e) });
  }
  return findings;
}

/** M04-T02 — reorder a production's shot list by a new label ordering.
 *  Logical Refs (id+revision) are untouched; only array position changes. */
export function reorderShots(production: Production, newLabelOrder: ReadonlyArray<string>, store: RecordStore): Production {
  const labeled = production.shots.map((ref) => {
    const shot = resolveRef(ref, store, { kind: "shot" }).record as { id: string; label: string };
    return { ref, label: shot.label };
  });
  const sorted = [...labeled].sort((a, b) => newLabelOrder.indexOf(a.label) - newLabelOrder.indexOf(b.label));
  if (sorted.some((s) => newLabelOrder.indexOf(s.label) < 0))
    throw new MotionError("INVALID_SCHEMA", "newLabelOrder misses a shot label");
  return { ...production, shots: sorted.map((s) => s.ref) };
}

/** M04-T03 — full production validation: scope, kinds, uniqueness,
 *  cross-record references and reachability. Reports all findings. */
export function validateProduction(production: Production, store: RecordStore): Finding[] {
  const findings: Finding[] = [];
  const push = (f: Finding): void => void findings.push(f);
  const scope = production.scope;

  const seen = new Set<string>();
  for (const { record } of store.all()) {
    if (seen.has(record.id)) push({ code: "INVALID_SCHEMA", path: "id", message: `duplicate record id ${record.id}` });
    seen.add(record.id);
  }

  const expect = (ref: Ref, kind: string, path: string): StoredRecord | null => {
    try {
      return resolveRef(ref, store, { kind, scope });
    } catch (e) {
      push({ code: e instanceof MotionError ? e.code : "INVALID_SCHEMA", path, message: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };

  expect(production.brief, "intent", "brief");
  expect(production.cut, "cut", "cut");
  expect(production.policy, "policy", "policy");
  for (const [i, ref] of production.shots.entries()) {
    const shot = expect(ref, "shot", `shots[${i}]`);
    if (!shot) continue;
    const s = shot.record as { intent: Ref; assets: ReadonlyArray<Ref>; scope: Scope };
    expect(s.intent, "intent", `shots[${i}].intent`);
    for (const [j, assetRef] of s.assets.entries()) expect(assetRef, "asset", `shots[${i}].assets[${j}]`);
  }
  for (const [i, ref] of production.assets.entries()) expect(ref, "asset", `assets[${i}]`);

  const cutStored = expect(production.cut, "cut", "cut");
  if (cutStored) {
    const cut = cutStored.record as Cut;
    for (const [i, clip] of cut.video.entries())
      for (const f of validateTakeSelection(clip, scope, store)) push({ ...f, path: `cut.video[${i}].${f.path}` });
    for (const [i, audio] of cut.audio.entries()) expect(audio.asset, "asset", `cut.audio[${i}].asset`);
  }
  return findings;
}
