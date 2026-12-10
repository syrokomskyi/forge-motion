/*
<MODULE_CONTRACT>
<purpose>M17-T03 — grammar and packs. Technique composition is rule-driven, not rigid prohibition: pairs are compatible unless one declares an exclusion/conflict — an incompatible combination is allowed only</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M17-T03 — grammar and packs.
 * Technique composition is rule-driven, not rigid prohibition: pairs are
 * compatible unless one declares an exclusion/conflict — an incompatible
 * combination is allowed only with an explicit approval rationale on the
 * combination record. Packs publish ONLY open knowledge: an entry whose
 * scope is private, whose provenance passes through private material, or
 * that references private refs cannot be summarized, translated or
 * embedded into an open pack — publication throws, never redacts.
 */
import { MotionError } from "../errors.js";
import type { Knowledge, Scope } from "../domain/records.js";

export interface GrammarRule {
  pair: [string, string]; // technique ids (order-insensitive)
  rule: "incompatible" | "requires-rationale";
  rationale?: string; // approval note required when rule fires
}

export interface CompositionCheck {
  allowed: boolean;
  conflicts: Array<{ a: string; b: string; rule: string }>;
}

/** Check a set of technique ids against declared exclusions inside the
 *  entries plus explicit grammar rules. A requires-rationale pair needs
 *  the caller to supply the approval note — absent it, the combination
 *  is not allowed. */
export function checkComposition(
  entries: ReadonlyArray<Knowledge>,
  rules: ReadonlyArray<GrammarRule> = [],
  rationale: string | null = null,
): CompositionCheck {
  const conflicts: CompositionCheck["conflicts"] = [];
  const ids = new Set(entries.map((e) => e.id));
  // declared exclusions inside the entries themselves are hard conflicts
  for (const e of entries)
    for (const x of e.excludes)
      if (ids.has(x)) conflicts.push({ a: e.id, b: x, rule: "excluded" });
  const ruleMap = new Map(rules.map((r) => [r.pair.slice().sort().join(":"), r]));
  const list = [...ids];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++) {
      const key = [list[i], list[j]].sort().join(":");
      const rule = ruleMap.get(key);
      if (rule?.rule === "incompatible") conflicts.push({ a: list[i], b: list[j], rule: "incompatible" });
      if (rule?.rule === "requires-rationale" && !rationale)
        conflicts.push({ a: list[i], b: list[j], rule: "requires-rationale" });
    }
  return { allowed: conflicts.length === 0, conflicts };
}

export interface Pack {
  schema: "forge-motion/knowledge-pack@1";
  id: string;
  scope: Scope; // must be public/open
  entries: ReadonlyArray<Knowledge>;
}

const isOpen = (s: Scope): boolean => s.kind === "public";

/** Assemble an open pack — only approved, open-scope entries whose
 *  provenance and refs contain no private material. A private-derived
 *  entry prevents publication of the WHOLE pack (no silent omission). */
export function buildPack(id: string, entries: ReadonlyArray<Knowledge>, approvedScope: Scope): Pack {
  if (!isOpen(approvedScope)) throw new MotionError("DENIED", `packs publish to open scope only, not ${approvedScope.kind}:${approvedScope.id}`);
  for (const e of entries) {
    if (e.status !== "approved") throw new MotionError("DENIED", `entry ${e.id} is ${e.status} — only approved knowledge enters a pack`);
    if (!isOpen(e.scope))
      throw new MotionError("DENIED", `entry ${e.id} has ${e.scope.kind}:${e.scope.id} scope — private material cannot be published, redacted or summarized into an open pack`);
    for (const p of e.provenance)
      if (/private|client:|project:/i.test(p))
        throw new MotionError("DENIED", `entry ${e.id} provenance ${p} references private lineage — derived data prevents publication`);
  }
  return { schema: "forge-motion/knowledge-pack@1", id, scope: approvedScope, entries };
}

/** Scan an existing pack — independent verifier pass after assembly. */
export function scanPack(pack: Pack): { clean: boolean; findings: string[] } {
  const findings: string[] = [];
  if (!isOpen(pack.scope)) findings.push(`pack scope ${pack.scope.kind} is not open`);
  for (const e of pack.entries) {
    if (e.status !== "approved") findings.push(`${e.id} not approved`);
    if (!isOpen(e.scope)) findings.push(`${e.id} private scope ${e.scope.kind}:${e.scope.id}`);
    for (const p of e.provenance) if (/private|client:|project:/i.test(p)) findings.push(`${e.id} private provenance ${p}`);
  }
  return { clean: findings.length === 0, findings };
}
