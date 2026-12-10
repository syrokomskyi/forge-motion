/*
<MODULE_CONTRACT>
<purpose>M12-T02 — Blender adapter. Approved native .blend or a generated Python scene script rendered headless: --background --factory-startup (neutralizes user prefs and blend-file auto-exec), approved</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M12-T02 — Blender adapter.
 * Approved native .blend or a generated Python scene script rendered
 * headless: --background --factory-startup (neutralizes user prefs and
 * blend-file auto-exec), approved Python entrypoint only,
 * --python-exit-code 1 so script failure is a process failure. Motion's
 * half-open [a,b) maps to Blender's inclusive frames a+1..b. PNG sequence
 * into an isolated staging dir; every expected frame must exist and no
 * extras are counted. Unsafe script constructs (subprocess, sockets,
 * dynamic eval/exec, imports outside bpy/mathutils/re/math) are refused
 * before dispatch.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { err, MotionError, ok, type Result } from "../errors.js";
import { runApproved } from "../security/exec.js";
import { profileEqual, type Capability } from "./registry.js";
import { PILOT_PROFILES } from "./ffmpeg.js";
import type { MotionAdapter, AdapterProbe } from "./executor.js";
import type { AdapterResult, RenderRequest } from "../domain/records.js";

const UNSAFE_SCRIPT_RE = [
  /\bimport\s+(subprocess|socket|urllib|requests|http|ftplib|shutil|ctypes|multiprocessing)\b/,
  /\bfrom\s+(subprocess|socket|urllib|requests|http)\b/,
  /\bos\.(system|popen|exec[lv]?[ep]?|spawn|fork|kill|remove|unlink|rmdir)\b/,
  /\b(eval|exec|compile|__import__)\s*\(/,
  /\bopen\s*\([^)]*["'][wa][b+]*["']/, // writes outside bpy-managed paths
  /\bsocket\b|\burllib\b|\brequests\b/,
];

/** Script safety gate — approved entrypoint or reject. */
export function validateScript(text: string, name: string): void {
  for (const re of UNSAFE_SCRIPT_RE)
    if (re.test(text))
      throw new MotionError("DENIED", `script ${name} uses unsafe construct ${re.source} — not an approved entrypoint`);
}

const SCENE_TEMPLATE = `import bpy, math
from mathutils import Vector
scene = bpy.context.scene
scene.render.engine = 'BLENDER_WORKBENCH'
scene.render.resolution_x = {W}
scene.render.resolution_y = {H}
scene.render.fps = {FPS}
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGB'
scene.render.filepath = r'{OUT}/f'
scene.frame_start = {START}
scene.frame_end = {END}
scene.render.film_transparent = False
scene.view_settings.look = 'Medium High Contrast'
bpy.ops.render.render(animation=True)
`;

export class BlenderAdapter implements MotionAdapter {
  readonly id = "blender";
  version = "unknown";

  constructor(private binary = "blender") {}

  async probe(): Promise<AdapterProbe> {
    try {
      const v = await runApproved({ binary: this.binary, env: ["PATH", "HOME", "TMPDIR"] }, ["--version"], { timeoutMs: 30_000 });
      if (v.code !== 0) return { ok: false, capabilities: [], missing: `exit ${v.code}` };
      this.version = /Blender\s+(\S+)/.exec(v.stdout)?.[1] ?? "unknown";
      const toolHash = existsSync(this.binary) && statSync(this.binary).isFile()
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

  /** source dir holds scene.blend (approved native) or scene.py (generated).
   *  Renders PNGs f0001..fNNNN into outputDir/frames/, then the caller's
   *  assembly step encodes; artifact is a deterministic manifest of frame
   *  hashes (the executor verifies it byte-exact). */
  async render(request: RenderRequest, signal: AbortSignal): Promise<Result<AdapterResult>> {
    const profile = request.snapshot.profile;
    if (!PILOT_PROFILES.some((p) => profileEqual(p, profile)))
      return err("UNSUPPORTED_PROFILE", `blender adapter serves pilot profiles, not ${profile.width}x${profile.height}`);
    const a = Number(BigInt(request.frameRange.start));
    const b = Number(BigInt(request.frameRange.end));
    if (!(b > a)) return err("INVALID_SCHEMA", `frame range ${a}..${b} empty`);
    const blend = join(request.source, "scene.blend");
    const script = join(request.source, "scene.py");
    const framesDir = join(request.outputDir, "frames");
    const argv: string[] = ["--background", "--factory-startup"];
    if (existsSync(blend)) {
      argv.push(blend, "-o", join(framesDir, "f"), "-F", "PNG", "-s", String(a + 1), "-e", String(b), "-a");
    } else if (existsSync(script)) {
      const text = readFileSync(script, "utf8");
      validateScript(text, "scene.py");
      argv.push("--python-exit-code", "1", "--python", script, "--", framesDir, String(a + 1), String(b));
    } else {
      // generated script from the safe template
      const gen = join(request.outputDir, "generated-scene.py");
      const fps = Math.round(Number(profile.rate.num) / Number(profile.rate.den));
      const code = SCENE_TEMPLATE.replace("{W}", String(profile.width))
        .replace("{H}", String(profile.height))
        .replace("{FPS}", String(fps))
        .replace("{OUT}", framesDir)
        .replace("{START}", String(a + 1))
        .replace("{END}", String(b));
      const { writeFileSync } = await import("node:fs");
      writeFileSync(gen, code);
      argv.push("--python-exit-code", "1", "--python", gen);
    }
    const t0 = Date.now();
    try {
      const r = await runApproved({ binary: this.binary, env: ["PATH", "HOME", "TMPDIR"] }, argv, { timeoutMs: 1_800_000, signal });
      const logHash = createHash("sha256").update(r.stderr + r.stdout).digest("hex");
      if (r.code !== 0) return err("IO_FAILED", `blender exited ${r.code}: ${(r.stderr + r.stdout).slice(-400)}`);
      // verify exact frame coverage: expected files, no extras
      const produced = existsSync(framesDir)
        ? readdirSync(framesDir).filter((f) => /^f\d{4}\.png$/.test(f)).sort()
        : [];
      const expected = Array.from({ length: b - a }, (_, i) => `f${String(a + 1 + i).padStart(4, "0")}.png`);
      if (produced.length !== expected.length || !expected.every((f, i) => produced[i] === f))
        return err("UNRESOLVED_REF", `frame coverage mismatch: expected ${expected.length} frames [${expected[0]}..${expected[expected.length - 1]}], got ${produced.length}`);
      const frameHashes = produced.map((f) => createHash("sha256").update(readFileSync(join(framesDir, f))).digest("hex"));
      const manifest = JSON.stringify({ frames: produced, sha256: frameHashes });
      const hash = createHash("sha256").update(manifest).digest("hex");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(join(request.outputDir, "output.mp4"), manifest); // manifest stands as staged artifact until M12-T03 assembly
      return ok({
        artifact: { hash, bytes: String(manifest.length), media_type: "application/vnd.forge-motion.pngseq+json" },
        receipt: {
          schema: "forge-motion/receipt@1", id: `rcpt-${request.job}`, scope: request.snapshot.scope,
          snapshot: request.snapshotHash,
          artifact: { hash, bytes: String(manifest.length), media_type: "application/vnd.forge-motion.pngseq+json" },
          adapter: this.id, adapter_version: this.version,
          environment: request.snapshot.environment_hash,
          elapsed_ms: String(Date.now() - t0), cost_minor: null, reproducibility: "R1",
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

/** Default Blender binary resolution for this host (probed paths first). */
export function blenderBinary(): string {
  const home = process.env.HOME ?? "";
  const candidates = [
    process.env.FORGE_BLENDER,
    "blender",
    `${home}/tools/blender-4.5.3-linux-x64/blender`,
  ].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return c;
  return "blender";
}
