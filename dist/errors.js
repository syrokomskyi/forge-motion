export class MotionError extends Error {
    code;
    retryable;
    details;
    constructor(code, message, opts) {
        super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
        this.name = "MotionError";
        this.code = code;
        this.retryable = opts?.retryable ?? false;
        this.details = opts?.details;
    }
}
export const ok = (value) => ({ ok: true, value });
export const err = (code, message, opts) => ({
    ok: false,
    error: new MotionError(code, message, opts),
});
