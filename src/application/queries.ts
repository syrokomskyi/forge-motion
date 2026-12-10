/*
<MODULE_CONTRACT>
<purpose>M22-T01 — canonical queries. CLI and browser both read this — the accepted head, active jobs and accepted refs at read time, never a cached or optimistic</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M22-T01 — canonical queries.
 * CLI and browser both read this — the accepted head, active jobs and
 * accepted refs at read time, never a cached or optimistic view. */
import { requireAction, type Actor } from "../authority/authorize.js";
import type { Hash, JobNode, Ref, Scope } from "../domain/records.js";
import type { ApplicationPorts } from "./commands.js";

export interface InspectResult {
  head: Hash;
  jobs: JobNode[];
  records: ReadonlyArray<Ref>;
}

/** Read the accepted state for a scope — same result for CLI and browser. */
export function inspect(port: ApplicationPorts, actor: Actor, scope: Scope): InspectResult {
  requireAction(port.policy(scope), actor, scope, "read", port.now());
  const view = port.read();
  return { head: view.head, jobs: port.jobs(scope), records: view.refs };
}
