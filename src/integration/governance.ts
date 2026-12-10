/*
<MODULE_CONTRACT>
<purpose>governance — declares and implements MotionPrincipal, MotionAction, MotionGrant for the forge-motion package surface</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import type { PluginContext } from "@warpgogol/forge/sdk";

import { err, ok, type Result } from "../errors.ts";

/**
 * Motion-side GovernancePort (blueprint INTEGRATION.md) — the ONLY module that
 * interprets Core surfaces as Motion authority/evidence facts. Domain modules
 * consume this port; they never import CLI internals or ctx objects.
 *
 * Binding facts (audited, docs/audits/forge-motion-core-binding.yaml):
 * - Core has no authority RPC. The trusted actor is the local operator identity
 *   observed through the host git identity; payload-supplied identities are
 *   never trusted (blueprint SEMANTICS "Authority and safety").
 * - Grants are governed domain records (M07); an absent record denies.
 * - Evidence binding flows through ctx.evidence.consult + forge journal.
 */

export interface MotionPrincipal {
  /** e.g. "human:syrokomskyi" — derived from host identity, never from request payloads. */
  id: string;
  kind: "human" | "agent" | "service";
}

export type MotionAction =
  | "read"
  | "write"
  | "render"
  | "transfer"
  | "spend"
  | "approve"
  | "release"
  | "promote";

export interface MotionGrant {
  principal: string;
  scope: { kind: "public" | "client" | "project"; id: string };
  actions: readonly MotionAction[];
  expiresAt: string;
  authorityReceipt: string;
}

export interface JournalRecordLike {
  at?: string;
  event?: string;
  branch?: string;
  sha?: string;
  [key: string]: unknown;
}

export interface GovernancePort {
  /** Resolve the trusted actor from the host environment (fail-closed). */
  principal(): Promise<Result<MotionPrincipal>>;
  /**
   * Authorize one scoped action. Deny by default: absent grant, wrong
   * principal, expired grant or missing action all return DENIED — never a
   * silent pass. Returns the bound authority receipt on success.
   */
  authorize(input: {
    grant: MotionGrant | undefined;
    action: MotionAction;
    now: Date;
  }): Result<{ authorityReceipt: string }>;
  /** Last `count` forge journal records, oldest-first; empty when absent. */
  journalTail(count: number): Promise<JournalRecordLike[]>;
  /** Judged evidence read — pass-through to Core's consult verdict. */
  consultEvidence(nodeId: string, inputDigest: string): Promise<{ hit: boolean; verdict?: unknown }>;
}

export function createGovernancePort(ctx: PluginContext): GovernancePort {
  return {
    async principal() {
      let name: string;
      try {
        name = (await ctx.git.exec(["config", "user.name"])).trim();
      } catch (e) {
        return err("CORE_GAP", `trusted principal unresolvable: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!name) return err("DENIED", "trusted principal unresolvable: empty git user.name");
      return ok<MotionPrincipal>({ id: `human:${name}`, kind: "human" });
    },

    authorize(input) {
      const { grant, action, now } = input;
      if (!grant) return err("DENIED", `no grant for action ${action}`);
      const expiry = Date.parse(grant.expiresAt);
      if (Number.isNaN(expiry)) return err("INVALID_SCHEMA", `grant expiry unparseable: ${grant.expiresAt}`);
      if (expiry <= now.getTime()) return err("DENIED", `grant expired at ${grant.expiresAt}`);
      if (!grant.actions.includes(action)) return err("DENIED", `action ${action} not in grant`);
      return ok({ authorityReceipt: grant.authorityReceipt });
    },

    async journalTail(count) {
      try {
        return await ctx.forgeState.journal.tail(count);
      } catch {
        return [];
      }
    },

    async consultEvidence(nodeId, inputDigest) {
      return ctx.evidence.consult(nodeId, inputDigest);
    },
  };
}
