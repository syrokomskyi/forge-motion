/*
<MODULE_CONTRACT>
<purpose>M20-T01/T02 — observation capture and promotion pipeline within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M20-T01/T02 — observation capture and promotion pipeline.
 * An observation is an append-only record of an attempt — saving it never
 * mutates an accepted rule (self-edit of accepted knowledge is rejected
 * at the boundary). Promotion moves candidate → validated → approved
 * only through the native workflow: trusted authority receipt, clean
 * lineage scan (no private-scope provenance), privacy/consent check, and
 * it produces a NEW record revision — never an in-place rewrite.
 */
import { createHash } from "node:crypto";
import { MotionError } from "../errors.js";
import type { Hash, Knowledge, Ref, Scope } from "../domain/records.js";

export interface Observation {
  schema: "forge-motion/observation@1";
  id: string;
  scope: Scope;
  attempt: string;
  result: "success" | "failure" | "partial";
  context: string;
  evidence: Hash[];
  candidate_lesson: string;
  privacy: "public" | "project" | "private";
}

const observations = new Map<string, Observation>();

/** Append an observation — local-only capture; no rule changes. */
export function appendObservation(obs: Observation): void {
  if (observations.has(obs.id)) throw new MotionError("INVALID_SCHEMA", `observation ${obs.id} already recorded — observations are append-only`);
  if (!obs.evidence.length) throw new MotionError("INVALID_SCHEMA", `observation ${obs.id} needs evidence`);
  observations.set(obs.id, obs);
}

/** Self-edit of an accepted rule through the observation lane is always
 *  rejected — accepted knowledge changes only via promotion. */
export function rejectSelfEdit(existing: Knowledge, edit: Observation): never {
  throw new MotionError("DENIED", `accepted entry ${existing.id} cannot be self-edited by observation ${edit.id} — use the promotion pipeline`);
}

/** observation → candidate knowledge record (status: candidate). */
export function propose(id: string, obs: Observation, appliesTo: string[] = []): Knowledge {
  const stored = observations.get(obs.id);
  if (!stored) throw new MotionError("UNRESOLVED_REF", `observation ${obs.id} not captured`);
  const body = JSON.stringify({ attempt: stored.attempt, result: stored.result, lesson: stored.candidate_lesson, context: stored.context });
  return {
    schema: "forge-motion/knowledge@1", id, scope: stored.scope, kind: "observation",
    status: "candidate", provenance: [stored.id], applies_to: appliesTo, excludes: [],
    evidence: [...stored.evidence], body_sha256: createHash("sha256").update(body).digest("hex"),
  };
}

export interface PromotionRequest {
  candidate: Knowledge;
  toStatus: "validated" | "approved";
  authority_receipt: Hash;
  privacyConsent?: string; // consent record required for project/private lineage
}

/** Lineage scan — promotion to validated/approved requires every
 *  provenance hop to be clean of private material unless a consent
 *  record covers it. */
export function lineageClean(k: Knowledge, consent?: string): boolean {
  const privateish = (s: string) => /private|client:|project:/i.test(s);
  if (k.scope.kind !== "public" && !consent) return false;
  return !k.provenance.some(privateish) || Boolean(consent);
}

/** Promote a candidate one step (candidate→validated or →approved via
 *  validated record in hand). Returns a NEW record — a fresh revision,
 *  never a mutation of the accepted one. */
export function promote(req: PromotionRequest, trustedReceipts: ReadonlyArray<string>, opts: { now?: string } = {}): Knowledge {
  if (!trustedReceipts.includes(req.authority_receipt))
    throw new MotionError("DENIED", `promotion of ${req.candidate.id} needs a trusted authority receipt`);
  if (req.candidate.status !== "candidate" && req.candidate.status !== "validated")
    throw new MotionError("DENIED", `only candidate/validated entries promote — ${req.candidate.id} is ${req.candidate.status}`);
  if (!lineageClean(req.candidate, req.privacyConsent))
    throw new MotionError("DENIED", `lineage of ${req.candidate.id} carries private material without consent — promotion blocked`);
  const next: Knowledge = { ...req.candidate, status: req.toStatus };
  next.body_sha256 = createHash("sha256").update(JSON.stringify({ ...next, body_sha256: undefined })).digest("hex");
  return next;
}

/** Retire an approved entry — also a new revision, status retired. */
export function retire(entry: Knowledge, authorityReceipt: Hash, trustedReceipts: ReadonlyArray<string>): Knowledge {
  if (!trustedReceipts.includes(authorityReceipt)) throw new MotionError("DENIED", "retire needs a trusted authority receipt");
  if (entry.status !== "approved") throw new MotionError("DENIED", `only approved entries retire — ${entry.id} is ${entry.status}`);
  const next: Knowledge = { ...entry, status: "retired" };
  next.body_sha256 = createHash("sha256").update(JSON.stringify({ ...next, body_sha256: undefined })).digest("hex");
  return next;
}
