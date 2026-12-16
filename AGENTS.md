# `@warpgogol/forge-motion` — Agent Guide

Forge Motion is an open audiovisual production plugin for Forge. This repository is the standalone publication mirror extracted from `packages/forge-motion` in the Forge authoring monorepo.

## Working rules

- Treat the monorepo as the merge authority; this mirror is publication-oriented.
- Keep the public plugin surface limited to the compiled package entry point, `forge.plugin.yaml`, and the `motion.status` command contract.
- Do not commit provider credentials, media assets with unclear rights, generated render outputs, or local engine caches.
- Run `pnpm install`, `pnpm run build`, and `pnpm run typecheck` for ordinary changes.
- `pnpm run test` executes real-render verification and requires FFmpeg, Blender, and Chromium-compatible provisioning; do not weaken those tests when an engine is unavailable.
- Internal modules are unstable until the M24 compatibility freeze; do not document them as public API.
