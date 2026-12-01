/** M22-T01 — canonical queries.
 * CLI and browser both read this — the accepted head, active jobs and
 * accepted refs at read time, never a cached or optimistic view. */
import { requireAction } from "../authority/authorize.js";
/** Read the accepted state for a scope — same result for CLI and browser. */
export function inspect(port, actor, scope) {
    requireAction(port.policy(scope), actor, scope, "read", port.now());
    const view = port.read();
    return { head: view.head, jobs: port.jobs(scope), records: view.refs };
}
