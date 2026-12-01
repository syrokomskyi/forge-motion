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
