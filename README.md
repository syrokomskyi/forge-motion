# forge-motion

Open audiovisual production as a [Forge](https://github.com/syrokomskyi/forge-workshop) plugin — Git-versioned, evidence-bound, budget-governed video production: hybrid rendering (HyperFrames/GSAP + FFmpeg + Blender + AI provider), rational-time editorial, immutable scoped media store, verification gates, one-way editor handoff.

Apache-2.0. Authored in the forge monorepo (`packages/forge-motion`); this repository is the publication mirror.

## Quickstart — adding video production to a Forge project

**Prerequisites:** a Forge-managed repository (`forge.yaml` present, `@warpgogol/forge >= 10.13.0`), Node.js ≥ 24, pnpm.

```bash
# 1. Install the plugin (brings the compiled plugin + manifest)
pnpm add -D @warpgogol/forge-motion

# 2. Declare it in your project's forge.yaml
cat >> forge.yaml <<'YAML'

plugins:
  - forge-motion
YAML

# 3. Verify activation — should print spec/RFC/binding state
pnpm exec forge motion.status
```

That is the entire wiring: RFC-1648 resolution loads the plugin from `node_modules` exactly as a project-local one — same loader, same fail-closed semantics. If the plugin fails any load phase it is absent *loudly* (a CLI diagnostic naming the cause), never silently.

### Engine provisioning (what the adapters need)

| Engine | Required for | Install |
| --- | --- | --- |
| FFmpeg + ffprobe | assembly, probing, audio mix — **mandatory** | `ffmpeg` on PATH (tested 8.0.1) |
| Blender | procedural 3D shots — optional | `blender` on PATH (tested 4.5.3 headless) |
| HyperFrames | GSAP motion graphics — optional | `pnpm add -D hyperframes` + a Chromium build |
| AI provider | generated shots — optional, **owner-gated** | credentials + a recorded budget/transfer approval |

Missing engines degrade by capability, never silently: adapter `probe()` distinguishes *binary absent* from *profile unsupported*, and the registry only routes work to probed adapters.

## What you get today (honest maturity)

**Stability note:** all modules are internal until the M24 compatibility freeze — the only public surface is the plugin command interface and the plugin manifest. Everything else may change without notice until then. This package is `0.1.x` for exactly that reason.

- `forge motion.status` — program state report: spec status, native RFC map, core-binding port matrix, task verification counts, blocked gates.
- The production machinery is implemented and **component-verified with real renders** (194+ tests: actual FFmpeg assembly byte-verified, real Blender headless frames, byte-identical HyperFrames re-renders, real Chromium accessibility emulation, whisper/librosa audio intelligence) — but **no end-to-end production has been executed yet**. Treat the first production as a shakedown: the per-component evidence is strong, the integration is unproven.
- Governance model that makes autonomous operation safe:
  - **Money** — paid/provider operations need a recorded budget cap; reserve→dispatch→reconcile with durable ledger, single-writer locking, UNKNOWN-state recovery. Unknown cost is treated as unbounded.
  - **Rights** — media carries explicit rights records; release/transfer deny by default.
  - **Authority** — agents can't self-approve; creative acceptance is a human act; stale approvals are rejected.
  - **Evidence** — every accepted artifact binds exact revision/digest; changing one byte invalidates downstream evidence.

## Configuration reference

The plugin reads project state, it does not impose config — but these records shape its behavior:

| Path / key | Purpose |
| --- | --- |
| `forge.yaml` `plugins:` | activation (see quickstart) |
| `docs/specs/forge-motion/` | vendored program blueprint — immutable contract snapshot (present in the authoring repo; consumers don't need it) |
| media store scopes | `public` / `client` / `project` isolation — cross-scope access denied, client libraries isolated |

Environment variables: none required for local operation. Provider credentials are provisioned per-provider when the operator approves live generation — **never commit them**.

## For agents

If you are an agent onboarding a project: after the quickstart, run `pnpm exec forge motion.status --json` and read the `checkpoint` field — it carries verified/blocked task counts and the resume action. The program is designed for fresh-agent resumption (invariant I11): repository state is sufficient, chat history is never required. Key governance invariants (I01–I15) are documented in the blueprint constitution — the short version: never substitute synthetic media for live requirements, never claim creative acceptance, never dispatch cost-bearing operations without a recorded owner grant, never weaken a failing check.

## Development

Canonical authoring home: `packages/forge-motion` in the forge monorepo. This mirror is publication-only — please file issues here, but pull requests should be discussed first because the monorepo is the merge surface.

```bash
pnpm install
pnpm run build      # tsc — plugins ship compiled dist (RFC-1648)
pnpm run test       # vitest — real renders; needs ffmpeg/blender/Chromium provisioned
```

## License

Apache-2.0 (Motion-owned code). Third-party engines and assets keep their own licenses — see the license inventory discipline in the program blueprint (GPL-licensed engines are executed as separate processes, never linked).
