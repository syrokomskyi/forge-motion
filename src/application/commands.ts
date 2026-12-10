/*
<MODULE_CONTRACT>
<purpose>commands — M22-T01 — governed command boundary within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M22-T01 — governed command boundary.
 * The only path mutations take: every command carries expectedHead and is
 * checked INSIDE the native integration lock — a stale or unauthorized
 * command returns a typed denial, never a partial apply. The actor is the
 * trusted host principal injected by the caller; request bodies never
 * carry identity.
 */
import { MotionError } from "../errors.js";
import { requireAction, authorizeAssignment, type Actor } from "../authority/authorize.js";
import { integrateChange, type HeadView, type IntegrationPort } from "../collaboration/changes.js";
import { releaseDecision } from "../verification/acceptance.js";
import { GateRegistry } from "../verification/contracts.js";
import type { Action, Assignment, Change, Command, GateResult, Hash, Id, JobNode, Policy, Ref, Release, Review, Scope } from "../domain/records.js";

export interface ApplicationPorts extends IntegrationPort {
  policy(scope: Scope): Policy;
  jobs(scope: Scope): JobNode[];
  cancelJob(job: Id, head: Hash): Hash; // returns new head; throws if terminal
  now(): string;
  trustedReceipts(): string[];
  delegatorSets(principal: Id): { readable: Ref[]; writable: Ref[] };
  /** Gate evidence for a release candidate at the current head. */
  releaseEvidence(scope: Scope, release: Release): {
    required: string[];
    results: GateResult[];
    versions: Record<string, string>;
    creativeReview?: Review;
  };
}

const ACTION_FOR: Record<Command["kind"], Action> = {
  review: "approve",
  "request-change": "write",
  "cancel-job": "write",
  assign: "write",
  release: "release",
};

export class MotionApplication {
  constructor(private port: ApplicationPorts) {}

  private headLocked<T>(expectedHead: Hash, scope: Scope, fn: (view: HeadView) => T): T {
    return this.port.underLock(() => {
      const view = this.port.read();
      if (view.head !== expectedHead)
        throw new MotionError("STALE_BASE", `expected head ${expectedHead.slice(0, 12)}… != accepted ${view.head.slice(0, 12)}… — refetch and resubmit`);
      return fn(view);
    });
  }

  execute(actor: Actor, scope: Scope, command: Command): Hash {
    const policy = this.port.policy(scope);
    requireAction(policy, actor, scope, ACTION_FOR[command.kind], this.port.now());
    switch (command.kind) {
      case "review":
        return this.headLocked(command.expectedHead, scope, () => {
          if (!this.port.trustedReceipts().includes(command.review.authority_receipt))
            throw new MotionError("DENIED", `review ${command.review.id} carries an untrusted authority receipt`);
          return this.port.appendDecision(command.review);
        });
      case "request-change":
        return this.port.underLock(() => integrateChange(this.port, command.change, command.expectedHead));
      case "cancel-job":
        return this.headLocked(command.expectedHead, scope, (view) => this.port.cancelJob(command.job, view.head));
      case "assign":
        return this.headLocked(command.expectedHead, scope, () => {
          const sets = this.port.delegatorSets(actor.id);
          authorizeAssignment(command.assignment, sets.readable, sets.writable, this.port.trustedReceipts());
          return this.port.appendDecision(command.assignment);
        });
      case "release":
        return this.headLocked(command.expectedHead, scope, (view) => {
          const ev = this.port.releaseEvidence(scope, command.release);
          const registry = new GateRegistry();
          for (const r of ev.results) registry.register(r);
          const expected = { subject: command.release.master.hash, snapshot: view.head, policy: this.port.policy(scope).id ?? view.head };
          const d = releaseDecision(ev.required, registry, expected, ev.versions, {
            authorized: true,
            creativeReview: ev.creativeReview,
          });
          if (!d.eligible)
            throw new MotionError("GATE_FAILED", `release not eligible: ${d.reasons.join(", ")}`, { retryable: false });
          return this.port.appendDecision(command.release);
        });
    }
  }
}
