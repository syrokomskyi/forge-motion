import { err, ok } from "../errors.js";
export function createGovernancePort(ctx) {
    return {
        async principal() {
            let name;
            try {
                name = (await ctx.git.exec(["config", "user.name"])).trim();
            }
            catch (e) {
                return err("CORE_GAP", `trusted principal unresolvable: ${e instanceof Error ? e.message : String(e)}`);
            }
            if (!name)
                return err("DENIED", "trusted principal unresolvable: empty git user.name");
            return ok({ id: `human:${name}`, kind: "human" });
        },
        authorize(input) {
            const { grant, action, now } = input;
            if (!grant)
                return err("DENIED", `no grant for action ${action}`);
            const expiry = Date.parse(grant.expiresAt);
            if (Number.isNaN(expiry))
                return err("INVALID_SCHEMA", `grant expiry unparseable: ${grant.expiresAt}`);
            if (expiry <= now.getTime())
                return err("DENIED", `grant expired at ${grant.expiresAt}`);
            if (!grant.actions.includes(action))
                return err("DENIED", `action ${action} not in grant`);
            return ok({ authorityReceipt: grant.authorityReceipt });
        },
        async journalTail(count) {
            try {
                return await ctx.forgeState.journal.tail(count);
            }
            catch {
                return [];
            }
        },
        async consultEvidence(nodeId, inputDigest) {
            return ctx.evidence.consult(nodeId, inputDigest);
        },
    };
}
