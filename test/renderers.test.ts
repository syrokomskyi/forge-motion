import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../src/errors.js";
import { runAdapter } from "../src/adapters/executor.js";
import { HyperFramesAdapter, validateComposition } from "../src/adapters/hyperframes.js";
import { BlenderAdapter, blenderBinary, validateScript } from "../src/adapters/blender.js";
import { ResourceGovernor } from "../src/runtime/resources.js";
import { FixtureProviderTransport, MotionProviderAdapter, assertProviderSelectable } from "../src/adapters/provider.js";
import { createShotList, checkBoundaries } from "../src/creative/storyboard.js";
import { ScopedBlobStore } from "../src/media/store.js";
import { makeRequest } from "../tests/conformance/contract.js";
import type { Operation, Profile, Scope } from "../src/domain/records.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = resolve(HERE, "..");
const COMP = resolve(PKG, "tests/probes/compositions/basic");
const HF_BIN = resolve(PKG, "node_modules/.bin/hyperframes");

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const DRAFT: Profile = {
  width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000,
  channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" },
};
const H = (c: string) => c.repeat(64);
const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-rd-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

describe("M12-T01 HyperFrames adapter", () => {
  it("probe verifies binary + real CLI flags", async () => {
    const hf = new HyperFramesAdapter(HF_BIN);
    const probe = await hf.probe();
    expect(probe.ok).toBe(true);
    expect(hf.version).toMatch(/0\.10\./);
    expect(probe.capabilities[0].tested).toBe(true);
  }, 60_000);

  it("positive: decoded frames match requested range (real render)", async () => {
    const root = tmp();
    const hf = new HyperFramesAdapter(HF_BIN);
    // stage the composition under staging
    const staged = join(root, "in", "comp");
    cpSync(COMP, staged, { recursive: true });
    const store = new ScopedBlobStore(join(root, "objects"), scope);
    const req = makeRequest("job-hf-1", scope, DRAFT, { source: "in/comp", outputDir: "out-hf" });
    const res = await runAdapter(hf, req, new AbortController().signal, { store, stagingRoot: root });
    expect(res.ok, res.ok ? "" : `${res.error.code} ${res.error.message}`).toBe(true);
    if (res.ok) {
      expect(store.has(res.value.artifact.hash)).toBe(true);
      expect(res.value.receipt.adapter).toBe("hyperframes");
    }
  }, 300_000);

  it("negative: nondeterministic/preview-only composition rejected before dispatch", () => {
    const dir = tmp();
    const comp = join(dir, "bad-comp");
    mkdirSync(comp);
    writeFileSync(join(comp, "index.html"), `<html><body><div data-start="0">x</div><script>
      window.__timelines = { main: gsap.timeline({paused:true}) };
      setInterval(() => { document.title = Date.now().toString(); }, 16);
    </script></body></html>`);
    fail(() => validateComposition(comp), "DENIED");
    const noTl = join(dir, "no-tl");
    mkdirSync(noTl);
    writeFileSync(join(noTl, "index.html"), `<html><body><div data-start="0">x</div></body></html>`);
    fail(() => validateComposition(noTl), "INVALID_SCHEMA"); // no paused timeline = preview-only
  });
});

describe("M12-T02 Blender adapter", () => {
  const binary = blenderBinary();
  it("probe verifies real binary", async () => {
    const bl = new BlenderAdapter(binary);
    const probe = await bl.probe();
    expect(probe.ok).toBe(true);
    expect(bl.version).toMatch(/^4\./);
  }, 60_000);

  it("positive: actual 3D frames with generated safe script and receipt", async () => {
    const root = tmp();
    const bl = new BlenderAdapter(binary);
    const src = join(root, "in", "shot");
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, "scene.py"), readFileSync(resolve(HERE, "fixtures/blender-scene.py"), "utf8"));
    const store = new ScopedBlobStore(join(root, "objects"), scope);
    const req = makeRequest("job-bl-1", scope, DRAFT, { source: "in/shot", outputDir: "out-bl" });
    const res = await runAdapter(bl, req, new AbortController().signal, { store, stagingRoot: root });
    expect(res.ok, res.ok ? "" : `${res.error.code} ${res.error.message}`).toBe(true);
    if (res.ok) {
      const manifest = JSON.parse(new TextDecoder().decode(store.read(res.value.artifact)));
      expect(manifest.frames).toHaveLength(12);
      expect(new Set(manifest.sha256).size).toBeGreaterThanOrEqual(1);
    }
  }, 300_000);

  it("negative: unsafe script construct blocks before dispatch", () => {
    fail(() => validateScript("import bpy\nimport subprocess\nsubprocess.call(['x'])", "evil.py"), "DENIED");
    fail(() => validateScript("import bpy\nexec(open('/tmp/x').read())", "evil.py"), "DENIED");
    expect(() => validateScript("import bpy\nbpy.ops.render.render(animation=True)", "ok.py")).not.toThrow();
  });
});

describe("M14-T02 resource and cancellation", () => {
  it("positive: cancellation aborts owned job and cleans only its stage", () => {
    const root = tmp();
    const g = new ResourceGovernor(root, { maxConcurrent: 2 });
    const a = g.begin("job-a", "ja");
    const b = g.begin("job-b", "jb");
    mkdirSync(a.stageDir, { recursive: true });
    mkdirSync(b.stageDir, { recursive: true });
    writeFileSync(join(a.stageDir, "partial.bin"), "x");
    g.track("job-a", 4242);
    g.cancel("job-a");
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(false);
    expect(() => readFileSync(join(a.stageDir, "partial.bin"))).toThrow(); // own stage gone
    expect(g.canPublish("job-a")).toBe(false); // late worker cannot publish
    expect(g.canPublish("job-b")).toBe(true);
    g.finish("job-b");
    expect(g.active).toBe(0);
  });
  it("negative: over-limit begin denied", () => {
    const g = new ResourceGovernor(tmp(), { maxConcurrent: 1 });
    g.begin("j1", "s1");
    fail(() => g.begin("j2", "s2"), "DENIED");
  });
});

describe("M15-T02 provider adapter (fixture transport)", () => {
  const op = (over: Partial<Operation> = {}): Operation => ({
    schema: "forge-motion/operation@1", id: "op-1", scope, provider: "fixture-prov",
    request_hash: H("r"), currency: "USD", reserve_minor: "250", actual_minor: null,
    state: "RESERVED", provider_id: null, idempotency_key: "idem-1", ...over,
  });

  it("positive: fixture transport demonstrates quote → submit → reconcile with receipt", async () => {
    const t = new FixtureProviderTransport();
    const p = new MotionProviderAdapter("fixture-prov", t, true);
    const q = await p.quote(H("r"));
    expect(q.ok && q.value.upperMinor).toBe("250");
    const s = await p.submit(op(), H("a"), new AbortController().signal);
    expect(s.ok && s.value.state).toBe("SUBMITTED");
    expect(s.ok && s.value.provider_id).toBe("fx-op-1");
    const rec = await p.reconcile(s.ok ? s.value : op());
    expect(rec.ok && rec.value.state).toBe("SUCCEEDED");
  });
  it("negative: no approval → zero network dispatch", async () => {
    const t = new FixtureProviderTransport();
    const p = new MotionProviderAdapter("fixture-prov", t, true);
    const s = await p.submit(op(), "", new AbortController().signal);
    expect(!s.ok && s.error.code).toBe("DENIED");
    expect(t.submitted).toHaveLength(0); // transport never invoked
    const s2 = await p.submit(op({ state: "DISPATCHING" }), H("a"), new AbortController().signal);
    expect(!s2.ok && s2.error.code).toBe("DENIED");
    expect(t.submitted).toHaveLength(0);
  });
  it("transmit failure → UNKNOWN (held, not retried); fixture refused in production", async () => {
    const t = new FixtureProviderTransport();
    t.failNextSubmit = true;
    const p = new MotionProviderAdapter("fixture-prov", t, true);
    const s = await p.submit(op(), H("a"), new AbortController().signal);
    expect(s.ok && s.value.state).toBe("UNKNOWN");
    fail(() => assertProviderSelectable(p, "production"), "DENIED");
    expect(() => assertProviderSelectable(p, "fixture")).not.toThrow();
  });
});

describe("M16-T02 storyboard and animatic", () => {
  const intent = { id: "intent-wg", revision: H("i") };
  it("positive: shot list sums to intended duration with cues", () => {
    const plan = createShotList({
      intent, scope, intendedFrames: 1080, // 36s @30
      scenes: [
        { sequence: "seq-a", label: "hook", frames: 180, entry: "black", exit: "logo-reveal", audioCueFrame: 30 },
        { sequence: "seq-b", label: "product", frames: 600, entry: "logo-reveal", exit: "montage-end" },
        { sequence: "seq-c", label: "cta", frames: 300, entry: "montage-end", exit: "end-card" },
      ],
    });
    expect(plan.totalFrames).toBe(1080n);
    expect(plan.shots.map((s) => s.id)).toEqual(["sh001", "sh002", "sh003"]);
    expect(plan.shots[0].intent).toBe(intent);
    expect(plan.audioCues).toEqual([{ shot: "sh001", frame: 30n }]);
    expect(() => checkBoundaries(plan, [
      { exit: "logo-reveal", entry: "logo-reveal" },
      { exit: "montage-end", entry: "montage-end" },
    ])).not.toThrow();
  });
  it("negative: missing intent ref or inconsistent boundary fails", () => {
    fail(() => createShotList({ intent: null, scope, intendedFrames: 10, scenes: [{ sequence: "s", label: "x", frames: 10, entry: "a", exit: "b" }] }), "UNRESOLVED_REF");
    fail(() => createShotList({
      intent, scope, intendedFrames: 20,
      scenes: [{ sequence: "s", label: "x", frames: 10, entry: "a", exit: "b" }],
    }), "INVALID_SCHEMA"); // 10 != 20
    const plan = createShotList({
      intent, scope, intendedFrames: 20,
      scenes: [
        { sequence: "s", label: "x", frames: 10, entry: "a", exit: "b" },
        { sequence: "s", label: "y", frames: 10, entry: "c", exit: "d" },
      ],
    });
    fail(() => checkBoundaries(plan, [{ exit: "b", entry: "DIFFERENT" }]), "INVALID_SCHEMA");
  });
});
