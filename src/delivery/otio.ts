/*
<MODULE_CONTRACT>
<purpose>otio — M23-T02 — one-way editorial handoff within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M23-T02 — one-way editorial handoff.
 * Export-only: this module serializes the cut to OTIO with relative media
 * paths — there is deliberately no import path (a handoff never flows
 * back). Supported: hard-cut video/audio ranges as ExternalReference
 * clips with rational source ranges, markers as OTIO markers. Everything
 * else lands in the loss report — an unmaterialized clip becomes a Gap
 * AND a listed loss, never a silent drop. The chosen editor is probed
 * with the real opentimelineio runtime, not a JSON assumption.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runApproved } from "../security/exec.js";
import { MotionError } from "../errors.js";
import type { AudioClip, Clip, Cut } from "../domain/records.js";

export interface OtioLoss {
  item: string;
  feature: string;
  action: "gap" | "reported";
  detail: string;
}

const rt = (frames: bigint, fps: number) => ({ OTIO_SCHEMA: "RationalTime.1", rate: fps, value: Number(frames) });
const range = (start: bigint, end: bigint, fps: number) => ({
  OTIO_SCHEMA: "TimeRange.1",
  start_time: rt(start, fps),
  duration: rt(end - start, fps),
});

export interface OtioExport {
  json: string;
  losses: OtioLoss[];
  durationSeconds: number;
  clipCount: number;
}

/** Resolve a cut clip's media to a relative package path; null when the
 *  material isn't part of the package (→ Gap + listed loss). */
export type MediaResolver = (clip: { id: string; kind: "video" | "audio" }) => string | null;

export function exportOtio(cut: Cut, mediaFor: MediaResolver): OtioExport {
  const fps = Number(BigInt(cut.profile.rate.num)) / Number(BigInt(cut.profile.rate.den));
  const losses: OtioLoss[] = [];
  const framesPerSec = Number(cut.profile.rate.num) / Number(cut.profile.rate.den);

  const vItems: unknown[] = [];
  for (const c of cut.video) {
    const path = mediaFor({ id: c.id, kind: "video" });
    const s = BigInt(c.destination.start), e = BigInt(c.destination.end);
    const srcS = BigInt(c.source.start), srcE = BigInt(c.source.end);
    if (!path) {
      vItems.push({ OTIO_SCHEMA: "Gap.1", name: c.id, source_range: range(s, e, framesPerSec) });
      losses.push({ item: c.id, feature: "material", action: "gap", detail: "clip media not materialized in package — exported as Gap, never silently dropped" });
      continue;
    }
    vItems.push({
      OTIO_SCHEMA: "Clip.1", name: c.id,
      media_reference: { OTIO_SCHEMA: "ExternalReference.1", target_url: path, available_range: range(srcS, srcE, framesPerSec) },
      source_range: range(0n, e - s, framesPerSec),
    });
  }
  const aItems: unknown[] = [];
  for (const [i, a] of cut.audio.entries()) {
    const path = mediaFor({ id: `audio-${i}`, kind: "audio" });
    const s = BigInt(a.destination_samples.start), e = BigInt(a.destination_samples.end);
    const ss = BigInt(a.source_samples.start), se = BigInt(a.source_samples.end);
    const sr = cut.profile.sample_rate;
    if (!path) {
      aItems.push({ OTIO_SCHEMA: "Gap.1", name: `audio-${i}`, source_range: range(s, e, sr) });
      losses.push({ item: `audio-${i}`, feature: "material", action: "gap", detail: "audio media not materialized — exported as Gap" });
      continue;
    }
    aItems.push({
      OTIO_SCHEMA: "Clip.1", name: `audio-${i}`,
      media_reference: { OTIO_SCHEMA: "ExternalReference.1", target_url: path, available_range: range(ss, se, sr) },
      source_range: range(s, e, sr),
    });
    if (a.gain_millidb !== 0)
      losses.push({ item: `audio-${i}`, feature: "gain", action: "reported", detail: `clip gain ${a.gain_millidb} millidB has no OTIO base-schema mapping — bake or reproduce in editor` });
  }
  const markers = cut.markers.map((m) => ({
    OTIO_SCHEMA: "Marker.2", name: m.label, marked_range: range(BigInt(m.frame), BigInt(m.frame) + 1n, framesPerSec),
  }));
  const doc = {
    OTIO_SCHEMA: "Timeline.1",
    name: cut.id,
    global_start_time: rt(0n, framesPerSec),
    tracks: {
      OTIO_SCHEMA: "Stack.1",
      children: [
        { OTIO_SCHEMA: "Track.1", name: "V1", kind: "Video", children: vItems },
        { OTIO_SCHEMA: "Track.1", name: "A1", kind: "Audio", children: aItems },
      ],
      markers,
    },
    metadata: { forge_motion: { exported: true, one_way: true } },
  };
  return {
    json: JSON.stringify(doc, null, 2),
    losses,
    durationSeconds: Number(BigInt(cut.frames)) / framesPerSec,
    clipCount: vItems.length + aItems.length,
  };
}

export interface EditorProbe {
  available: boolean;
  python?: string;
  version?: string;
  durationSeconds?: number;
  clips?: string[];
}

/** Probe the chosen editor's OTIO runtime: parse the exported timeline
 *  with real opentimelineio and report duration + clip order. */
export async function probeEditorLoad(json: string, python?: string): Promise<EditorProbe> {
  const candidates = python ? [python] : ["/tmp/otio-venv/bin/python", "python3"];
  for (const py of candidates) {
    const probe = await runApproved({ binary: py, env: ["PATH", "HOME", "TMPDIR", "VIRTUAL_ENV"], dataArgs: ["-c"] }, [
      "-c", "import opentimelineio as o; print(o.__version__)",
    ], { timeoutMs: 30_000 });
    if (probe.code !== 0) continue;
    const dir = mkdtempSync(join(tmpdir(), "fm-otio-"));
    try {
      const file = join(dir, "timeline.otio");
      writeFileSync(file, json);
      const r = await runApproved({ binary: py, env: ["PATH", "HOME", "TMPDIR", "VIRTUAL_ENV"], dataArgs: ["-c"] }, [
        "-c",
        `import json,sys,opentimelineio as o\nt=o.adapters.read_from_file(sys.argv[1])\nv=t.tracks[0]\ndur=t.duration()\nprint(json.dumps({"d":dur.to_seconds(),"clips":[c.name for c in v]}))`,
        file,
      ], { timeoutMs: 60_000 });
      if (r.code !== 0) throw new MotionError("IO_FAILED", `editor probe failed: ${r.stderr.slice(-300)}`);
      const parsed = JSON.parse(r.stdout.trim().split("\n").pop()!) as { d: number; clips: string[] };
      return { available: true, python: py, version: probe.stdout.trim(), durationSeconds: parsed.d, clips: parsed.clips };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { available: false };
}
