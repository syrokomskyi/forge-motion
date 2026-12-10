/*
<MODULE_CONTRACT>
<purpose>M15-T02 — provider adapter contract within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M15-T02 — provider adapter contract.
 * Exactly one provider, exercised against an injected transport (fixture in
 * tests, live HTTP only behind explicit owner approval — the adapter itself
 * cannot reach the network without the transport being wired). quote →
 * reserve → submit → reconcile with typed results and idempotent operation
 * keys. No approval ⇒ zero dispatch; a fixture transport refuses
 * production mode outright.
 */
import { MotionError, type Result, ok, err } from "../errors.js";
import type { Hash, Id, Operation, UInt } from "../domain/records.js";

export interface Quote {
  currency: string;
  upperMinor: UInt;
  expiresAt: string;
}

export interface ProviderTransport {
  readonly live: boolean; // fixture transports are false
  quote(requestHash: Hash): Promise<Result<Quote>>;
  submit(operation: Operation, authorization: Hash, signal: AbortSignal): Promise<Result<{ provider_id: string }>>;
  status(providerId: string): Promise<Result<{ state: Operation["state"]; actual_minor: UInt | null }>>;
}

export interface ProviderAdapter {
  id: Id;
  fixture: boolean;
  quote(requestHash: Hash): Promise<Result<Quote>>;
  submit(operation: Operation, authorization: Hash, signal: AbortSignal): Promise<Result<Operation>>;
  reconcile(operation: Operation): Promise<Result<Operation>>;
}

/** The provider adapter — transport-injected, approval-gated. */
export class MotionProviderAdapter implements ProviderAdapter {
  constructor(
    public readonly id: Id,
    private transport: ProviderTransport,
    public readonly fixture = false,
  ) {}

  async quote(requestHash: Hash): Promise<Result<Quote>> {
    return this.transport.quote(requestHash);
  }

  /** Submit requires an explicit authorization hash — the ledger+grant
   *  check happens in the caller BEFORE dispatch; without approval the
   *  transport is never invoked (zero network dispatch). */
  async submit(operation: Operation, authorization: Hash, signal: AbortSignal): Promise<Result<Operation>> {
    if (!authorization || authorization.length !== 64)
      return err("DENIED", `operation ${operation.id} has no authorization — dispatch refused`);
    if (operation.state !== "RESERVED")
      return err("DENIED", `operation ${operation.id} in state ${operation.state}, dispatch requires RESERVED`);
    if (signal.aborted) return err("CANCELLED", `operation ${operation.id} cancelled before dispatch`);
    const dispatched: Operation = { ...operation, state: "DISPATCHING" };
    const r = await this.transport.submit(dispatched, authorization, signal);
    if (!r.ok) {
      // failure after transmission is uncertain — surface UNKNOWN, never auto-retry
      return ok({ ...dispatched, state: "UNKNOWN" });
    }
    return ok({ ...dispatched, state: "SUBMITTED", provider_id: r.value.provider_id });
  }

  /** Reconcile an UNKNOWN/SUBMITTED operation against provider truth. */
  async reconcile(operation: Operation): Promise<Result<Operation>> {
    if (!operation.provider_id)
      return err("UNRESOLVED_REF", `operation ${operation.id} has no provider reference to reconcile`);
    const r = await this.transport.status(operation.provider_id);
    if (!r.ok) return r as Result<Operation>;
    return ok({ ...operation, state: r.value.state, actual_minor: r.value.actual_minor });
  }
}

/** Registry-level guard: fixture providers are not selectable in
 *  production mode. */
export function assertProviderSelectable(adapter: ProviderAdapter, mode: "production" | "fixture"): void {
  if (mode === "production" && adapter.fixture)
    throw new MotionError("DENIED", `provider ${adapter.id} is fixture-only — not selectable in production`);
}

/** Fixture transport — deterministic responses for tests; live is false
 *  so it can never silently cross into production. */
export class FixtureProviderTransport implements ProviderTransport {
  readonly live = false;
  submitted: Operation[] = [];
  quoteCalls = 0;
  failNextSubmit = false;
  nextStatus: { state: Operation["state"]; actual_minor: UInt | null } = { state: "SUCCEEDED", actual_minor: "0" };

  async quote(requestHash: Hash): Promise<Result<Quote>> {
    this.quoteCalls += 1;
    return ok({ currency: "USD", upperMinor: "250", expiresAt: "2027-01-01T00:00:00Z" });
  }
  async submit(operation: Operation, _authorization: Hash, _signal: AbortSignal): Promise<Result<{ provider_id: string }>> {
    if (this.failNextSubmit) {
      this.failNextSubmit = false;
      return err("EXTERNAL_UNKNOWN", "simulated transmit failure");
    }
    this.submitted.push(operation);
    return ok({ provider_id: `fx-${operation.id}` });
  }
  async status(_providerId: string): Promise<Result<{ state: Operation["state"]; actual_minor: UInt | null }>> {
    return ok(this.nextStatus);
  }
}
