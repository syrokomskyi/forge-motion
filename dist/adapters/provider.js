/** M15-T02 — provider adapter contract.
 * Exactly one provider, exercised against an injected transport (fixture in
 * tests, live HTTP only behind explicit owner approval — the adapter itself
 * cannot reach the network without the transport being wired). quote →
 * reserve → submit → reconcile with typed results and idempotent operation
 * keys. No approval ⇒ zero dispatch; a fixture transport refuses
 * production mode outright.
 */
import { MotionError, ok, err } from "../errors.js";
/** The provider adapter — transport-injected, approval-gated. */
export class MotionProviderAdapter {
    id;
    transport;
    fixture;
    constructor(id, transport, fixture = false) {
        this.id = id;
        this.transport = transport;
        this.fixture = fixture;
    }
    async quote(requestHash) {
        return this.transport.quote(requestHash);
    }
    /** Submit requires an explicit authorization hash — the ledger+grant
     *  check happens in the caller BEFORE dispatch; without approval the
     *  transport is never invoked (zero network dispatch). */
    async submit(operation, authorization, signal) {
        if (!authorization || authorization.length !== 64)
            return err("DENIED", `operation ${operation.id} has no authorization — dispatch refused`);
        if (operation.state !== "RESERVED")
            return err("DENIED", `operation ${operation.id} in state ${operation.state}, dispatch requires RESERVED`);
        if (signal.aborted)
            return err("CANCELLED", `operation ${operation.id} cancelled before dispatch`);
        const dispatched = { ...operation, state: "DISPATCHING" };
        const r = await this.transport.submit(dispatched, authorization, signal);
        if (!r.ok) {
            // failure after transmission is uncertain — surface UNKNOWN, never auto-retry
            return ok({ ...dispatched, state: "UNKNOWN" });
        }
        return ok({ ...dispatched, state: "SUBMITTED", provider_id: r.value.provider_id });
    }
    /** Reconcile an UNKNOWN/SUBMITTED operation against provider truth. */
    async reconcile(operation) {
        if (!operation.provider_id)
            return err("UNRESOLVED_REF", `operation ${operation.id} has no provider reference to reconcile`);
        const r = await this.transport.status(operation.provider_id);
        if (!r.ok)
            return r;
        return ok({ ...operation, state: r.value.state, actual_minor: r.value.actual_minor });
    }
}
/** Registry-level guard: fixture providers are not selectable in
 *  production mode. */
export function assertProviderSelectable(adapter, mode) {
    if (mode === "production" && adapter.fixture)
        throw new MotionError("DENIED", `provider ${adapter.id} is fixture-only — not selectable in production`);
}
/** Fixture transport — deterministic responses for tests; live is false
 *  so it can never silently cross into production. */
export class FixtureProviderTransport {
    live = false;
    submitted = [];
    quoteCalls = 0;
    failNextSubmit = false;
    nextStatus = { state: "SUCCEEDED", actual_minor: "0" };
    async quote(requestHash) {
        this.quoteCalls += 1;
        return ok({ currency: "USD", upperMinor: "250", expiresAt: "2027-01-01T00:00:00Z" });
    }
    async submit(operation, _authorization, _signal) {
        if (this.failNextSubmit) {
            this.failNextSubmit = false;
            return err("EXTERNAL_UNKNOWN", "simulated transmit failure");
        }
        this.submitted.push(operation);
        return ok({ provider_id: `fx-${operation.id}` });
    }
    async status(_providerId) {
        return ok(this.nextStatus);
    }
}
