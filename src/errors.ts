/** Typed Motion error vocabulary — exact contract set (contracts/interfaces.ts ErrorCode). */
export type ErrorCode =
  | "INVALID_SCHEMA"
  | "UNRESOLVED_REF"
  | "STALE_BASE"
  | "DENIED"
  | "MISSING_CAPABILITY"
  | "UNSUPPORTED_PROFILE"
  | "RIGHTS_UNKNOWN"
  | "BUDGET_EXCEEDED"
  | "EXTERNAL_UNKNOWN"
  | "HASH_MISMATCH"
  | "CYCLE"
  | "IO_FAILED"
  | "CANCELLED"
  | "GATE_FAILED"
  | "CORE_GAP";

export class MotionError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly details?: unknown;
  constructor(code: ErrorCode, message: string, opts?: { retryable?: boolean; cause?: unknown; details?: unknown }) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "MotionError";
    this.code = code;
    this.retryable = opts?.retryable ?? false;
    this.details = opts?.details;
  }
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: MotionError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const err = <T>(code: ErrorCode, message: string, opts?: { retryable?: boolean }): Result<T> => ({
  ok: false,
  error: new MotionError(code, message, opts),
});
