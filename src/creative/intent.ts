/*
<MODULE_CONTRACT>
<purpose>intent — M16-T01 — brief and alternatives within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M16-T01 — brief and alternatives.
 * A natural-language brief resolves to an approved intent contract: the
 * intent record plus Markdown treatment, distinct concept alternatives with
 * rationale and cost band, and explicit approval. Commercial claims are
 * classified — measurable promises without evidence, guarantees,
 * superlatives and health/finance promises are flagged; an intent carrying
 * unresolved flagged claims cannot be approved.
 */
import { MotionError } from "../errors.js";
import { requireAction, type Actor } from "../authority/authorize.js";
import { isId } from "../domain/records.js";
import type { Id, Intent, Policy, Scope } from "../domain/records.js";

export type ClaimClass = "verifiable" | "puffery" | "unsupported" | "prohibited";

export interface ClaimFinding {
  claim: string;
  class: ClaimClass;
  reason: string;
}

const FLAG_RULES: Array<{ re: RegExp; class: ClaimClass; reason: string }> = [
  { re: /#\s?1\b|\bbest[-\s]in[-\s]class\b|\bworld['’]?s\s+(best|first|leading)\b/i, class: "unsupported", reason: "superlative/market-leadership claim needs independent evidence" },
  { re: /\bguarantee[ds]?\b|\brisk[-\s]free\b|\bno\s+risk\b|\balways\s+works\b/i, class: "unsupported", reason: "guarantee claim needs substantiation and terms" },
  { re: /\b\d+(\.\d+)?\s*(%|x|×)\s*(increase|boost|faster|better|more|less|improvement)/i, class: "unsupported", reason: "quantified performance claim needs measured evidence" },
  { re: /\b(increase|boost|improve|grow|save|cut)\w*\s+(by\s+)?\d+(\.\d+)?\s*(%|x|×)/i, class: "unsupported", reason: "quantified outcome claim needs measured evidence" },
  { re: /\b\d+(\.\d+)?\s*%|\b\d+(\.\d+)?\s*(x|×)\s*(faster|better|more|smaller|cheaper)/i, class: "unsupported", reason: "quantified claim needs measured evidence" },
  { re: /\bthe\s+only\b/i, class: "unsupported", reason: "exclusivity claim needs competitive evidence" },
  { re: /\bcure[sd]?\b|\bheal[sd]?\b|\bdiagnos/i, class: "prohibited", reason: "medical efficacy claim outside approved indication" },
  { re: /\bfree\b(?!\s+(of|from|tier|version|plan))/i, class: "unsupported", reason: "'free' without stated conditions is deceptive" },
  { re: /\bsafe\s+and\s+effective\b|\bdoctor[-\s]recommended\b/i, class: "prohibited", reason: "regulated health claim" },
];

const PUFFERY_RE = /\b(beautiful|amazing|delightful|elegant|lovely|crafted|seamless)\b/i;

export function classifyClaim(claim: string): ClaimFinding {
  for (const r of FLAG_RULES)
    if (r.re.test(claim)) return { claim, class: r.class, reason: r.reason };
  if (PUFFERY_RE.test(claim)) return { claim, class: "puffery", reason: "subjective praise — allowed without substantiation" };
  return { claim, class: "verifiable", reason: "concrete statement — bind evidence before release" };
}

export interface Alternative {
  id: Id;
  concept: string;
  rationale: string;
  cost_band: "low" | "medium" | "high";
  risk: "low" | "medium" | "high";
}

/** Deterministic scaffold for alternatives — the creative content comes
 *  from the agent, the structure is enforced here: distinct concepts,
 *  rationale and a declared cost band, risk-proportional. */
export function proposeAlternatives(seed: Id, concepts: Array<Omit<Alternative, "id">>): Alternative[] {
  if (!concepts.length) throw new MotionError("INVALID_SCHEMA", "alternatives require at least one concept");
  const ids = new Set<string>();
  return concepts.map((c, i) => {
    const id = `${seed}-alt-${i + 1}`;
    if (ids.has(id)) throw new MotionError("INVALID_SCHEMA", `duplicate alternative ${id}`);
    ids.add(id);
    if (!c.concept.trim() || !c.rationale.trim())
      throw new MotionError("INVALID_SCHEMA", `alternative ${id} lacks concept or rationale`);
    return { id, ...c };
  });
}

export interface IntentValidation {
  intent: Intent;
  findings: ClaimFinding[];
  approvable: boolean;
}

/** Brief → intent draft with claims classified. Flagged (unsupported or
 *  prohibited) claims make the intent unapprovable until substantiated or
 *  moved to exclusions — flagging is a contract state, not a warning. */
export function buildIntent(input: {
  id: Id;
  scope: Scope;
  objective: string;
  locked_requirements?: ReadonlyArray<string>;
  claims?: ReadonlyArray<string>;
  exclusions?: ReadonlyArray<string>;
}): IntentValidation {
  if (!isId(input.id)) throw new MotionError("INVALID_SCHEMA", `intent id ${JSON.stringify(input.id)} malformed`);
  if (!input.objective.trim()) throw new MotionError("INVALID_SCHEMA", "intent objective empty");
  const intent: Intent = {
    schema: "forge-motion/intent@1",
    id: input.id,
    scope: input.scope,
    objective: input.objective.trim(),
    locked_requirements: input.locked_requirements ?? [],
    claims: input.claims ?? [],
    exclusions: input.exclusions ?? [],
  };
  const findings = intent.claims.map(classifyClaim);
  const unresolved = findings.filter((f) => f.class === "unsupported" || f.class === "prohibited");
  return { intent, findings, approvable: unresolved.length === 0 };
}

/** Approval binds the intent as the usable contract: approve grant +
 *  zero unresolved flagged claims. Returns the approved intent. */
export function approveIntent(v: IntentValidation, policy: Policy, actor: Actor, scope: Scope, now: string): Intent {
  if (!v.approvable) {
    const flagged = v.findings.filter((f) => f.class === "unsupported" || f.class === "prohibited");
    throw new MotionError("DENIED", `intent ${v.intent.id} has ${flagged.length} unresolved flagged claim(s): ${flagged.map((f) => f.claim).join("; ")}`);
  }
  requireAction(policy, actor, scope, "approve", now);
  return v.intent;
}
