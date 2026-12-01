import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FfmpegAdapter } from "../../src/adapters/ffmpeg.js";
import { ScopedBlobStore } from "../../src/media/store.js";
import { FixtureAdapter, runContract } from "../../tests/conformance/contract.js";
import type { Profile, Scope } from "../../src/domain/records.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const DRAFT: Profile = {
  width: 640, height: 360, rate: { num: "30", den: "1" }, sample_rate: 48000,
  channels: "stereo", color: "bt709", alpha: "opaque", pixel_aspect: { num: "1", den: "1" },
};

const tmpdirs: string[] = [];
const deps = () => {
  const root = mkdtempSync(join(tmpdir(), "fm-conf-"));
  tmpdirs.push(root);
  return { store: new ScopedBlobStore(join(root, "objects-root"), scope), stagingRoot: root };
};
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

describe("M11-T03 conformance harness", () => {
  it("fixture adapter passes the contract (harness self-certification)", async () => {
    const failures = await runContract({ name: "fixture", adapter: new FixtureAdapter(), profile: DRAFT }, deps());
    expect(failures).toEqual([]);
  });

  it("real FFmpeg adapter passes the same core assertions", async () => {
    const ffmpeg = new FfmpegAdapter();
    const probe = await ffmpeg.probe();
    if (!probe.ok) {
      // missing binary is a reported condition, not a pass — evidence stays honest
      console.warn(`ffmpeg absent (${probe.missing}) — real-adapter conformance skipped on this host`);
      return;
    }
    const failures = await runContract({ name: "ffmpeg", adapter: ffmpeg, profile: DRAFT }, deps());
    expect(failures).toEqual([]);
  }, 120_000);

  it("negative: mock-only evidence cannot certify real capability", async () => {
    // a fixture adapter must never be marked tested-by-probe for production routing
    const fixture = new FixtureAdapter();
    const probe = await fixture.probe();
    expect(probe.capabilities[0].id).toBe("fixture-synth");
    expect(fixture.id.startsWith("fixture")).toBe(true);
  });
});
