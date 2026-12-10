/*
<MODULE_CONTRACT>
<purpose>records — M04-T01 — wire record types + schema-level validation</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M04-T01 — wire record types + schema-level validation.
 * Types mirror contracts/records.schema.json (docs/specs/forge-motion).
 * Validation is fail-closed: unknown schema tag or shape => INVALID_SCHEMA.
 */
import { MotionError } from "../errors.js";
import { isHash as isHashScalar, isId as isIdScalar, isUInt as isUIntScalar } from "../repository/scalars.js";

export type { Hash, Id, Path, Positive, Rate, Ref, UInt } from "../repository/scalars.js";
import type { Hash, Id, Path, Positive, Rate, Ref, UInt } from "../repository/scalars.js";

export type Scope = { kind: "public" | "client" | "project"; id: Id };
export type Range = { start: UInt; end: UInt };
export type Profile = {
  width: number;
  height: number;
  rate: Rate;
  sample_rate: number;
  channels: "stereo" | "mono";
  color: "bt709" | "srgb";
  alpha: "opaque" | "straight";
  pixel_aspect: Rate;
};
export type Rights = {
  status: "cleared" | "restricted" | "unknown";
  basis: string;
  transfer_allowed: boolean;
  release_allowed: boolean;
};
export type Blob = { hash: Hash; bytes: UInt; media_type: string };
export type Principal = { id: Id; kind: "human" | "agent" | "service" };
export type Action = "read" | "write" | "render" | "transfer" | "spend" | "approve" | "release" | "promote";
export type Grant = { principal: Id; scope: Scope; actions: ReadonlyArray<Action>; expires_at: string; authority_receipt: Hash };
export type Clip = { id: Id; take: Ref; source: Range; destination: Range };
export type GateResult = { gate: Id; version: string; subject: Hash; snapshot: Hash; policy: Hash; result: "pass" | "fail" | "not-applicable" | "blocked"; evidence: ReadonlyArray<Hash> };
export type JobNode = { id: Id; depends_on: ReadonlyArray<Id>; snapshot: Hash };
export type Snapshot = {
  scope: Scope;
  inputs: ReadonlyArray<Ref>;
  source_hashes: ReadonlyArray<Hash>;
  adapter: Id;
  adapter_version: string;
  tool_hash: Hash;
  environment_hash: Hash;
  options_hash: Hash;
  profile: Profile;
  dependencies: ReadonlyArray<Hash>;
};
export type Production = { schema: "forge-motion/production@1"; id: Id; scope: Scope; title: string; brief: Ref; shots: ReadonlyArray<Ref>; assets: ReadonlyArray<Ref>; cut: Ref; policy: Ref; profile: Profile };
export type Intent = { schema: "forge-motion/intent@1"; id: Id; scope: Scope; objective: string; locked_requirements: ReadonlyArray<string>; claims: ReadonlyArray<string>; exclusions: ReadonlyArray<string> };
export type Shot = { schema: "forge-motion/shot@1"; id: Id; scope: Scope; sequence: Id; label: string; frames: Positive; intent: Ref; assets: ReadonlyArray<Ref>; entry: string; exit: string; capabilities: ReadonlyArray<Id> };
export type Take = { schema: "forge-motion/take@1"; id: Id; scope: Scope; shot: Ref; adapter: Id; source: Path; source_hash: Hash; artifact: Blob; frames: Positive; profile: Profile };
export type Asset = { schema: "forge-motion/asset@1"; id: Id; scope: Scope; origin: string; kind: "recorded" | "generated" | "procedural" | "audio" | "image" | "native"; blob: Blob; rights: Rights; parents: ReadonlyArray<Ref> };
export type AudioClip = { asset: Ref; source_samples: Range; destination_samples: Range; gain_millidb: number };
export type Marker = { frame: UInt; label: string };
export type Cut = { schema: "forge-motion/cut@1"; id: Id; scope: Scope; profile: Profile; frames: Positive; video: ReadonlyArray<Clip>; audio: ReadonlyArray<AudioClip>; markers: ReadonlyArray<Marker> };
export type Policy = { schema: "forge-motion/policy@1"; id: Id; scope: Scope; autonomy: "A0" | "A1" | "A2" | "A3" | "A4"; quality: number; speed: number; economy: number; currency: string; cap_minor: UInt; grants: ReadonlyArray<Grant>; required_gates: ReadonlyArray<Id> };
export type Receipt = { schema: "forge-motion/receipt@1"; id: Id; scope: Scope; snapshot: Hash; artifact: Blob; adapter: Id; adapter_version: string; environment: Hash; elapsed_ms: UInt; cost_minor: UInt | null; reproducibility: "R0" | "R1" | "R2" | "R3" | "R4" };
export type Review = { schema: "forge-motion/review@1"; id: Id; scope: Scope; subject: Hash; snapshot: Hash; policy: Hash; principal: Id; kind: "technical" | "creative" | "release"; decision: "accept" | "reject" | "request-change"; time_range: Range; note: string; authority_receipt: Hash };
export type Knowledge = { schema: "forge-motion/knowledge@1"; id: Id; scope: Scope; kind: "principle" | "technique" | "primitive" | "pattern" | "anti-pattern" | "recipe" | "reference" | "genome" | "observation" | "experiment" | "tool-capability"; status: "candidate" | "validated" | "approved" | "retired"; provenance: ReadonlyArray<string>; applies_to: ReadonlyArray<Id>; excludes: ReadonlyArray<Id>; evidence: ReadonlyArray<Hash>; body_sha256: Hash };
export type Change = { schema: "forge-motion/change@1"; id: Id; scope: Scope; base: Hash; reads: ReadonlyArray<Ref>; writes: ReadonlyArray<Ref>; intent: string; protected: ReadonlyArray<Ref> };
export type Release = { schema: "forge-motion/release@1"; id: Id; scope: Scope; cut: Ref; master: Blob; receipts: ReadonlyArray<Ref>; reviews: ReadonlyArray<Ref>; handoff_manifest: Hash };
export type Operation = { schema: "forge-motion/operation@1"; id: Id; scope: Scope; provider: Id; request_hash: Hash; currency: string; reserve_minor: UInt; actual_minor: UInt | null; state: "RESERVED" | "DISPATCHING" | "SUBMITTED" | "SUCCEEDED" | "FAILED" | "UNKNOWN" | "CANCELLED"; provider_id: string | null; idempotency_key: string };
/** Runtime adapter contract types (interfaces.ts — not stored records). */
export type RenderRequest = { job: Id; snapshot: Snapshot; snapshotHash: Hash; source: Path; outputDir: Path; frameRange: Range; authorization: Hash };
export type AdapterResult = { artifact: Blob; receipt: Receipt; logHash: Hash };
export type Reference = { schema: "forge-motion/reference@1"; id: Id; scope: Scope; source: string; time_range: Range; rate: Rate; observation: string; inference: string; rights: Rights; evidence: ReadonlyArray<Hash> };
export type Assignment = { schema: "forge-motion/assignment@1"; id: Id; scope: Scope; principal: Id; role: Id; read_scope: ReadonlyArray<Ref>; write_scope: ReadonlyArray<Ref>; base: Hash; authority_receipt: Hash };

export type RecordKind =
  | Production | Intent | Shot | Take | Asset | Cut | Policy | Receipt | Review
  | Knowledge | Change | Release | Operation | Reference | Assignment;

export const SCHEMA_TAGS = [
  "forge-motion/production@1", "forge-motion/intent@1", "forge-motion/shot@1",
  "forge-motion/take@1", "forge-motion/asset@1", "forge-motion/cut@1",
  "forge-motion/policy@1", "forge-motion/receipt@1", "forge-motion/review@1",
  "forge-motion/knowledge@1", "forge-motion/change@1", "forge-motion/release@1",
  "forge-motion/operation@1", "forge-motion/reference@1", "forge-motion/assignment@1",
] as const;

export type SchemaTag = (typeof SCHEMA_TAGS)[number];
export const kindOf = (tag: SchemaTag): string => tag.slice("forge-motion/".length, -2);

export const isId = isIdScalar;
export const isHash = isHashScalar;
export const isUInt = isUIntScalar;
export const isRef = (v: unknown): v is Ref =>
  typeof v === "object" && v !== null && Object.keys(v).length === 2 &&
  isId((v as Ref).id) && isHash((v as Ref).revision);

export type Finding = { code: string; path: string; message: string };

/** Minimal JSON-Schema-subset validator covering records.schema.json's
 * vocabulary: type/const/pattern/required/additionalProperties/items/$ref/properties.
 * Every other key => INVALID_SCHEMA (fail-closed, never silently skipped). */
export function validateRecord(value: unknown, schema: Record<string, unknown>, defs: Record<string, unknown>): Finding[] {
  const findings: Finding[] = [];
  const visit = (v: unknown, s: Record<string, unknown>, path: string): void => {
    for (const key of Object.keys(s)) {
      if (!["type", "const", "pattern", "required", "additionalProperties", "items", "properties", "$ref", "enum"].includes(key))
        findings.push({ code: "INVALID_SCHEMA", path, message: `unsupported schema keyword ${key}` });
    }
    if (typeof s.$ref === "string") {
      const name = s.$ref.replace(/^#\/\$defs\//, "");
      const target = defs[name];
      if (!target || typeof target !== "object") {
        findings.push({ code: "INVALID_SCHEMA", path, message: `unresolvable $ref ${s.$ref}` });
        return;
      }
      visit(v, target as Record<string, unknown>, path);
      return;
    }
    if (s.const !== undefined && v !== s.const) {
      findings.push({ code: "INVALID_SCHEMA", path, message: `expected const ${JSON.stringify(s.const)}` });
      return;
    }
    const t = s.type;
    if (t === "string" && typeof v !== "string") findings.push({ code: "INVALID_SCHEMA", path, message: "expected string" });
    else if (t === "number" && typeof v !== "number") findings.push({ code: "INVALID_SCHEMA", path, message: "expected number" });
    else if (t === "boolean" && typeof v !== "boolean") findings.push({ code: "INVALID_SCHEMA", path, message: "expected boolean" });
    else if (t === "array") {
      if (!Array.isArray(v)) findings.push({ code: "INVALID_SCHEMA", path, message: "expected array" });
      else if (s.items && typeof s.items === "object") v.forEach((el, i) => visit(el, s.items as Record<string, unknown>, `${path}[${i}]`));
    } else if (t === "object") {
      if (typeof v !== "object" || v === null || Array.isArray(v)) {
        findings.push({ code: "INVALID_SCHEMA", path, message: "expected object" });
        return;
      }
      const obj = v as Record<string, unknown>;
      for (const req of (s.required as string[] | undefined) ?? [])
        if (!(req in obj)) findings.push({ code: "INVALID_SCHEMA", path, message: `missing required ${req}` });
      const props = (s.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
      if (s.additionalProperties === false)
        for (const key of Object.keys(obj))
          if (!(key in props)) findings.push({ code: "INVALID_SCHEMA", path, message: `unexpected key ${key}` });
      for (const [key, sub] of Object.entries(props))
        if (key in obj) visit(obj[key], sub, path ? `${path}.${key}` : key);
    } else if (t === "null" && v !== null) findings.push({ code: "INVALID_SCHEMA", path, message: "expected null" });
    if (Array.isArray(s.enum) && !s.enum.includes(v))
      findings.push({ code: "INVALID_SCHEMA", path, message: `expected one of ${JSON.stringify(s.enum)}` });
    if (typeof s.pattern === "string" && typeof v === "string" && !new RegExp(s.pattern).test(v))
      findings.push({ code: "INVALID_SCHEMA", path, message: `pattern ${s.pattern} mismatch` });
  };
  visit(value, schema, "");
  return findings;
}

export function assertValidRecord(value: unknown, schema: Record<string, unknown>, defs: Record<string, unknown>): void {
  const findings = validateRecord(value, schema, defs);
  if (findings.length)
    throw new MotionError("INVALID_SCHEMA", `record fails schema: ${findings[0].path} ${findings[0].message}`, { details: { findings } });
}

/** Contract Command union — the governed mutation vocabulary (interfaces.ts).
 *  expectedHead is compared inside the native integration lock. */
export type Command =
  | { kind: "review"; expectedHead: Hash; review: Review }
  | { kind: "request-change"; expectedHead: Hash; change: Change }
  | { kind: "cancel-job"; expectedHead: Hash; job: Id }
  | { kind: "assign"; expectedHead: Hash; assignment: Assignment }
  | { kind: "release"; expectedHead: Hash; release: Release };
