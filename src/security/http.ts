/*
<MODULE_CONTRACT>
<purpose>http — M09-T03 — local browser security (Workbench boundary) within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M09-T03 — local browser security (Workbench boundary).
 * Random session token, loopback-only bind, Host/Origin/CSRF validation,
 * bounded request bodies, scoped artifact streaming. Local is not trusted
 * by default.
 */
import { randomBytes } from "node:crypto";
import { MotionError } from "../errors.js";
import { containedPath } from "../media/store.js";

export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);
export const BODY_LIMIT_BYTES = 8 * 1024 * 1024;

export function issueSession(): { token: string; issuedAt: string } {
  return { token: randomBytes(32).toString("hex"), issuedAt: new Date().toISOString() };
}

export function checkLoopbackBind(host: string): void {
  if (!LOOPBACK_HOSTS.has(host))
    throw new MotionError("DENIED", `workbench binds loopback only — ${host} refused`);
}

/** Host header must match the bound loopback authority (and port when set). */
export function checkHost(headerHost: string | undefined, boundAuthority: string): void {
  if (!headerHost || headerHost !== boundAuthority)
    throw new MotionError("DENIED", `host header ${JSON.stringify(headerHost)} does not match ${boundAuthority}`);
}

/** Origin must be absent (same-origin/navigation) or the loopback origin —
 *  anything else is a cross-origin write attempt. */
export function checkOrigin(origin: string | undefined, boundAuthority: string): void {
  if (origin === undefined) return;
  const allowed = [`http://${boundAuthority}`, `https://${boundAuthority}`];
  if (!allowed.includes(origin)) throw new MotionError("DENIED", `origin ${origin} is not the bound loopback authority`);
}

/** Mutating requests must carry the session token — CSRF by bearer equality
 *  (constant-time compare on equal-length buffers). */
export function checkCsrf(provided: string | undefined, sessionToken: string): void {
  if (!provided || provided.length !== sessionToken.length) throw new MotionError("DENIED", "missing or malformed session token");
  let diff = 0;
  for (let i = 0; i < provided.length; i++) diff |= provided.charCodeAt(i) ^ sessionToken.charCodeAt(i);
  if (diff !== 0) throw new MotionError("DENIED", "session token mismatch");
}

export function checkBodySize(contentLength: number | undefined, limit = BODY_LIMIT_BYTES): void {
  if (contentLength !== undefined && contentLength > limit)
    throw new MotionError("DENIED", `request body ${contentLength} exceeds ${limit}`);
}

/** Scoped artifact streaming — the only files served live under the
 *  declared media root; no arbitrary path endpoint exists by design, and
 *  this resolver is what a route must use. */
export function resolveStreamPath(mediaRoot: string, requestedRel: string): string {
  return containedPath(mediaRoot, requestedRel);
}
