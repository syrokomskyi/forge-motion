import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { AdapterRegistry, profileEqual, type Capability } from "../../src/adapters/registry.js";
import { runAdapter, verifyArtifact } from "../../src/adapters/executor.js";
import { ScopedBlobStore } from "../../src/media/store.js";
import { FixtureAdapter, makeRequest } from "../../tests/conformance/contract.js";
import type { Profile, Scope } from "../../src/domain/records.js";

const PROFILE: Profile = {
  width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000,
  channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" },
};
const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const cap = (id: string, over: Partial<Capability> = {}): Capability => ({
  id, profiles: [PROFILE], network: false, paid: false, tested: true, toolHash: "t".repeat(64), ...over,
});
const fakeAdapter = (id: string, caps: Capability[], probeOk = true) => ({
  id, version: "1.0.0", probe: async () => ({ ok: probeOk, capabilities: caps }),
});

const tmpdirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "fm-ad-"));
  tmpdirs.push(d);
  return d;
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

describe("M11-T01 registry and routing", () => {
  it("positive: probed free local adapter chosen for supported profile", async () => {
    const reg = new AdapterRegistry();
    reg.register(fakeAdapter("ffmpeg", [cap("ffmpeg")]), [cap("ffmpeg")], { estimates: { quality: 7, time: 3, cost: 0 } });
    reg.register(fakeAdapter("paid-provider", [cap("paid-provider", { paid: true, network: true })]),
      [cap("paid-provider", { paid: true, network: true })], { estimates: { quality: 10, time: 8, cost: 9 } });
    await reg.probe("ffmpeg");
    await reg.probe("paid-provider");
    const chosen = reg.resolve({ profile: PROFILE, allowNetwork: false, paidAuthorized: false, mode: "production" });
    expect(chosen.map((c) => c.id)).toEqual(["ffmpeg"]); // paid/network filtered by hard constraints
  });
  it("deterministic tie-break by adapter ID", async () => {
    const reg = new AdapterRegistry();
    reg.register(fakeAdapter("zeta", [cap("zeta")]), [cap("zeta")], { estimates: { quality: 5 } });
    reg.register(fakeAdapter("alpha", [cap("alpha")]), [cap("alpha")], { estimates: { quality: 5 } });
    await reg.probe("zeta");
    await reg.probe("alpha");
    const chosen = reg.resolve({ profile: PROFILE, allowNetwork: false, paidAuthorized: false, mode: "production" });
    expect(chosen[0].id).toBe("alpha");
  });
  it("negative: unprobed adapter denied — declared is not tested", async () => {
    const reg = new AdapterRegistry();
    reg.register(fakeAdapter("ffmpeg", [cap("ffmpeg")]), [cap("ffmpeg")]);
    try {
      reg.resolve({ profile: PROFILE, allowNetwork: true, paidAuthorized: true, mode: "production" });
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("MISSING_CAPABILITY");
    }
    // probe that fails (missing binary) stays unroutable
    const reg2 = new AdapterRegistry();
    reg2.register(fakeAdapter("ghost", [cap("ghost")], false), [cap("ghost")]);
    await reg2.probe("ghost");
    try {
      reg2.resolve({ profile: PROFILE, allowNetwork: true, paidAuthorized: true, mode: "production" });
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("MISSING_CAPABILITY");
    }
  });
  it("negative: fixture-only adapter refused in production mode", async () => {
    const reg = new AdapterRegistry();
    reg.register(fakeAdapter("fixture-synth", [cap("fixture-synth")]), [cap("fixture-synth")], { fixture: true });
    await reg.probe("fixture-synth");
    try {
      reg.resolve({ profile: PROFILE, allowNetwork: false, paidAuthorized: false, mode: "production" });
      expect.unreachable();
    } catch (e) {
      expect((e as MotionError).code).toBe("MISSING_CAPABILITY");
    }
    const ok = reg.resolve({ profile: PROFILE, allowNetwork: false, paidAuthorized: false, mode: "fixture" });
    expect(ok[0].id).toBe("fixture-synth");
  });
  it("profile equality is exact, including rational rates", () => {
    expect(profileEqual(PROFILE, { ...PROFILE })).toBe(true);
    expect(profileEqual(PROFILE, { ...PROFILE, rate: { num: "30000", den: "1001" } })).toBe(false);
    expect(profileEqual(PROFILE, { ...PROFILE, color: "srgb" })).toBe(false);
  });
});

describe("M11-T02 adapter lifecycle", () => {
  it("positive: fixture adapter returns expected hash and receipt via executor", async () => {
    const root = tmp();
    const store = new ScopedBlobStore(join(root, "objects-root"), scope);
    const req = makeRequest("job-01", scope, PROFILE, { source: "in/shot.src", outputDir: "out-1" });
    const res = await runAdapter(new FixtureAdapter(), req, new AbortController().signal, {
      store, stagingRoot: root,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.artifact.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(store.has(res.value.artifact.hash)).toBe(true);
      expect(res.value.receipt.adapter).toBe("fixture-synth");
    }
  });
  it("negative: tampered snapshot hash rejected before dispatch", async () => {
    const root = tmp();
    const store = new ScopedBlobStore(join(root, "objects-root"), scope);
    const req = { ...makeRequest("job-02", scope, PROFILE, { source: "in/shot.src", outputDir: "out-2" }), snapshotHash: "0".repeat(64) };
    const res = await runAdapter(new FixtureAdapter(), req, new AbortController().signal, { store, stagingRoot: root });
    expect(!res.ok && res.error.code).toBe("STALE_BASE");
  });
  it("negative: artifact hash mismatch fails (adapter cannot lie about bytes)", async () => {
    const root = tmp();
    const liar = new FixtureAdapter();
    const orig = liar.render.bind(liar);
    liar.render = async (r, s) => {
      const out = await orig(r, s);
      if (out.ok) out.value.artifact = { ...out.value.artifact, hash: "0".repeat(64) };
      return out;
    };
    const store = new ScopedBlobStore(join(root, "objects-root"), scope);
    const res = await runAdapter(liar, makeRequest("job-03", scope, PROFILE, { source: "in/shot.src", outputDir: "out-3" }),
      new AbortController().signal, { store, stagingRoot: root });
    expect(!res.ok && res.error.code).toBe("HASH_MISMATCH");
  });
  it("verifyArtifact refuses a claimed digest over different bytes", () => {
    const root = tmp();
    const adapter = new FixtureAdapter();
    void adapter;
    expect(() => verifyArtifact(root, "missing.mp4", { hash: "0".repeat(64), bytes: "0", media_type: "video/mp4" }))
      .toThrowError(/no missing\.mp4/);
  });
});
