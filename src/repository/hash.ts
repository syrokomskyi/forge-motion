/*
<MODULE_CONTRACT>
<purpose>hash — M05-T01 base — canonical byte form + revision digest</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M05-T01 base — canonical byte form + revision digest.
 * Revision = SHA-256 over canonical JSON: keys sorted recursively, no
 * whitespace, undefined dropped, bigint serialized as decimal string.
 * The digest is computed over the record CONTENT — the revision field itself
 * is never part of a record (refs carry {id, revision} externally).
 */
import { createHash } from "node:crypto";

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("non-finite number in canonical form");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  if (value === undefined) return "null";
  throw new TypeError(`uncanonical value type ${typeof value}`);
}

export function canonicalBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalJson(value));
}

export function sha256Hex(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return createHash("sha256").update(bytes).digest("hex");
}

/** Revision of a stored record = SHA-256 of its canonical content. */
export function revisionOf(record: unknown): string {
  return sha256Hex(canonicalBytes(record));
}
