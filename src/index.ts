/*
<MODULE_CONTRACT>
<purpose>index — the public surface barrel of the forge-motion package, re-exporting the governance port, error types and domain records for consumers.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

export { createGovernancePort } from "./integration/governance.ts";
export type { GovernancePort, MotionGrant, MotionPrincipal, MotionAction } from "./integration/governance.ts";
export { MotionError, ok, err } from "./errors.ts";
export type { ErrorCode, Result } from "./errors.ts";
