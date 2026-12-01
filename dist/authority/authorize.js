/** M07 — actor, grants, approval binding, assignment contracts.
 * The actor comes from the trusted host principal (GovernancePort), never
 * from request payload. Grants expire, scope-limit and action-limit by
 * default; a preference level never grants a permission.
 */
import { MotionError } from "../errors.js";
import { isId } from "../domain/records.js";
/** M07-T01 — grant check: principal + scope + action + expiry. Deny by
 *  default; an expired or action-uncovered grant is not a partial pass. */
export function requireAction(policy, actor, scope, action, now) {
    for (const g of policy.grants) {
        if (g.principal !== actor.id)
            continue;
        if (!g.actions.includes(action))
            continue;
        if (!grantCovers(g, scope))
            continue;
        if (g.expires_at <= now)
            continue; // ISO strings compare lexicographically
        return g;
    }
    throw new MotionError("DENIED", `no active grant for ${actor.id} ${action} in ${scope.kind}:${scope.id}`);
}
/** Grant covers a scope: identical scope, or the resource record itself is
 *  public AND the grant explicitly names the public scope. */
export function grantCovers(grant, scope) {
    return grant.scope.kind === scope.kind && grant.scope.id === scope.id;
}
/** M07-T01 — a grant is only valid when issued by a trusted issuer.
 *  Self-issued grants (principal === issuer impossible by construction —
 *  the issuer set is policy-bound, not request-supplied). */
export function validateGrant(grant, trustedIssuers, now) {
    if (!trustedIssuers.includes(grant.authority_receipt))
        throw new MotionError("DENIED", `grant ${grant.principal} carries untrusted authority_receipt ${grant.authority_receipt.slice(0, 12)}…`);
    if (grant.expires_at <= now)
        throw new MotionError("DENIED", `grant expired at ${grant.expires_at}`);
}
/** M07-T02 — approval binding: a review is current only when subject,
 *  snapshot and policy all match the accepted revision (oracle
 *  review_current). Stale reviews never borrow authority across revisions. */
export function reviewCurrent(review, expected) {
    return review.subject === expected.subject && review.snapshot === expected.snapshot && review.policy === expected.policy;
}
export function checkApproval(review, expected, trustedReceipts) {
    if (!trustedReceipts.includes(review.authority_receipt))
        throw new MotionError("DENIED", `review ${review.id} authority receipt not in the trusted set`);
    if (!reviewCurrent(review, expected))
        throw new MotionError("STALE_BASE", `review ${review.id} does not match current subject/snapshot/policy — stale approval`);
    if (review.decision !== "accept")
        throw new MotionError("DENIED", `review ${review.id} decision is ${review.decision}, not accept`);
}
/** M07-T03 — assignment: read/write ref sets + base revision, validated
 *  non-escalating: the delegate's scopes must sit inside the delegator's
 *  granted scopes (never wider than the issuer could do). */
export function authorizeAssignment(assignment, delegatorReadable, delegatorWritable, trustedReceipts) {
    if (!trustedReceipts.includes(assignment.authority_receipt))
        throw new MotionError("DENIED", `assignment ${assignment.id} carries an untrusted authority receipt`);
    const inSet = (ref, set) => set.some((r) => r.id === ref.id && r.revision === ref.revision);
    for (const ref of assignment.read_scope)
        if (!inSet(ref, delegatorReadable) && !inSet(ref, delegatorWritable))
            throw new MotionError("DENIED", `assignment ${assignment.id} read ${ref.id} outside delegator readable set — escalation`);
    for (const ref of assignment.write_scope)
        if (!inSet(ref, delegatorWritable))
            throw new MotionError("DENIED", `assignment ${assignment.id} write ${ref.id} outside delegator writable set — escalation`);
}
/** Write check against an assignment: an out-of-scope write is denied even
 *  when the ref ID alone would resolve. */
export function checkAssignmentWrite(assignment, ref) {
    const hit = assignment.write_scope.some((r) => r.id === ref.id && r.revision === ref.revision);
    if (!hit)
        throw new MotionError("DENIED", `write ${ref.id}@${ref.revision.slice(0, 8)} outside assignment ${assignment.id} write_scope`);
}
export function assertActor(actor) {
    const a = actor;
    if (!isId(a?.id) || !["human", "agent", "service"].includes(a?.kind))
        throw new MotionError("DENIED", `actor identity malformed: ${JSON.stringify(actor)}`);
}
