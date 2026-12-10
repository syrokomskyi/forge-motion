/*
<MODULE_CONTRACT>
<purpose>M23-T03 — web runtime profile within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M23-T03 — web runtime profile.
 * Web deliverables are their OWN execution contract, not a render receipt:
 * interactive HTML with a paused GSAP root timeline on window.__timelines,
 * a deterministic seek API, and a hard reduced-motion contract (final state
 * instantly, no tween). verifyWeb enforces capability, budgets, a11y hooks
 * and determinism — a video-only receipt can never stand in for it.
 */
import { MotionError } from "../errors.js";

export type WebMotion = "fade-in" | "slide-up" | "scale-in";

export interface WebElement {
  id: string;
  /** accessible name — rendered as aria-label AND visible text */
  label: string;
  /** seconds — half-open like every other forge-motion range */
  start: number;
  duration: number;
  motion: WebMotion;
}

export interface WebProfileSpec {
  id: string;
  title: string;
  lang: string;
  durationSeconds: number;
  width: number;
  height: number;
  elements: WebElement[];
  /** declared external resources (script/style src). Anything else external
   *  found in the artifact is a verification finding. */
  externals?: string[];
  budget: { maxInlineBytes: number; maxExternalBytes: number };
}

export const WEB_CAPABILITY = "forge-motion/web-interactive@1";

export interface WebArtifact {
  html: string;
  profile: {
    capability: typeof WEB_CAPABILITY;
    spec: string;
    reducedMotion: "instant-final";
    budgets: WebProfileSpec["budget"];
    externals: string[];
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

const MOTION_FROM: Record<WebMotion, string> = {
  "fade-in": "autoAlpha: 0",
  "slide-up": "autoAlpha: 0, y: 40",
  "scale-in": "autoAlpha: 0, scale: 0.6",
};

/** Build a self-contained interactive artifact. `gsapSource` embeds the real
 *  GSAP runtime inline (preferred — zero network); otherwise an explicit
 *  `gsapSrc` URL must be declared in spec.externals. */
export function buildWebArtifact(spec: WebProfileSpec, opts: { gsapSource?: string; gsapSrc?: string } = {}): WebArtifact {
  if (!opts.gsapSource && !opts.gsapSrc)
    throw new MotionError("INVALID_SCHEMA", "web artifact requires an inline GSAP source or a declared gsapSrc");
  if (opts.gsapSrc && !(spec.externals ?? []).includes(opts.gsapSrc))
    throw new MotionError("DENIED", `gsapSrc ${opts.gsapSrc} not declared in spec.externals`);
  for (const el of spec.elements) {
    if (el.start < 0 || el.duration <= 0 || el.start + el.duration > spec.durationSeconds)
      throw new MotionError("INVALID_SCHEMA", `element ${el.id} outside composition duration`);
  }
  const tweenCalls = spec.elements
    .map(
      (el) =>
        `  tl.fromTo(document.getElementById(${JSON.stringify(el.id)}), {${MOTION_FROM[el.motion]}}, {autoAlpha: 1, y: 0, scale: 1, duration: ${el.duration}, ease: "power2.out"}, ${el.start});`,
    )
    .join("\n");
  const html = `<!DOCTYPE html>
<html lang="${esc(spec.lang)}" data-motion-state="init">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(spec.title)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #0b0d10; }
  main { position: relative; width: ${spec.width}px; height: ${spec.height}px; overflow: hidden; font-family: system-ui, sans-serif; }
  .clip { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #f2f4f8; }
  @media (prefers-reduced-motion: reduce) {
    .clip { transition: none !important; animation: none !important; }
  }
</style>
${opts.gsapSource ? `<script data-engine="gsap">\n${opts.gsapSource}\n</script>` : `<script data-engine="gsap" src="${esc(opts.gsapSrc!)}"></script>`}
</head>
<body>
<main role="main" aria-label="${esc(spec.title)}">
${spec.elements.map((el) => `  <div id="${esc(el.id)}" class="clip" role="region" aria-label="${esc(el.label)}" data-start="${el.start}" data-duration="${el.duration}">${esc(el.label)}</div>`).join("\n")}
</main>
<script data-motion-runtime>
// forge-motion web runtime — deterministic, seekable, reduced-motion safe.
window.__timelines = window.__timelines || {};
var tl = gsap.timeline({ paused: true });
window.__timelines["root"] = tl;
${tweenCalls}
var RM = window.matchMedia("(prefers-reduced-motion: reduce)");
function applyMotionMode() {
  if (RM.matches) {
    tl.progress(1).pause();              // final state instantly — no tween
    document.documentElement.dataset.motionState = "reduced";
  } else {
    tl.progress(0).pause();
    document.documentElement.dataset.motionState = "full";
  }
}
RM.addEventListener("change", applyMotionMode);
applyMotionMode();
window.motion = {
  seek: function (t) { tl.time(Math.max(0, Math.min(t, tl.duration()))); },
  play: function () { if (!RM.matches) tl.play(); },
  pause: function () { tl.pause(); },
  reduced: function () { return RM.matches; },
  duration: function () { return tl.duration(); }
};
</script>
</body>
</html>`;
  return {
    html,
    profile: {
      capability: WEB_CAPABILITY,
      spec: spec.id,
      reducedMotion: "instant-final",
      budgets: spec.budget,
      externals: spec.externals ?? [],
    },
  };
}

/** Minimal receipt surface — a web acceptance must carry THIS capability. */
export interface WebReceiptLike {
  capability: string;
}

export interface WebFinding {
  ok: boolean;
  check: string;
  detail: string;
}

const FORBIDDEN_INLINE = [/Date\.now\s*\(/, /Math\.random\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket\s*\(/, /localStorage/, /document\.cookie/];

export function verifyWeb(artifact: WebArtifact, receipt: WebReceiptLike): WebFinding[] {
  const f: WebFinding[] = [];
  const push = (check: string, ok: boolean, detail: string) => f.push({ check, ok, detail });
  const { html, profile } = artifact;

  // capability — a video render receipt is not a web execution receipt
  push("capability", receipt.capability === WEB_CAPABILITY, `receipt capability ${receipt.capability} must be ${WEB_CAPABILITY}`);

  // reduced-motion contract hooks
  push("reduced-motion-hook", /prefers-reduced-motion:\s*reduce/.test(html) && /dataset\.motionState/.test(html), "matchMedia hook + motion-state marker present");

  // seekable timeline contract
  push("seekable", /window\.__timelines/.test(html) && /window\.motion/.test(html), "__timelines + seek API registered");
  push("paused-root", /gsap\.timeline\(\{\s*paused:\s*true\s*\}\)/.test(html), "root timeline created paused");

  // timed elements carry start/duration
  push("timed-elements", /data-start=/.test(html) && /data-duration=/.test(html), "data-start/data-duration on clips");

  // a11y hooks
  push("a11y", /<html lang="[^"]+"/.test(html) && /role="main"/.test(html) && /aria-label=/.test(html), "lang + main role + aria labels present");

  // determinism — scoped to the motion runtime script; the declared engine
  // (data-engine) is vendored code and allowed its own clock internals
  const runtimeScripts = [...html.matchAll(/<script data-motion-runtime>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const bad = FORBIDDEN_INLINE.filter((re) => runtimeScripts.some((s) => re.test(s)));
  push("deterministic", bad.length === 0, bad.length ? `forbidden primitives: ${bad.map(String).join(", ")}` : "no Date.now/Math.random/network/storage in motion runtime");

  // every inline script must be declared: the vendored engine or the runtime
  const allInline = [...html.matchAll(/<script(?! [^>]*src=)[^>]*>([\s\S]*?)<\/script>/g)];
  const undeclaredInline = allInline.filter((m) => !/data-engine=|data-motion-runtime/.test(m[0].slice(0, m[0].indexOf(">") + 1)) && m[1].trim().length > 0);
  push("undeclared-code", undeclaredInline.length === 0, undeclaredInline.length ? `${undeclaredInline.length} unmarked inline script(s)` : "all inline scripts declared");

  // external resources must be declared
  const externalRefs = [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map((m) => m[1]);
  const undeclared = externalRefs.filter((u) => !profile.externals.includes(u));
  push("externals-declared", undeclared.length === 0, undeclared.length ? `undeclared externals: ${undeclared.join(", ")}` : `${externalRefs.length} external(s), all declared`);

  // budget
  const inlineBytes = Buffer.byteLength(html, "utf8");
  push("budget-inline", inlineBytes <= profile.budgets.maxInlineBytes, `artifact ${inlineBytes}B vs budget ${profile.budgets.maxInlineBytes}B`);

  return f;
}

/** Convenience verdict — all findings ok. */
export function webAccepted(findings: WebFinding[]): boolean {
  return findings.every((f) => f.ok);
}
