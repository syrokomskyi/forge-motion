# @warpgogol/forge-motion

Forge Motion — open audiovisual production plugin for [Forge](https://github.com/syrokomskyi/forge).
Hybrid production: HyperFrames/GSAP, FFmpeg, Blender and one AI provider behind
capability-governed adapters. Program: `docs/specs/forge-motion/` (blueprint
v2.0.0), RFC-0001..RFC-0025.

## Commands

| Command | Purpose |
| --- | --- |
| `forge motion.status` | Program state — spec status, native RFC map, core-binding ports |

## Contract

- `forge.plugin.yaml` — `forge:plugin-manifest/v1` (RFC-1648 SDK).
- Governance: no authority RPC in Core — trusted principal is the local
  operator identity; grants are governed domain records (`src/integration/`).
- Paid/provider calls route only through M15 budget/transfer governance.
