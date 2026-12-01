export const ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
export const HASH_RE = /^[0-9a-f]{64}$/;
export const UINT_RE = /^(0|[1-9][0-9]*)$/;
export const isId = (v) => typeof v === "string" && ID_RE.test(v);
export const isHash = (v) => typeof v === "string" && HASH_RE.test(v);
export const isUInt = (v) => typeof v === "string" && UINT_RE.test(v);
