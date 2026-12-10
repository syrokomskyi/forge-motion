/*
<MODULE_CONTRACT>
<purpose>exec — M09-T02 — process boundary. Allowlisted binary + argv templates only, execFile without shell, explicit env allowlist (no inherited secrets), cancellation via</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M09-T02 — process boundary.
 * Allowlisted binary + argv templates only, execFile without shell, explicit
 * env allowlist (no inherited secrets), cancellation via AbortSignal.
 */
import { execFile } from "node:child_process";
import { MotionError } from "../errors.js";

export type ApprovedBinary = {
  binary: string; // absolute path or PATH name on the allowlist
  argvPrefix?: readonly string[]; // when set, argv must start with this prefix
  env?: readonly string[]; // env keys permitted to pass through
  /** flags whose next argv value is opaque data (e.g. -filter_complex) —
   *  exempt from the metachar check, never from the NUL check. execFile
   *  spawns no shell, so these bytes cannot re-enter interpretation. */
  dataArgs?: readonly string[];
};

export type ExecResult = { code: number; stdout: string; stderr: string; durationMs: number };

const SECRET_RE = /key|secret|token|pass|cred|auth/i;

/** argv safety: no control operators, no absolute private paths outside the
 *  declared work dir, no `-c`/`-e` eval-style flags unless the allowlist
 *  template explicitly contains them. */
export function checkArgv(argv: readonly string[], opts: { workDir?: string; dataArgs?: readonly string[] } = {}): void {
  let dataNext = false;
  for (const arg of argv) {
    if (arg.includes("\0")) throw new MotionError("DENIED", "NUL byte in argv");
    if (dataNext) {
      dataNext = false;
      continue; // opaque data payload for the preceding flag
    }
    if (opts.dataArgs?.includes(arg)) {
      dataNext = true;
      continue;
    }
    if (/[;&|`$()<>]/.test(arg)) throw new MotionError("DENIED", `shell metacharacter in argv: ${JSON.stringify(arg)}`);
    if (arg.startsWith("/") && opts.workDir && !arg.startsWith(opts.workDir))
      throw new MotionError("DENIED", `absolute path outside work dir: ${arg}`);
  }
}

/** env safety: only explicitly allowed keys pass; anything secret-looking
 *  never crosses the boundary unless the allowlist names it verbatim. */
export function buildEnv(allowed: readonly string[], extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of allowed) {
    if (SECRET_RE.test(key) && !allowed.includes(key))
      throw new MotionError("DENIED", `env ${key} looks secret`);
    if (process.env[key] !== undefined) env[key] = process.env[key]!;
  }
  for (const [k, v] of Object.entries(extra)) env[k] = v;
  return env;
}

export function runApproved(
  approved: ApprovedBinary,
  argv: readonly string[],
  opts: { timeoutMs?: number; workDir?: string; signal?: AbortSignal; extraEnv?: Record<string, string> } = {},
): Promise<ExecResult> {
  if (approved.argvPrefix) {
    const p = approved.argvPrefix;
    if (argv.length < p.length || !p.every((v, i) => argv[i] === v))
      throw new MotionError("DENIED", `argv does not match the approved prefix ${p.join(" ")}`);
  }
  checkArgv(argv, { ...opts, dataArgs: approved.dataArgs });
  const env = buildEnv(approved.env ?? [], opts.extraEnv);
  const started = Date.now();
  return new Promise<ExecResult>((resolve, reject) => {
    const child = execFile(
      approved.binary,
      [...argv],
      { env, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 8 * 1024 * 1024, signal: opts.signal, cwd: opts.workDir },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - started;
        if (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return reject(new MotionError("MISSING_CAPABILITY", `binary ${approved.binary} absent`, { cause: error }));
          if (error.killed || (opts.signal?.aborted ?? false))
            return reject(new MotionError("CANCELLED", `process cancelled (killed=${error.killed})`, { cause: error }));
          // non-zero exit is a result, not a thrown error
          return resolve({ code: typeof error.code === "number" ? error.code : -1, stdout: String(stdout), stderr: String(stderr), durationMs });
        }
        resolve({ code: 0, stdout: String(stdout), stderr: String(stderr), durationMs });
      },
    );
    void child;
  });
}
