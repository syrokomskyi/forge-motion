#!/usr/bin/env node

/*
<MODULE_CONTRACT>
<purpose>run-probes — engine probe driver executing real renders verified by ffprobe with hashed receipts; a missing binary yields an explicit fail-closed receipt, never a skipped pass.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

// M02-T02 engine probes — real renders, ffprobe-verified, hashed receipts.
// Missing binary => explicit fail-closed receipt, never a skipped pass.
// Usage: node tests/probes/run-probes.mjs [engine ...]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const outDir = resolve(root, "tests/probes");
const artifacts = resolve(outDir, "artifacts");
mkdirSync(artifacts, { recursive: true });
mkdirSync(resolve(outDir, "receipts"), { recursive: true });

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const run = (bin, args, timeoutMs = 120_000) => {
  try {
    const stdout = execFileSync(bin, args, { timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, stdout: stdout.toString(), code: 0 };
  } catch (e) {
    return { ok: false, stdout: `${e.stdout ?? ""}${e.stderr ?? ""}${e.message}`, code: e.status ?? -1 };
  }
};

const which = (candidates) => candidates.find((c) => run("which", [c]).ok) ?? null;

function ffprobeJson(path) {
  const r = run("ffprobe", [
    "-v", "error", "-count_frames", "-select_streams", "v:0",
    "-show_entries", "stream=nb_read_frames,r_frame_rate,width,height,pix_fmt,codec_name",
    "-show_entries", "format=duration", "-of", "json", path,
  ]);
  return r.ok ? JSON.parse(r.stdout) : { error: r.stdout.slice(0, 400), code: r.code };
}

function receipt(engine, fields) {
  const rec = {
    schema: "forge-motion/engine-probe@1",
    task: "M02-T02",
    engine,
    probedAt: new Date().toISOString(),
    ...fields,
  };
  writeFileSync(resolve(outDir, "receipts", `${engine}.yaml`), stringify(rec));
  return rec;
}

function missingBinary(engine, candidates) {
  return receipt(engine, {
    status: "fail-closed",
    binary: null,
    candidates,
    error: `required binary absent: ${candidates.join("|")}`,
    limitation: "probe cannot produce output — the engine is unavailable, not unverified",
  });
}

// --- FFmpeg synthetic probe -------------------------------------------------
function probeFfmpeg() {
  const bin = which(["ffmpeg"]);
  if (!bin) return missingBinary("ffmpeg", ["ffmpeg"]);
  const ver = run(bin, ["-version"]).stdout.split("\n")[0];
  const mp4 = resolve(artifacts, "ffmpeg-synthetic.mp4");
  const gen = run(bin, [
    "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=24",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mp4,
  ]);
  if (!gen.ok)
    return receipt("ffmpeg", { status: "fail", binary: bin, version: ver, command: "lavfi testsrc+sine -> h264/aac", error: gen.stdout.slice(-600) });
  const probe = ffprobeJson(mp4);
  const frames = probe.streams?.[0]?.nb_read_frames;
  return receipt("ffmpeg", {
    status: frames === "24" ? "pass" : "fail",
    binary: bin,
    version: ver,
    command: "ffmpeg lavfi testsrc(320x240@24,1s)+sine(440Hz) -c:v libx264 -c:a aac",
    output: { path: "artifacts/ffmpeg-synthetic.mp4", sha256: shaFile(mp4) },
    ffprobe: probe,
    expected_frames: 24,
    decoded_frames: frames,
    limitation: "synthetic lavfi source only — no real-material claim",
  });
}

// --- Blender headless probe -------------------------------------------------
const BLENDER_SCENE = `
import bpy
bpy.ops.mesh.primitive_cube_add(location=(0,0,0))
scene = bpy.context.scene
scene.render.engine = 'BLENDER_WORKBENCH'
scene.render.resolution_x, scene.render.resolution_y = 320, 240
scene.render.fps = 24
scene.frame_start, scene.frame_end = 1, 12
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = '${"OUTDIR"}/blender-f'
scene.render.film_transparent = False
bpy.ops.render.render(animation=True)
`;

function probeBlender() {
  const bin = which(["blender", `${process.env.HOME}/tools/blender-4.5.3-linux-x64/blender`]);
  if (!bin) return missingBinary("blender", ["blender", "~/tools/blender-*/blender"]);
  const ver = run(bin, ["--version"]).stdout.split("\n")[0];
  const script = resolve(artifacts, "blender-scene.py");
  writeFileSync(script, BLENDER_SCENE.replace("OUTDIR", artifacts));
  const gen = run(bin, ["--background", "--python", script], 300_000);
  if (!gen.ok)
    return receipt("blender", { status: "fail", binary: bin, version: ver, error: gen.stdout.slice(-600) });
  const mp4 = resolve(artifacts, "blender-frames.mp4");
  const asm = run("ffmpeg", ["-y", "-framerate", "24", "-i", `${artifacts}/blender-f%04d.png`, "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4]);
  if (!asm.ok)
    return receipt("blender", { status: "fail", binary: bin, version: ver, error: `frame assembly: ${asm.stdout.slice(-400)}` });
  const probe = ffprobeJson(mp4);
  const frames = probe.streams?.[0]?.nb_read_frames;
  const frameHashes = [...Array(12)].map((_, i) => shaFile(`${artifacts}/blender-f${String(i + 1).padStart(4, "0")}.png`));
  return receipt("blender", {
    status: frames === "12" && new Set(frameHashes).size === 12 ? "pass" : "fail",
    binary: bin,
    version: ver,
    command: "blender --background --python (workbench engine, 12 PNG frames, 320x240@24)",
    engine_render: "BLENDER_WORKBENCH (CPU-safe; EEVEE/Cycles deferred to profile need)",
    output: { path: "artifacts/blender-frames.mp4", sha256: shaFile(mp4), frameSha256: frameHashes },
    ffprobe: probe,
    expected_frames: 12,
    decoded_frames: frames,
    distinct_frames: new Set(frameHashes).size,
    limitation: "workbench rasterizer only — no shading/lighting fidelity claim",
  });
}

// --- HyperFrames probe ------------------------------------------------------
function framemd5(path) {
  const r = run("ffmpeg", ["-i", path, "-map", "0:v:0", "-f", "framemd5", "-"]);
  return r.ok ? r.stdout : null;
}

function probeHyperframes() {
  const bin = which(["hyperframes", `${root}/node_modules/.bin/hyperframes`]);
  if (!bin) return missingBinary("hyperframes", ["hyperframes", "packages/forge-motion/node_modules/.bin/hyperframes"]);
  const ver = run(bin, ["--version"]);
  // Render the same composition twice — deterministic GSAP seek => identical frames.
  const comp = resolve(root, "tests/probes/compositions/basic");
  const args = ["render", comp, "-f", "24", "--end", "1", "-w", "1"];
  const a = run(bin, [...args, "-o", resolve(artifacts, "hyperframes-a.mp4")], 300_000);
  const b = run(bin, [...args, "-o", resolve(artifacts, "hyperframes-b.mp4")], 300_000);
  if (!a.ok || !b.ok)
    return receipt("hyperframes", {
      status: "fail", binary: bin, version: ver.stdout.split("\n")[0] || "unknown",
      command: `hyperframes ${args.join(" ")}`,
      error: `runA:${a.code} ${a.stdout.slice(-300)} | runB:${b.code} ${b.stdout.slice(-300)}`,
    });
  const outA = resolve(artifacts, "hyperframes-a.mp4");
  const outB = resolve(artifacts, "hyperframes-b.mp4");
  const probe = ffprobeJson(outA);
  const hashA = shaFile(outA);
  const hashB = shaFile(outB);
  const md5A = framemd5(outA);
  const md5B = framemd5(outB);
  const framesIdentical = md5A !== null && md5A === md5B;
  const frames = probe.streams?.[0]?.nb_read_frames;
  const pass = framesIdentical && frames === "24";
  return receipt("hyperframes", {
    status: pass ? "pass" : "fail",
    binary: bin,
    version: ver.stdout.split("\n")[0] || "unknown",
    command: "hyperframes render <dir> -f 24 --end 1 -w 1 (twice, same composition)",
    output: { pathA: "artifacts/hyperframes-a.mp4", pathB: "artifacts/hyperframes-b.mp4", sha256A: hashA, sha256B: hashB },
    ffprobe: probe,
    expected_frames: 24,
    decoded_frames: frames,
    deterministic_frames: framesIdentical,
    byte_identical: hashA === hashB,
    limitation: framesIdentical
      ? "framemd5-identical rerenders at this revision — GSAP seek determinism verified for this composition"
      : "rerendered frames differ — seek determinism NOT verified; container bytes alone cannot clear this",
  });
}

const probes = { ffmpeg: probeFfmpeg, blender: probeBlender, hyperframes: probeHyperframes };
const requested = process.argv.slice(2);
const names = requested.length ? requested : Object.keys(probes);
const results = [];
for (const name of names) {
  const r = probes[name]?.();
  results.push(r ?? { engine: name, status: "fail", error: "unknown probe" });
  console.log(`${name}: ${r.status}${r.error ? ` — ${String(r.error).split("\n")[0].slice(0, 140)}` : ""}`);
}
if (results.some((r) => r.status !== "pass")) process.exitCode = 1;
