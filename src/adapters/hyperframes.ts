/*
<MODULE_CONTRACT>
<purpose>M12-T01 — HyperFrames/GSAP adapter within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M12-T01 — HyperFrames/GSAP adapter.
 * Pinned executable, CLI flags verified against real `--help` output at
 * probe time. The composition contract is enforced before dispatch:
 * registered paused `window.__timelines`, `data-start` on timed elements,
 * and no Date.now/Math.random/network fetch — preview-only or wall-clock
 * animation is a hard failure, never rendered. Output is decoded via
 * ffprobe and the counted frames must equal the requested range.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { err, MotionError, ok, type Result } from "../errors.js";
import { runApproved } from "../security/exec.js";
import { probeMedia } from "../media/probe.js";
import { profileEqual, type Capability } from "./registry.js";
import { PILOT_PROFILES } from "./ffmpeg.js";
import type { MotionAdapter, AdapterProbe } from "./executor.js";
import type { AdapterResult, RenderRequest } from "../domain/records.js";

const NONDETERMINISTIC_RE = [
  /Date\.now\s*\(/, /new\s+Date\s*\(\s*\)/, /Math\.random\s*\(/,
  /performance\.now\s*\(/, /requestAnimationFrame\s*\(/,
  /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket\s*\(/,
];

/** Composition contract check — deterministic seekable timeline or reject. */
export function validateComposition(dir: string): { timed: number } {
  if (!existsSync(join(dir, "index.html")))
    throw new MotionError("INVALID_SCHEMA", `composition ${dir} lacks index.html`);
  const files = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /\.(html?|js|mjs|ts|css)$/.test(f) && statSync(join(dir, f)).isFile());
  let timed = 0;
  let registered = false;
  for (const f of files) {
    const text = readFileSync(join(dir, f), "utf8");
    for (const re of NONDETERMINISTIC_RE)
      if (re.test(text))
        throw new MotionError("DENIED", `composition ${f} uses nondeterministic API ${re.source} — wall-clock/random/network animation is not renderable`);
    if (/__timelines\s*[[.]/.test(text) && /paused\s*:\s*true/.test(text)) registered = true;
    timed += (text.match(/data-start\s*=/g) ?? []).length;
  }
  if (!registered)
    throw new MotionError("INVALID_SCHEMA", `composition ${dir} registers no paused window.__timelines — preview-only scenes cannot render deterministically`);
  if (!timed) throw new MotionError("INVALID_SCHEMA", `composition ${dir} has no data-start timed elements`);
  return { timed };
}

export class HyperFramesAdapter implements MotionAdapter {
  readonly id = "hyperframes";
  version = "unknown";
  private flags = new Set<string>();

  constructor(private binary = "hyperframes") {}

  private async cli(argv: readonly string[], timeoutMs: number, signal?: AbortSignal) {
    return runApproved({ binary: this.binary, env: ["PATH", "HOME", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME"] }, argv, {
      timeoutMs, signal,
    });
  }

  async probe(): Promise<AdapterProbe> {
    try {
      const v = await this.cli(["--version"], 20_000);
      if (v.code !== 0) return { ok: false, capabilities: [], missing: `exit ${v.code}` };
      this.version = v.stdout.trim().split("\n")[0] || "unknown";
      const help = await this.cli(["render", "--help"], 20_000);
      this.flags = new Set([...help.stdout.matchAll(/(?<=\s|^)--?[a-z][\w-]*/g)].map((m) => m[0]));
      for (const need of ["--end"])
        if (!this.flags.has(need)) return { ok: false, capabilities: [], missing: `render lacks ${need}` };
      const toolHash = existsSync(this.binary)
        ? createHash("sha256").update(readFileSync(this.binary)).digest("hex")
        : createHash("sha256").update(`on-path:${this.binary}:${this.version}`).digest("hex");
      return {
        ok: true,
        capabilities: PILOT_PROFILES.map((p) => ({ id: this.id, profiles: [p], network: false, paid: false, tested: true, toolHash })),
      };
    } catch (e) {
      if (e instanceof MotionError && e.code === "MISSING_CAPABILITY")
        return { ok: false, capabilities: [], missing: this.binary };
      throw e;
    }
  }

  /** frameRange [a,b) at profile rate → --start a/fps --end b/fps seconds. */
  async render(request: RenderRequest, signal: AbortSignal): Promise<Result<AdapterResult>> {
    const profile = request.snapshot.profile;
    if (!PILOT_PROFILES.some((p) => profileEqual(p, profile)))
      return err("UNSUPPORTED_PROFILE", `hyperframes adapter serves pilot profiles, not ${profile.width}x${profile.height}`);
    validateComposition(request.source);
    const fps = Number(profile.rate.num) / Number(profile.rate.den);
    const a = Number(BigInt(request.frameRange.start));
    const b = Number(BigInt(request.frameRange.end));
    if (!(b > a)) return err("INVALID_SCHEMA", `frame range ${a}..${b} empty`);
    if (a > 0 && !this.flags.has("--start"))
      return err("MISSING_CAPABILITY", "hyperframes render lacks --start — non-zero frame ranges unsupported");
    const out = join(request.outputDir, "output.mp4");
    const argv = [
      "render", request.source,
      "-f", String(fps), "--format", "mp4", "--sdr",
      "--start", (a / fps).toFixed(4), "--end", (b / fps).toFixed(4),
      "-w", "1", "-o", out,
    ];
    const t0 = Date.now();
    try {
      const r = await this.cli(argv, 600_000, signal);
      const logHash = createHash("sha256").update(r.stderr + r.stdout).digest("hex");
      if (r.code !== 0) return err("IO_FAILED", `hyperframes exited ${r.code}: ${(r.stderr + r.stdout).slice(-400)}`);
      if (!existsSync(out)) return err("UNRESOLVED_REF", "hyperframes produced no output file");
      // decoded truth: counted frames must equal the requested range
      const facts = await probeMedia(out);
      if (!facts.video) return err("IO_FAILED", "output has no video stream");
      if (facts.video.nb_read_frames !== b - a)
        return err("HASH_MISMATCH", `decoded ${facts.video.nb_read_frames} frames, requested ${b - a} — range not honored`);
      const bytes = readFileSync(out);
      const hash = createHash("sha256").update(bytes).digest("hex");
      return ok({
        artifact: { hash, bytes: String(bytes.length), media_type: "video/mp4" },
        receipt: {
          schema: "forge-motion/receipt@1", id: `rcpt-${request.job}`, scope: request.snapshot.scope,
          snapshot: request.snapshotHash,
          artifact: { hash, bytes: String(bytes.length), media_type: "video/mp4" },
          adapter: this.id, adapter_version: this.version,
          environment: request.snapshot.environment_hash,
          elapsed_ms: String(Date.now() - t0), cost_minor: null, reproducibility: "R4",
          receipt_profile: profile,
        } as AdapterResult["receipt"],
        logHash,
      });
    } catch (e) {
      if (e instanceof MotionError) return err(e.code, e.message);
      throw e;
    }
  }
}
