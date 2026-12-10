/*
<MODULE_CONTRACT>
<purpose>M17-T01 — knowledge schema and retrieval within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M17-T01 — knowledge schema and retrieval.
 * Filter before ranking: only entries the caller's scope may see (same
 * scope or explicitly granted public library) and only approved status —
 * candidate/validated/retired never surface as usable. Entries excluding
 * the task context never return; private entries cannot leak across
 * scopes through any path. Ranking prefers explicit referenced rules,
 * then exact tag match, then lexical relevance; stable ID tie-break;
 * default cap 12. Retrieved revisions are recorded for evidence.
 */
import { MotionError } from "../errors.js";
import type { Knowledge, Scope } from "../domain/records.js";

export interface KnowledgeQuery {
  scope: Scope;
  publicGranted?: boolean;
  refs?: ReadonlyArray<string>; // explicit rule IDs referenced by the task
  tags?: ReadonlyArray<string>; // exact task tags (applies_to)
  text?: string; // lexical relevance fallback
  context?: string; // task context for exclusion matching
  cap?: number; // default 12
}

const visible = (k: Knowledge, q: KnowledgeQuery): boolean => {
  const same = k.scope.kind === q.scope.kind && k.scope.id === q.scope.id;
  const pub = k.scope.kind === "public" && q.publicGranted === true;
  return same || pub;
};

const tokenize = (s: string): Set<string> => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2));

export function retrieveKnowledge(entries: ReadonlyArray<Knowledge>, q: KnowledgeQuery): { hits: Knowledge[]; revisions: Record<string, string> } {
  const cap = q.cap ?? 12;
  const refs = new Set(q.refs ?? []);
  const tags = new Set(q.tags ?? []);
  const textTokens = tokenize(q.text ?? "");
  const eligible = entries.filter((k) => {
    if (!visible(k, q)) return false; // scope boundary — private never crosses
    if (k.status !== "approved") return false; // only approved knowledge is usable
    if (q.context && k.excludes.includes(q.context)) return false; // excluded for this task
    return true;
  });
  const score = (k: Knowledge): number => {
    let s = 0;
    if (refs.has(k.id)) s += 1000;
    for (const a of k.applies_to) if (tags.has(a)) s += 100;
    if (textTokens.size) {
      const body = tokenize(`${k.id} ${k.applies_to.join(" ")} ${k.provenance.join(" ")}`);
      for (const t of textTokens) if (body.has(t)) s += 1;
    }
    return s;
  };
  const ranked = eligible
    .map((k) => ({ k, s: score(k) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.k.id.localeCompare(b.k.id))
    .slice(0, cap)
    .map((x) => x.k);
  const revisions: Record<string, string> = {};
  for (const k of ranked) revisions[k.id] = k.body_sha256;
  return { hits: ranked, revisions };
}
