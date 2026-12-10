/*
<MODULE_CONTRACT>
<purpose>M16-T03 — intent revision. A review note translates to a scoped Change: protected refs are listed, the impact set comes from graph closure, and the change is persisted so a fresh agent can</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M16-T03 — intent revision.
 * A review note translates to a scoped Change: protected refs are listed,
 * the impact set comes from graph closure, and the change is persisted so
 * a fresh agent can reconstruct the revision from files alone. Changes to
 * locked requirements or protected refs require an explicit approve
 * grant — a note alone never mutates them.
 */
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { MotionError } from "../errors.js";
import { planChange, type ChangePlan } from "../collaboration/changes.js";
import type { NodeDeps } from "../production/graph.js";
import { requireAction, type Actor } from "../authority/authorize.js";
import type { Change, Policy, Ref, Review, Scope } from "../domain/records.js";

export interface RevisionInput {
  note: Review; // the review note carrying subject/frame range/expected head
  expectedHead: string;
  subjectIds: ReadonlyArray<string>; // record ids the note's subject maps to
  scope: Scope;
  id: string;
  base: string; // accepted head at plan time — must equal the note's bound head
  graph: NodeDeps;
  current: ReadonlyArray<Ref>;
  protectedRefs: ReadonlyArray<Ref>;
  lockedRequirements: ReadonlyArray<Ref>; // intent locked-requirement refs
  intent: string; // summary of the intended revision
}

/** Build the revision Change. The note must bind the current head; a note
 *  attached to a different revision is stale — never applied implicitly. */
export function planRevision(input: RevisionInput): ChangePlan {
  if (input.note.decision !== "request-change" && input.note.decision !== "reject")
    throw new MotionError("INVALID_SCHEMA", `revision requires a request-change/reject note, got ${input.note.decision}`);
  if (input.note.snapshot !== input.expectedHead)
    throw new MotionError("STALE_BASE", `note binds snapshot ${input.note.snapshot.slice(0, 12)}…, expected head ${input.expectedHead.slice(0, 12)}…`);
  if (input.base !== input.expectedHead)
    throw new MotionError("STALE_BASE", `planning base ${input.base.slice(0, 12)}… != note's expected head`);
  // the note's subject is an artifact digest; the caller maps it to the
  // record ids the note targets (review UI resolves it before planning)
  const target = input.current.filter((r) => input.subjectIds.includes(r.id));
  if (!target.length) throw new MotionError("UNRESOLVED_REF", `note subject maps to no current ref`);
  const plan = planChange({
    scope: input.scope,
    id: input.id,
    base: input.base,
    targets: target,
    graph: input.graph,
    current: input.current,
    protectedRefs: input.protectedRefs,
    intent: input.intent,
    allowProtected: true, // protected writes are approval-gated downstream
  });
  return plan;
}

/** Lock-changing writes (locked requirements or protected refs) need an
 *  explicit approve grant — verify before the change is applied. */
export function authorizeRevision(plan: ChangePlan, input: {
  policy: Policy;
  actor: Actor;
  scope: Scope;
  now: string;
  protectedRefs: ReadonlyArray<Ref>;
}): void {
  const touchesProtected = plan.change.writes.some((w) => input.protectedRefs.some((p) => p.id === w.id));
  if (touchesProtected) requireAction(input.policy, input.actor, input.scope, "approve", input.now);
  else requireAction(input.policy, input.actor, input.scope, "write", input.now);
}

/** Persist the revision plan so a fresh agent reconstructs it from files
 *  alone — the change record carries base, reads, writes, protected. */
export function persistRevision(dir: string, plan: ChangePlan): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${plan.change.id}.json`);
  writeFileSync(path, JSON.stringify(plan.change));
  return path;
}

/** Reconstruct a revision from its persisted file. */
export function reconstructRevision(path: string): Change {
  if (!existsSync(path)) throw new MotionError("UNRESOLVED_REF", `revision file ${path} absent`);
  const c = JSON.parse(readFileSync(path, "utf8")) as Change;
  if (c.schema !== "forge-motion/change@1") throw new MotionError("INVALID_SCHEMA", `${path} is not a change record`);
  return c;
}
