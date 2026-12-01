/** Wire scalar formats — foundation layer (schema/time/hash).
 * These are contract-fixed scalar shapes from contracts/records.schema.json,
 * not domain semantics: every layer may depend on them, they depend on nothing
 * above errors/ in the direction graph. domain/records.ts re-exports them for
 * the wire record types; validators in outer layers may import either path.
 */
export type Id = string;
export type Hash = string;
export type UInt = string;
export type Positive = string;
export type Path = string;
export type Rate = { num: Positive; den: Positive };
export type Ref = { id: Id; revision: Hash };

export const ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
export const HASH_RE = /^[0-9a-f]{64}$/;
export const UINT_RE = /^(0|[1-9][0-9]*)$/;

export const isId = (v: unknown): v is Id => typeof v === "string" && ID_RE.test(v);
export const isHash = (v: unknown): v is Hash => typeof v === "string" && HASH_RE.test(v);
export const isUInt = (v: unknown): v is UInt => typeof v === "string" && UINT_RE.test(v);
