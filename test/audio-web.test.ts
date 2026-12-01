/** M19-T03 + M23-T03 — advanced audio intelligence + web runtime profile.
 * Real pinned engines throughout: faster-whisper + librosa in the venv,
 * flite TTS fixture synthesis, GSAP 3.15.1 inline, real Chromium via
 * playwright-core with emulated prefers-reduced-motion.
 */
import { describe, expect, it, beforeAll } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { probeAudioStack, transcribe, beatMap, applyCorrection, audioPython } from "../src/audio/intelligence.js";
import { buildWebArtifact, verifyWeb, webAccepted, WEB_CAPABILITY, type WebProfileSpec } from "../src/web/profile.js";
import { runApproved } from "../src/security/exec.js";
import { MotionError } from "../src/errors.js";

const require = createRequire(import.meta.url);
const ENV = ["PATH", "HOME", "TMPDIR", "VIRTUAL_ENV", "HF_HOME", "XDG_CACHE_HOME"];
const FIX = join(__dirname, "..", "scripts", "make_fixtures.py");
const dir = mkdtempSync(join(tmpdir(), "audio-web-"));

async function fixture(cmd: string[]): Promise<Record<string, unknown>> {
  const r = await runApproved({ binary: audioPython(), env: ENV }, [FIX, ...cmd]);
  expect(r.code).toBe(0);
  return JSON.parse(r.stdout);
}

const sec = (r: { num: string; den: string }) => Number(r.num) / Number(r.den);

describe("M19-T03 advanced audio intelligence", () => {
  it("probes the pinned local stack (librosa + faster-whisper)", async () => {
    const p = await probeAudioStack();
    expect(p.available).toBe(true);
    expect(p.librosa).toMatch(/^\d+\.\d+/);
    expect(p.faster_whisper).toMatch(/^\d+\.\d+/);
  });

  it("positive: known click-track cue timestamps within approved tolerance", async () => {
    const fx = await fixture(["clicks", join(dir, "clicks.wav"), "1.0", "0.5", "9"]);
    const truth = fx.ground_truth_beats as number[];
    const m = await beatMap(join(dir, "clicks.wav"));
    expect(m.advisory).toBe(true);
    expect(m.tempo).toBeGreaterThan(110);
    expect(m.tempo).toBeLessThan(130);
    // every detected onset lands within 50ms of a real click, and all 9 found
    expect(m.onsets.length).toBe(9);
    for (const [i, o] of m.onsets.entries()) expect(Math.abs(sec(o.at) - truth[i])).toBeLessThan(0.05);
    // advisory through and through — candidates, never facts
    for (const c of [...m.beats, ...m.onsets]) {
      expect(c.status).toBe("candidate");
      expect(c.advisory).toBe(true);
    }
  });

  it("positive: ASR transcript carries word timings + confidences", async () => {
    await fixture(["speech", join(dir, "speech.wav"), "the quick brown fox jumps over the lazy dog"]);
    const t = await transcribe(join(dir, "speech.wav"));
    const text = t.segments.map((s) => s.text).join(" ").toLowerCase();
    expect(text).toContain("quick");
    expect(text).toContain("lazy");
    expect(text).toContain("dog");
    const words = t.segments.flatMap((s) => s.words);
    expect(words.length).toBeGreaterThanOrEqual(8);
    for (const w of words) {
      expect(w.confidence).not.toBeNull();
      expect(w.confidence).toBeGreaterThan(0);
      expect(w.status).toBe("candidate");
      expect(sec(w.at)).toBeGreaterThanOrEqual(0);
    }
  });

  it("negative: low confidence is never silently accepted as fact", async () => {
    // flite's robotic render of "fox" scored p≈0.24 — real low-confidence data
    const t = await transcribe(join(dir, "speech.wav"));
    expect(t.needsReview).toBe(true);
    const weak = t.segments.flatMap((s) => s.words).filter((w) => (w.confidence ?? 1) < 0.5);
    expect(weak.length).toBeGreaterThan(0);
    expect(weak.every((w) => w.status === "candidate")).toBe(true);
    // noise fixture: nothing to say — review, not hallucinated content
    await fixture(["noise", join(dir, "noise.wav"), "1.5"]);
    const n = await transcribe(join(dir, "noise.wav"));
    const spoken = n.segments.flatMap((s) => s.words).filter((w) => (w.confidence ?? 0) >= 0.9);
    expect(spoken.length).toBe(0);
  });

  it("human correction is the only candidate→confirmed path", async () => {
    const m = await beatMap(join(dir, "clicks.wav"));
    const cue = m.onsets[0];
    const fixed = applyCorrection(cue, { num: "1", den: "1" }, "operator:syro");
    expect(fixed.status).toBe("confirmed");
    expect((fixed as any).correctedBy).toBe("operator:syro");
    expect(sec((fixed as any).correctedFrom)).toBeCloseTo(sec(cue.at), 3); // machine value preserved
    expect(() => applyCorrection(cue, { num: "1", den: "1" }, "")).toThrow(MotionError);
  });
});

describe("M23-T03 web runtime profile", () => {
  const spec: WebProfileSpec = {
    id: "web-fixture-1",
    title: "Reveal Fixture",
    lang: "en",
    durationSeconds: 3,
    width: 640,
    height: 360,
    elements: [
      { id: "el-a", label: "First panel", start: 0, duration: 0.8, motion: "fade-in" },
      { id: "el-b", label: "Second panel", start: 1, duration: 0.8, motion: "slide-up" },
    ],
    budget: { maxInlineBytes: 3 * 1024 * 1024, maxExternalBytes: 0 },
  };
  const gsapSource = readFileSync(require.resolve("gsap/dist/gsap.min.js"), "utf8");
  const artifact = buildWebArtifact(spec, { gsapSource });
  // Resolve the newest cached chromium revision — cache contents drift with
  // whichever playwright-core version populated them; any real chromium binary
  // satisfies the emulation check. Missing cache fails loudly (never skipped).
  const pwCache = join(homedir(), ".cache/ms-playwright");
  const CHROME = (() => {
    const revs = readdirSync(pwCache)
      .filter((d) => d.startsWith("chromium-"))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    for (const rev of revs) {
      for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const candidate = join(pwCache, rev, sub);
        if (existsSync(candidate)) return candidate;
      }
    }
    throw new Error(`no chromium binary under ${pwCache} — install via playwright-core cli`);
  })();

  it("builds a self-contained artifact with the declared web capability", () => {
    expect(artifact.profile.capability).toBe(WEB_CAPABILITY);
    expect(artifact.profile.reducedMotion).toBe("instant-final");
    expect(artifact.html).toContain("prefers-reduced-motion: reduce");
    expect(artifact.html).toContain("window.__timelines");
    expect(artifact.html).not.toMatch(/src="https?:/); // inline runtime, no network
  });

  it("positive: verifyWeb accepts a web-interactive receipt", () => {
    const findings = verifyWeb(artifact, { capability: WEB_CAPABILITY });
    expect(findings.map((f) => [f.check, f.ok])).toEqual(findings.map((f) => [f.check, true]));
    expect(webAccepted(findings)).toBe(true);
  });

  it("negative: a video-only receipt is not reused for web acceptance", () => {
    const findings = verifyWeb(artifact, { capability: "forge-motion/rendered-mp4@1" });
    expect(webAccepted(findings)).toBe(false);
    expect(findings.find((f) => f.check === "capability")?.ok).toBe(false);
  });

  it("negative: undeclared externals and nondeterminism are findings", () => {
    const dirty = buildWebArtifact(
      { ...spec, externals: ["https://cdn.example.com/gsap.min.js"] },
      { gsapSrc: "https://cdn.example.com/gsap.min.js" },
    );
    dirty.html = dirty.html.replace("</body>", '<script src="https://evil.example.com/x.js"></script><script>Date.now()</script></body>');
    const findings = verifyWeb(dirty, { capability: WEB_CAPABILITY });
    expect(findings.find((f) => f.check === "externals-declared")?.ok).toBe(false);
    expect(findings.find((f) => f.check === "undeclared-code")?.ok).toBe(false);
  });

  it("gsapSrc must be declared in spec.externals", () => {
    expect(() => buildWebArtifact(spec, { gsapSrc: "https://cdn.example.com/gsap.min.js" })).toThrow(MotionError);
    expect(() => buildWebArtifact({ ...spec, elements: [{ id: "x", label: "x", start: 2.5, duration: 1, motion: "fade-in" }] }, { gsapSource })).toThrow(MotionError);
  });

  it("positive: approved web fixture respects reduced motion (real Chromium)", async () => {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ executablePath: CHROME, args: ["--no-sandbox"] });
    try {
      const reduced = await browser.newContext({ reducedMotion: "reduce" });
      const page = await reduced.newPage();
      await page.setContent(artifact.html, { waitUntil: "load" });
      await page.waitForFunction(() => (document.documentElement.dataset as any).motionState !== "init");
      expect(await page.evaluate(() => document.documentElement.dataset.motionState)).toBe("reduced");
      // reduced mode = final state instantly, no tween in flight
      expect(await page.evaluate(() => (window as any).motion.reduced())).toBe(true);
      expect(await page.evaluate(() => getComputedStyle(document.getElementById("el-a")!).opacity)).toBe("1");
      expect(await page.evaluate(() => (window as any).__timelines.root.progress())).toBe(1);
      await reduced.close();

      const normal = await browser.newContext({ reducedMotion: "no-preference" });
      const p2 = await normal.newPage();
      await p2.setContent(artifact.html, { waitUntil: "load" });
      await p2.waitForFunction(() => (document.documentElement.dataset as any).motionState !== "init");
      expect(await p2.evaluate(() => document.documentElement.dataset.motionState)).toBe("full");
      // deterministic seek: mid-fade state at t=0.4 differs from final
      await p2.evaluate(() => (window as any).motion.seek(0.4));
      const mid = parseFloat(await p2.evaluate(() => getComputedStyle(document.getElementById("el-a")!).opacity));
      expect(mid).toBeGreaterThan(0);
      expect(mid).toBeLessThan(1);
      await p2.evaluate(() => (window as any).motion.seek(2.5));
      expect(await p2.evaluate(() => getComputedStyle(document.getElementById("el-b")!).opacity)).toBe("1");
      await normal.close();
    } finally {
      await browser.close();
    }
  }, 60_000);
});
