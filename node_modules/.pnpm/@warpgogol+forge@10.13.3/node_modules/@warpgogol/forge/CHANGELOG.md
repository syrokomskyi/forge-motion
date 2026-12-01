# Changelog

All notable changes to `@warpgogol/forge` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

For the full commit history, see the [GitHub releases page](https://github.com/syrokomskyi/forge/releases).

## [10.13.3] — 2026-12-01

### Fixed

- `flow.push` closes the missing-local-branch hole class: a repository without a local branch line (no local `main`) minted digests nothing could preimage (FLOW-PUSH-15), scanned an empty verifier range (FLOW-PUSH-13), and misread the absent branch as a foreign-push divergence (FLOW-PUSH-03) — missing lines are now coerced and skipped consistently, with end-to-end regression coverage pushing a main-less fixture.

## [10.13.2] — 2026-12-01

### Fixed

- `repoShaped` discriminates evidence-lock contamination: a `.git` directory whose only member is the consult-lock machinery's own `forge/` fragment no longer reclassifies a non-repo surface as repository-shaped — strict judged consults stop refusing against fixture trees parented by a contaminated tmpdir, while the fail-closed posture for real gitdirs (HEAD/objects/refs) and adversarial node shapes is unchanged.
- The push publication path links `node_modules/.bin/repo-extract` from the published `@warpgogol/repo-extract` package (FLOW-PUSH-07).

## [10.13.1] — 2026-11-29

### Fixed

- Plugin command execution now reports `filesModified` for writes routed through the SDK filesystem ports, and `ctx.invoke` carries that field through to sibling callers. The tracking context is invocation-local, so concurrent plugin invocations do not mix write sets — closing the kernel pipeline executor's RFC-0326 parity gap without pretending spawned child processes or ambient `node:fs` writes are intercepted.

## [10.13.0] — 2026-11-29

### Added

- **`ctx.invoke` accepts a timeout budget.** Sibling-command invocation now takes an optional third argument `{ timeoutMs }`; when omitted, the child command's declared `timeoutMs` metadata supplies the budget. A timeout returns a failed minimal invocation result with `timedOut: true` instead of leaving orchestrators without kernel-parity timeout accounting. The timeout is a race-report boundary, like the kernel executor's — it does not pretend arbitrary in-process async work can be force-killed.

## [10.12.0] — 2026-11-29

### Added

- **Plugin commands receive `ctx.invoke`** — the RFC-1306 sibling-command port, backed by the forge CLI's own core + plugin registry. Plugin commands can delegate by command name and inherit the host execution context instead of re-implementing orchestration or failing closed under the standalone CLI.

## [10.11.2] — 2026-11-29

### Fixed

- `forge command.registry.export` declares `cacheable: false` — its output reflects the loaded command code, not workspace files (CRC-01).

## [10.11.1] — 2026-11-29

### Added

- Plugin commands may declare `generates` (RFC-0960 generated-artifact specs; `[]` states the writes generate nothing), carried into the registry like the other metadata.

### Fixed

- Plugin rule ids may use underscores (`DIST_MISSING`) — the 10.11.0 validator refused them and with them the whole plugin.
- `forge command.registry.export` declares `coverage: "operator"`.

## [10.11.0] — 2026-11-29

### Added

- **Declarative metadata on plugin commands.** A plugin `CommandModule` may declare the same governance surface a core command has — `flags`, `reads`, `writes`, `mutatesState`, `requiresNetwork`, `envInputs`, `contract` + `rules`, `coverage`/`coverageNote`, `timeoutMs`, `longRunning`. The loader validates the declarations fail-closed (a malformed one refuses the plugin, like a missing module) and the CLI registry carries them, so a plugin command with declared `flags` gets strict flag parsing (unknown flags refuse) and every metadata consumer sees it. Registered plugin commands also record the `plugin` id that registered them.
- **`forge command.registry.export [--out <file>] [--plugin <id>]`** — the whole registered command surface, core and plugins, with that metadata as `forge/command-registry@1` JSON.

### Fixed

- **`--json` output is no longer truncated when stdout is a pipe.** The CLI called `process.exit()` right after printing, which dropped everything past the ~64 KiB pipe buffer of a large report; it now exits once stdout has drained.

## [10.10.1] — 2026-11-29

### Fixed

- `forge upgrade` no longer appends the skills tree to `.gitignore` when the repository versions it (git-tracked files under `.agents/skills/`); the ignore entry only hid new skill files there.
- `forge.batch.run` declares `writes: ["**"]` — its entries are arbitrary commands (CMD-MAN-02 conformance).

## [10.10.0] — 2026-11-29

### Added

- **`forge batch.run --manifest <file> [--stop-on-fail]`** — runs a YAML/JSON list of forge commands (`run:` strings or `argv:` lists) sequentially in one process boot and aggregates per-entry results. Successor of the werkstatt kernel's `run --batch`.
- **The forge CLI provides `context.invoke`** (RFC-1306) through its own command registry — core modules and consumer plugins. Commands that delegate to sibling commands (`rfc.implement.stamp --sync`, `rfc.evidence.sync`, `gate.probe`, archive regeneration, `agent.delegate`, authority checks) now run standalone instead of failing closed.

### Fixed

- **Trust-boundary scaffold no longer overwrites a self-hosting `forge-policy.yml`.** A workflow that runs the pinned forge CLI entry directly (`node node_modules/<forge-alias>/bin/cli.js correctness.gate …`) counts as adopted; previously `forge upgrade` replaced it with the template.
- The scaffolded `forge-policy.yml` uses Node 24, the engine floor (was 22).

## [10.9.0] — 2026-11-28

### Changed

- **`forge <name>` is the single invocation surface.** RFC acceptance `run` probes must start with `forge ` and execute through the consumer's own `node_modules/.bin/forge`; the `werkstatt ` prefix and the werkstatt engine bin are no longer used. Probe commands in consumer RFCs move from `werkstatt run <name>` to `forge <name>`.
- Reachability mention vocabulary (`RUN_MENTION_RE`) counts `forge <dotted.name>` (and `forge run <name>`) mentions; `werkstatt run` mentions no longer count.
- Post-rebase regeneration, the standalone owner invoker and the agent-tools runner all spawn `pnpm exec forge` and check for the forge bin.
- Every operator hint, generated-file header and next-step suggestion names `pnpm exec forge <name>` instead of `pnpm exec werkstatt run <name>`.

## [10.8.1] — 2026-11-26

Republish of 10.8.0 — the 10.8.0 version number was burned by a staged-registry-state conflict during first publish; content identical.

## [10.8.0] — 2026-11-26

### Fixed

- `--json` output now carries the authoritative envelope: `exitCode` + `summary` alongside the data payload (`shapeJsonOutput`), with envelope keys winning over colliding data keys — shells consuming `--json` reproduce kernel-execution-equivalent semantics (E1 delegation contract, WP-8).
- Plugin `info` logs now write to stderr instead of stdout — POSIX stream separation; json-mode stdout is cleanly parseable while terminal UX is unchanged.

## [10.5.0] — 2026-11-26

### Changed

- **artifactStore replaced by primaryState** — measured wave-4 extraction evidence showed every primary-state command spanning 2-3 narrow domains (put needs releases+artifacts+locks, gc needs the same plus index writes), so per-domain spaces multiply grants without improving honesty. `primaryState: "none" | "read" | "readwrite"` is one coarse space rooted at the primary checkout root — mirroring the filesystem grant's whole-root granularity and resolveWorkshopPaths primaryRoot semantics one-to-one. Zero consumers existed for artifactStore, so the pivot is clean. Same gitdir-pointer resolution, same deferred-root semantics (RFC-1645 WP-8).

### Added

- **writeFileBytes on WorkspaceIOPort** — binary write for artifact archives and release copies; routing gzip bytes through the string writeFile would corrupt them through utf8 encoding. Implemented across workspace and space ports through the shared scoped factory.

## [10.4.1] — 2026-11-26

### Changed

- **artifactStore space root widened to `<primary>/.werkstatt`** — gc-class artifact commands lock under `<primary>/.werkstatt/locks` (primary-rooted), outside the narrow artifacts root shipped in 10.4.0. The werkstatt state dir (artifacts/, locks/, fleet-claims/) is the coherent boundary; zero consumers exist, so the widening is safe. Port paths gain the `artifacts/` prefix.

## [10.4.0] — 2026-11-26

### Added

- **artifactStore spaces port** — the forgeState pattern generalized: a WorkspaceIO-shaped port rooted at the primary checkout's `.werkstatt/artifacts`, resolved through the gitdir pointer per call. Deploy/release artifact state is shared across worktrees by design, so extraction of artifact-store/release/hygiene clusters was structurally impossible against the workspace-scoped filesystem port. Capability `artifactStore: "none" | "read" | "readwrite"` — per-space grant, never a filesystem widening. Implementation shares one scoped-port factory across workspace and space ports; deferred root resolution keeps context construction synchronous; reads degrade to absent-shape and writes refuse plainly when no git state is resolvable (topology, never a capability violation) (RFC-1645 WP-8 wave-4 unblocker).

## [10.3.0] — 2026-11-26

### Added

- **processSpawn binary allowlist** — the `processSpawn` capability now accepts either `true` (unchanged legacy semantics) or a string-array form naming the exact binaries the plugin may spawn. Boolean `true` was a capability-escalation hole: a plugin granted processSpawn for `cp`/`tar` pipelines could spawn `git commit` and bypass `gitMutation: false` entirely. Enforcement parses the spawn argv, resolves the binary basename, and refuses undeclared binaries with CapabilityViolation. No first-party plugin changes required — all four declare `gitMutation: false` and none spawn git (RFC-1645 WP-8 wave-2c prep — deploy artifact.build spawns git/cp/turbo through the allowlist form).

## [10.2.1] — 2026-11-26

### Fixed

- **forgeState capability declaration rejected** — the 10.2.0 port shipped without adding `forgeState` to the loader's known-capability set, so any manifest declaring the grant was refused with `capability-unknown` and the port was unreachable in practice. Regression test covers both acceptance of `forgeState` and continued rejection of genuinely unknown capabilities.

## [10.2.0] — 2026-11-26

### Added

- **forgeState port** — host-implemented reads of forge's own state space across the workspace sandbox boundary (RFC-1645 WP-8). `resolveGitCommonDir` parses the worktree pointer file without spawning git; `forgeState.journal.tail/count` and `.size` sit behind the distinct `forgeState` manifest grant — never a widening of filesystem. The decisive test proves the boundary shape: a worktree journal is readable through the port while `ctx.workspace` correctly cannot see it. Capability: `forgeState: "none" | "read"` (write deferred until a mutating consumer exists).

## [10.1.2] — 2026-11-25

### Added

- **Symlink ports in the plugin SDK** — `workspace.readlink`/`symlink`/`unlink` behind the filesystem grant (readlink: read; symlink/unlink: readwrite). Deploy-style atomic swaps are link re-points and `readFile` follows links invisibly, so extraction of link-based subsystems was impossible without them (RFC-1645 WP-8 wave-2 prep).
- Regression coverage: project-local plugin `.ts` source loading (zero-build contract) — positive through the SDK loader, negative (production strip-only refusal of non-erasable syntax) through a real node subprocess because vitest transpiles in-process and masks the constraint.

- **Env port implemented** — the manifest's `envKeys` dimension (declared in v1 schema, unenforced until now) now backs `ctx.env.get`/`declared`: undeclared keys refuse with CapabilityViolation, so secrets-adjacent access is transparent and auditable at the manifest surface (RFC-1645 WP-8 wave-2 prep — deploy signing-key reads extract through this, never a blanket process.env passthrough).

### Fixed

- **Security — git capability bypass closed**: the mutation check inspected `args[0]` only, so `git -c user=x commit …` slipped past enforcement. The subcommand is now parsed past value-taking global flags, dual-use commands (`tag`/`branch`/`config`) are conservative-denied (ref listing belongs to `for-each-ref` plumbing), mutator coverage extended (`add`/`stash`/`worktree`/`reflog`/`fetch`/`pull`/…), and `-C`/`--git-dir`/`--work-tree` scope redirection is refused outright for reads and writes.

### Security notes

- `scoped()` is a textual check: a symlink whose target leaves the workspace escapes on follow. `filesystem: readwrite` is a trusted-within-workspace grant by design (it can already overwrite `forge.yaml` and hooks) — plugins needing strict containment must not receive it. This is now documented at the enforcement site.

## [10.1.1] — 2026-11-25

### Added

- **Lifecycle-hook runtime** — hook modules self-describe (`{hook, run}`), load fail-closed (closed vocabulary, duplicate refusal), and execute through the single invocation surface: `beforeIntegrate` vetoes integration in the drain under bounded infra semantics, `afterIntegrate` notifies post-hoc with errors loud in the drain report (RFC-1648).
- **Plugin-CLI bridge** — consumer plugins discovered from `forge.yaml plugins[]` load through the standard SDK path and register as first-class CLI commands; load failures surface loudly on stderr, never silent absence (RFC-1648 WP-6).
- **Plugin-contributed skills join the generated tree** — `forge.upgrade` syncs active plugins' `skills/` dirs into `.agents/skills` through the SDK loader with conflict-skip and prune protection; generation is untracked by construction and writers self-ensure the `.gitignore` entry (RFC-1648).
- `.agents/skills` is now a generated-untracked view in the forge monorepo itself (dogfooding; the tracked v9 twin is gone).

### Fixed

- `./sdk` publish export paths corrected for the `dist/src/` build layout.
- SDK error classes rewritten to erasable syntax — constructor parameter properties broke Node strip-only mode, taking the entire CLI down in source-tree invocation (32 test failures across 5 suites); all SDK/integration modules now verified importable under `--experimental-strip-types`.
- Inert ignore-rule exclusion: `.gitignore` files inside ignored directories (npm packages ship them) no longer count as session-authored dirt in FLOW dirty classification — git never reads them; the CX-142 protection is preserved for visible paths.

## [10.1.0] — 2026-11-25

### Added

- **Transactional integration queue** (Werkstatt RFC-1647): immutable units with atomic enqueue, single-logical-writer drain with boot-id-fenced leases, plumbing-only commit-chain replay, candidate-tree evaluation through the contract graph, idempotent crash recovery, poison-pill protection.
- **Plugin SDK** (Werkstatt RFC-1648): typed PluginContext ports with runtime capability enforcement (default-deny), fail-closed loader with strict forgeRange, static capability-bypass scan, dependency-direction scan, untracked content-hashed skills generation with canonical layout resolution.
- Export surfaces: `@warpgogol/forge/sdk`, `/sdk/context`, `/sdk/loader`, `/integration`.

### Fixed

- probe-batch vitest resolution through package-local bin (v10 monorepo topology).

## [10.0.0] — 2026-11-25

_Clean v10 governance line (Werkstatt RFC-1645/RFC-1649): forge is now authored in its own monorepo as an autonomous, self-hosted platform — zero runtime imports of werkstatt packages, no compat shims, no re-exports. The v9 maintenance line continues in the werkstatt monorepo until consumer migration completes._

### Breaking

- **Zero werkstatt dependency** — all runtime imports of `@warpgogol/werkstatt-engine` and `@warpgogol/werkstatt-shared` are gone, enforced by the blocking contract test `test/no-werkstatt-deps.test.ts`. The `os/werkstatt` adapter module and the studio-private `os/mission` module did not transfer; their publish exports (`./os/werkstatt`, `./os/mission`, `./os/mission/lockfile`, `./os/mission-module`) are removed.
- **Node engine range is now `>=24`** (was `>=24 <25`).
- **ForgeModule kernel integration is port-shaped** — `context.invoke`, `context.io` and friends remain optional ports; the standalone CLI populates what it owns. The full v10 kernel runtime lands as a redesign under RFC-1646/1647/1648 contracts in later work packages.

### Added

- **Monorepo authoring layout (RFC-1649)** — `packages/forge` plus first-party plugin scaffolds `forge-typescript`, `forge-astro`, `forge-repo-extract`, `forge-system`, each carrying a `forge/plugin@1` manifest with a strict `forgeRange`.
- **Zero-dependency contract test + monorepo-layout contract test** — permanent contract nodes pinning AC-2/AC-3 of the conversion RFC.
- **Protection migration map** — `docs/migration/protection-migration-map.yaml` accounts for every v9 protection displaced by the transfer; nothing disappears silently.

### Changed

- **forge-typescript is a provenance-preserving scaffold** — its v9 implementation depended on kernel types the v10 plugin SDK (WP-5) will redefine; the history is kept, the package republishes when the SDK lands.
- **codebase.measure resolves TypeScript by explicit node_modules walk-up** from the measured workspace — deterministic regardless of the host harness (vitest NODE_PATH no longer leaks typescript availability into measurements).

### Removed

- `os/werkstatt` module (engine adapter) and `os/mission` module (studio-private mission mechanics) — protections displaced per the migration map, restored by the werkstatt private studio plugin before consumer migration (WP-8).
- `forge.autonomy.validate` and the doctor autonomy-guard — superseded by the stronger, simpler zero-dependency contract.
- RFC-1391 kernel-registry reachability acceptance tests — hard-coupled to v9 kernel internals, redesigned in WP-5 (PMM-0007).

## [9.7.1] — 2026-11-25

_Push-path performance release: judged evidence consults stop walking the worktree when their argv never arms it, flow.push reads its verifier-trailer scan in batched consults and honors a committed review baseline, and flow.digest/flow.push attest a reviewed digest by input hash instead of recounting._

### Added

- **Committed verifier-review baseline (RFC-1643)** — `push.verifierReviewedThrough: "<full sha>"` in the committed `forge.yaml`. flow.push reads it together with `push.requireVerifierReview` from `<digest.develop.local>:forge.yaml`, never the worktree or `HEAD`. Verifier/audit trailer commits that are ancestors of the baseline stay listed but no longer stop FLOW-PUSH-08. New warnings: **FLOW-PUSH-16** reports an unusable baseline with the reason; **FLOW-PUSH-17** lists every parsed-value change of the key and the newly exempted commits. Only the operator moves the baseline.
- **Persisted reviewed digests (RFC-1638)** — `flow.digest` writes `.git/forge/digests/<digestId>.json` (`forge/persisted-digest@1`). `flow.push --digest` attests by input hash without a recount, `--recount` forces the full path, and **FLOW-PUSH-15** refuses a missing, unknown or non-preimaging record.
- **Evidence-consult serialization + `bestEffort` reader mode (RFC-1633)** — judged consults serialize per common git dir under a bounded lock and consult budget. Non-verdict readers opt into the degraded `bestEffort` mode.

### Changed

- **Judged consults skip the worktree-surface capture when the consult's arm consumes none (RFC-1644)** — the shared predicate `consultReadsWorktreeSurface`. Measured: a judged `log -1` drops from 4.2 s to 0.42 s (werkstatt) and from 9.1 s to 0.17 s (pipelines); pipelines `collectDigest` drops from 7.5 min to 11.6 s. Worktree-reading consults capture exactly as before.
- **flow.push verifier-trailer scan is batched (F-0394)** — two judged consults per range instead of two per commit, with an exact per-commit fallback whenever the batch framing cannot be proven (≈85 h → 35 s on an 18k-commit branch).
- **flow.digest resolves `refs/heads/develop` / `refs/heads/main` fully qualified (RFC-1643)** — a shadow `refs/tags/develop` or `refs/develop` can no longer stand in for the reviewed tip.
- **The digestId drops mutable tracking refs (RFC-1638)** — `refs/remotes/origin/*` and the derived `ahead` counts are display-only.
- **System hub registration (RFC-1639/RFC-1641)** — `system.products.status`, `system.product.register`, `friction.add --level folder`, and friction-record provenance fields.

### Fixed

- RFC-1642: the probe ratchet is reproducible — a bound fixture counts as liveness, and mutating rules are exempt.
- Decision-log generated files classify as owned generated rebase conflicts.
- `rfc.create` degrades its session hint when the enclosing repo is unverifiable.
- Consumer-surface fixes P6/P7: pinned-move pairing, archive opt-out, `adr --related` (F-0004/F-0005).

## [9.7.0] — 2026-11-23

_Verification-hardening release: every governed git consult now runs through a judged evidence channel (RFC-1616), the declared policy surface is frozen and attested at integration (RFC-1615), the correctness contour ships its manifest, auditor, and gate — plus a typed agent tool surface generated from the command manifest._

### Added

- **External verification trust boundary (RFC-1616)** — `src/utils/verifier-git.ts`: governed git reads spawn inside an armed evidence window — a preflight fingerprint of the `.git` surface, inode+ctime pins, `fsWatch` coverage of the metadata dirs, a verifier-owned claims index held by fd, a minted gitdir overlay for ref consults, a `0400` write barrier on consulted worktree sources, and a `/proc` write-map audit. A consult that cannot be judged refuses (`EVIDENCE-REFUSED`) instead of answering on unverifiable state.
- **`forge adversarial.run` + `os/adversarial/`** — catalog-driven adversarial probe runner; the trust boundary itself shipped through 40+ rounds of independent verifier probes and acceptance reports.
- **Correctness contour** — `os/correctness/` (RFC-1578/1579/1580 + RFC-1615): `correctness.manifest.validate` (CORR-01..09), `correctness.audit` (four cross-artifact auditors with subject-keyed differential attribution), `correctness.gate` (spawned by `flow.integrate` from the primary install), the `policy-bundle` schema, and `policy.digest`.
- **Typed agent tool surface (RFC-1591)** — `os/agent-tools/`: `command.tools.generate` renders a typed agent tool surface from the command manifest, and `forge-agent-tools` serves it.
- **Append-only shared ledgers (RFC-1590)** — friction/queue/decision ledgers store one file per record: `friction.add`, `friction.migrate`, and `queue.decision`. Ledger writers assign ids rather than append, and every refusal names the violated rule (RFC-1601).
- **Mission autonomy risk classes (RFC-1594)** — mission autonomy bound to declared risk classes; the `mission.ship.routine` delegation scope is activated.
- **Site-workshop stack profile (RFC-1125)** — per-client workshops with token onboarding and platform update.
- **`flow.swept.list` / `flow.swept.gc`** — inspect and collect primary dirt swept into session worktrees.

### Changed

- **The integration gate runs outside the integration lock** (RFC-1589); its manifests step is bound to post-rebase regen provenance (RFC-1619), and the ecosystem manifest renders once per integration snapshot (RFC-1622).
- **`flow.cut` atomic preflight + line-aware resume** (RFC-1597) — one `--dry-run` pass names every post-discovery blocker and the predicted mode.
- **`flow.open` sweeps primary dirt into the opened worktree**, and session writes bind to the owning checkout (RFC-1599); gate-isolation sweeps write a recoverable ref and refuse on foreign uncommitted work (RFC-1626).
- **`flow.integrate` preflight refuses duplicate governance ids** (RFC-1600, FLOW-INT-19) — rule and friction ids now come from the shared reservation ledger.
- **`mission.close` ends converged** — its terminal tail-sync runs `sternsystem.sync` after all bookkeeping commits (RFC-1603), and the artifact cache keys on the copied tree.
- **Blocking check rules must be probed or retired** (RFC-1592 ratchet); the validator rules the friction registry pinned false-positive were corrected (RFC-1604).

### Fixed

- **40+ adversarial rounds closed trust-boundary counterexamples** — worktree consult coverage (`status`/`diff`/`ls-files`/`check-ignore`), silent-write channels, claims TOCTOU, mmap stores, ref/object pinning under anchored mutations, and the claims-index fd model.
- **Agent-turn stall remediation** (RFC-1608) — session-db retention plus structured checkpoints.
- **Deterministic flow and gate tests** (RFC-1606) — one shared primary-forge harness.
- **Skill contract gaps** closed per session frictions (RFC-1605); `fo-system-dispatch` regained its `MODULE_CONTRACT`/`CHANGE_SUMMARY` blocks.
- `outcomeBuildTimeoutMs` binding for sites exceeding the 15-minute probe build cap.
- Scaffold no longer rewrites real `CODEOWNERS` ownership when unconfigured; `godot-game` targets `net8.0` and its `global.json` sdk floor resolves on sdk-8 hosts.
- Subprocess env inputs declared; the `pull_request` CI trigger dropped.

## [9.6.3] — 2026-11-14

_External-review hardening: secrets can no longer land in a target project before the operator approves them, the published tarball is smoke-gated, and docs claims now match what the code and workflows actually do._

### Fixed

- **Migration secrets contract (P0)** — `migrate()` previously copied every file on disk, including `.env`/ignored files, BEFORE the operator chose which categories to transfer; a refusal was cosmetic. The adapter now computes a blocked set (`collectMigrationBlockedPaths` = git-ignored paths ∪ secret-pattern files) and skips everything not on the operator's `allowedPaths` — secrets are opt-in in code, not by convention. Applies to both `node-typescript-pnpm` and `phaser-pnpm` adapters.
- **Tarball smoke test (P0)** — `test-fixtures/node24-consumer/smoke.mjs` hard-failed on a `1.0.0` version literal and was never wired into release flow; it now builds first, checks the packed version against `package.json`, exercises `--version` plus a programmatic `import()`, and runs as `prepublishOnly` so `npm publish` cannot ship a broken tarball.
- **Release evidence claim (P0)** — the "One task. One contract." section referenced v9.6.1 although the section itself first shipped in 9.6.2; it now cites 9.6.2 and links `docs/evidence/release-9.6.2.md`, a stage-by-stage trail (commit gate → integrate → cut → extract → CI → publish → provenance → registry) that separates what the artifacts prove from what they don't.
- **CONTRIBUTING.md vs AGENTS.md contradiction (P0)** — CONTRIBUTING told visitors not to open PRs while AGENTS.md welcomed them. CONTRIBUTING now documents the actual model: issues and PRs are accepted here, and a maintainer ports approved patches into the upstream monorepo with credit.
- **RTK global side-effects (P1)** — `forge-bootstrap` installed RTK as a mandatory step and ran `rtk init -g` against the operator's global AI-assistant settings. RTK is now an optional post-setup step requiring explicit consent; `existing-project.md` states the "nothing outside the project directory" boundary honestly.
- **Node version wording (P1)** — docs said "Node.js 24+" while `engines` is `>=24 <25`; docs now say Node.js 24.x.
- **Transplant wording (P1)** — `existing-project.md` claimed files are "moved"; the adapter copies (source tree untouched), so the guide says so.
- **why-forge.md overclaim (P1)** — "ensuring that development follows engineering discipline" overstated the verification model; scoped to "mechanical checks and contracts that enforce" it.
- **`cli.md` dead link (P2)** — pointed at `docs/command-manifest.generated.yaml`, which is monorepo-internal and absent from the published repo.
- **`forge-yaml.md` stale example (P2)** — `syncedVersion: 4.1.6` replaced by a current, commented example.

### Added

- **`docs/evidence/release-9.6.2.md`** — the verifiable release trail and its honest limits.
- **`docs/grants/devin-startups.md`** — public grant proposal brief: problem, solution, traction, milestones, metrics, and explicit limits.
- **Devin reference-experiment protocol** in `docs/integrations/devin.md` — a planned, reproducible violation-detection scenario, marked as planned rather than claimed as done.
- **`MigrateOptions`, `discoverSensitiveFiles`, `collectMigrationBlockedPaths`, `isPathExcluded`, `normalizeRelPath`** in `src/migration-adapters/`.

### Removed

- **`packages/forge/.github/workflows/ci.yml`** — a stale package-level workflow superseded by the generated standalone CI; its soft-fail steps (`|| true` on lint/test, `--ignore-scripts` on publish) would have become live if the generated workflow were ever disabled.

## [9.6.2] — 2026-11-14

_Documentation conformance pass — counts synced to the real registry, the programmatic API rewritten against the verified surface, new integration and verification docs._

### Added

- **`docs/concepts/verification-model.md`** — the Instructions / Validation / Enforcement model and what Forge does not guarantee.
- **`docs/guides/verification-and-evidence.md`** — scenario guide for session audit, trajectory memory, context assembly, gate probes, conformance, and the agent operating model.
- **`docs/integrations/devin.md`** — Devin CLI/Cloud integration: install order, one-task walkthrough, responsibility split, honest boundaries.
- **`docs/reference/fleet-measurement.md`** — methodology behind the README fleet table, a worked `codebase.measure` example, and limitations.

### Changed

- **Docs consistency**: skill counts corrected to 41 (34 fo + 4 shared + 3 meta) across README/guides; `upgrading.md` now documents the manifest-based stale-dir prune instead of claiming upgrade never deletes; `cli.md` gains `codebase.measure`; `existing-project.md` gains a safety checklist; the live-preview claim and fleet table are scoped to what they actually guarantee.
- **`programmatic-api.md` rewritten** — module table synced to the exported modules; the registry placeholder replaced by a compiling example verified against `createForgeRfcModule`/`ForgeRuntimeContext`.
- **README claim scoping** — "same governance" → "one project contract, multiple agents"; "safe to trust at scale" → "easier to inspect and verify"; "every commit" → "every change merged to main"; bootstrap requirements stated; the embedded API example replaced by the verified compiling snippet.
- **"One task. One contract. One verified result."** — the v9.6.1 release itself as the public end-to-end case study (agent-authored, gate-verified, CI-published).
- **`AGENTS.md` skill count synced** to the real `skills/` registry (34 fo + 4 shared + 3 meta).
- **Ukrainian README edited for idiomatic phrasing** per external review.

## [9.6.1] — 2026-11-14

_READMEs lead with the agent-native proof: Forge governs its own development, the supported-agent list names Devin, and the fleet table's line accounting is explicit._

### Changed

- **README (EN/UK)**: open with the problem Forge solves and the self-governance numbers (1,563 RFCs, 131 ADRs, 41 skills under Forge governance on the monorepo that builds it); name Devin among supported agents; group the feature list into Decisions / Agent behavior / Verification; rename the fleet table's total column and state the `code + tests + docs + generated` decomposition; add a "Where Forge is going" section.

## [9.6.0] — 2026-11-13

_A product-level correctness contour lands — manifest, audit, and an integration gate — alongside a repository-scale measurement command._

### Added

- **`correctness.manifest.validate`** (RFC-1578): validates the product correctness manifest at `bindings.paths.correctnessManifest` (CORR-01..09), plus the `bindings.commands.checkRun` binding and the correctness section in `forge.yaml`.
- **`correctness.audit`** (RFC-1579): runs four cross-artifact auditors with subject-keyed differential attribution — only introduced errors block; wired as a consumer gate line and an early `ecosystem.commit` run.
- **`correctness.gate`** (RFC-1580): enforces the correctness manifest at `flow.integrate` with frozen oracles — spawned from the primary install after `hooks/integration-gate.sh` (CORR-GATE-01..08), plus digest trail and manifest review export.
- **`codebase.measure`** (RFC-1581): project-scale measurement over git-tracked files — category totals (`code`/`tests`/`docs`/`generated`), per-language line metrics, real AST symbol counts for TypeScript/JavaScript via lazy `import("typescript")`, top directories, binary-file accounting, and honest `symbolsSkipped` degradation; `--json` output and `--out` snapshot modes.
- **Single forge command-module list** (RFC-1573): `loadForgeCommandModules` is the one registry consumed by both the standalone CLI and `forge.agents.generate`; `flow.cut`, `flow.backmerge`, and `mission.close` declared detachable.
- **Gate reports** carry the first failure cause and timeout class (RFC-1576); `gate.run.status --wait` ends with a verdict and marks itself uncacheable (RFC-1575).

### Changed

- **`flow.integrate`** regenerates derived manifests after the rebase and commits them, so post-rebase drift never reaches the heavyweight gate (RFC-1574).
- **READMEs** document the measured production fleet — 8 repositories, ~5.9M code lines, measured by `codebase.measure` itself.

## [9.5.0] — 2026-11-12

_Long gates run detached with durable records, the kernel command-result cache is shared across session worktrees, and flow refusals name their paths and remedies._

### Added

- **`gate.run.status`**: long gates (`flow.integrate`, `ecosystem.commit`, `mission.validate`) accept `--detach` — the parent prints a run id and log path, exits immediately, and every attempt writes an immutable durable gate-run record; `gate.run.status` reports runs, blocks on `--wait`, and classifies unfinished runs as `lost` via the same dead-holder liveness rule as flow locks (RFC-1568).
- **Shared kernel command-result cache**: command results are cached across session worktrees so reruns of identical commands reuse the verdict instead of re-executing; `kernel.cache.prune` manages the cache (RFC-1563).
- **RFC evidence lint**: `rfc.validate` and `rfc.create` lint evidence annotations (`test:`/`file:` prefixes) and transient probe targets while RFCs are authored (RFC-1569).

### Changed

- **`flow.integrate`** names the rebase stderr tail and porcelain status when no untracked file explains a conflict (ADR-0128), names unattributed paths with a three-way remedy hint (ADR-0129), classifies induced-change lockfile diffs through BFS reachability and restores foreign open-mission importer diffs verbatim (ADR-0130), and skips the rfc-0000 template in preflight id extraction.
- **Session-end teardown** stops worktree-held dev servers before flow cleanup (RFC-1460).

## [9.4.1] — 2026-11-10

_Flow surfaces self-repair: cross-checkout dirt is attributed to its live operation, generated rebase conflicts regenerate, and recoverable state is derived instead of refused._

### Added

- **`flow.peers`**: shared-checkout dirt is attributed to the live operation that produced it, and pending operations become visible across registered checkouts (RFC-1543).

### Changed

- **Mission lockfile churn** is attributed to the owning checkout, and foreign importer diffs auto-restore on `flow.integrate` instead of blocking (RFC-1544).
- **Generated rebase conflicts** confined to declared-generated files regenerate via the owning command instead of refusing (RFC-1545); recoverable state on flow surfaces is derived and repaired the same way (RFC-1546).
- **Generated `onboarding.status` commits** route through the session flow on fixed branches (RFC-1549); `.forge/task/` scratch paths are excluded from managed prettier coverage (RFC-1550).
- **READMEs** gained a cover image (EN/UK).

## [9.4.0] — 2026-11-08

_Published contracts: Forge can read a specification from an installed npm package, run a consumer validator that a producer installs from npm, and record contract package versions in version sets. Flow integration is faster, explains its refusals better and recovers from more broken states._

### Added

- **Published spec packages**: `forge.yaml` `specPackages[]` declares a spec consumed as an installed npm package instead of a vendored `docs/specs/` copy. `spec.validate` and `spec.status` read it under the same rules, and `@warpgogol/forge/spec` exports `resolveSpecSource()`. New rules: SPEC-15 (vendored copy of a published spec, warning), SPEC-16 (not installed), SPEC-17 (not an exact root pin), SPEC-18 (duplicate id) (RFC-1539).
- **Published consumer validators**: `contractProducers[].consumer.package` runs the installed bin of a validator package and never self-skips. `forge.conformance.validate` gains CONF-07 (not an exact devDependency pin), CONF-08 (not installed or bin missing) and CONF-09 (`consumer.root` while a published validator is installed, warning). A validator package marks itself with `"forge": { "conformanceValidator": true }` (RFC-1539, RFC-1540).
- **`forge/version-set@2`**: `system.versionset.record` records `contracts` (product → package → version from each tag's root lockfile importer) and `warnings`. Scenario checks gain the kinds `validator` (producer conformance) and `pin-drift` (warning-only lag against npm `latest`). `system.outbox.scan` lists `pinBumps`, and `system.map.validate` lints the new check kinds (SYSTEM-MAP-07). Recorded `@1` sets stay readable (RFC-1541).
- **Integration-gate reports** are persisted per attempt and linked from the flow journal (RFC-1532). Pending flow branches are surfaced at session start and inside `flow.open` (RFC-1533).
- **Corrected invocations** are attached to blocking diagnostics so a retry is one command (RFC-1514).

### Changed

- **`flow.integrate`** batches committed-review reads (RFC-1513), reuses scoped-gate pass verdicts across reruns (RFC-1519), revalidates its preconditions after taking the lock (RFC-1538), classifies regenerable worktree dirt and orders refusals cheapest first (RFC-1537), and offers remediation flags for vanished worktrees (RFC-1531).
- **Publishing** fails early when a package's `CHANGELOG.md` has no section for the release (RFC-1517).
- **Plugin docs** are checked against the live module registry (RFC-1518); rule-file byte budgets are enforced (RFC-1522).
- **Acceptance probes** are linted for patterns, amends counterparts and ledger ids (RFC-1534).

### Fixed

- Worktree lifecycle survives vanished paths, forge-local state and dead lock holders (RFC-1515); session-end and integration staleness checks are hardened (RFC-1528).
- The staged commit path detects a stale index and preserves identifier casing (RFC-1535); session-artifact writes and governance-id allocation go through the session checkout (RFC-1536).
- The stamp sync chain tolerates long-running evidence (RFC-1516); YAML quoting is validated on parse (RFC-0493).

## [9.3.1] — 2026-11-04

### Fixed

- **Integration gates of profiles without artifacts**: `system`, `forge-shell` and `knowledge` scaffolded a `hooks/integration-gate.sh` that ran `forge validate`, which exits 1 on a profile without artifacts, so every integration was refused once forge was installed. `system` now gates on `system.map.validate`, the other two on `forge doctor`. Existing repositories change the line in their own `hooks/integration-gate.sh`.
- **Refusals name their reason**: a flow hook that fails with output only on stdout now reports that output instead of an empty reason.
- **Profile READMEs** no longer tell `typescript`, `forge-shell` and `knowledge` repositories to run `forge validate`.

## [9.3.0] — 2026-11-04

_System repositories: Forge can now coordinate several products from one repository. Releases verify a package before tagging it, and failed publications no longer keep `flow.push` red._

### Added

- **`system` profile**: `forge create --in-place --profile system` scaffolds a system repository with its map (`system/system.yaml`, `products.yaml`, `edges.yaml`), checked by `system.map.validate` (RFC-1508).
- **Task queue**: `system.task.create`, `system.task.dispatch`, `system.task.collect`, `system.task.move` and `system.task.status` hand self-contained briefs to `auto/task-…` branches in product worktrees and collect their reports; the task ↔ branch mapping stays in the system repository (RFC-1509).
- **Product outbox**: products record what they need from a dependency contract in `docs/outbox/`, checked by `outbox.validate` and read by `system.outbox.scan`, without naming any system (RFC-1510).
- **Scenarios and version sets**: `system.versionset.record` records product versions verified together on annotated release tags (RFC-1511).
- **Skills**: `fo-system-dispatch`, `fo-task-run` and `fo-outbox` (RFC-1510, RFC-1512).
- **`flow.publication.retire`**: an operator command for a pending publication that can never pass (RFC-1503).
- **`hooks/release-prepare.sh`**: an optional repository hook whose changes join the release commit, for derived artifacts that depend on the version (RFC-1502).

### Changed

- **`flow.cut` and `flow.fix` verify before tagging**: every named package line with an `extract.config.yaml` is extracted to a scratch directory and passes `hooks/extract-verify.sh` before any tag exists (FLOW-CUT-13). A package release therefore needs its `CHANGELOG.md` section integrated before the cut (RFC-1502).
- **`flow.push` publishes per line only the highest pending tag**: lower tags are recorded as superseded and never extracted, so an older version can no longer follow a newer one onto the destination. The exit code counts only this run (RFC-1503).
- **Locks recover from dead holders**: flow locks and RFC/ADR stamp locks of a process that is provably gone on this host are broken at once with a warning; stamp locks also gain an age limit (RFC-1504).

### Fixed

- The check-counters journal no longer recreates a removed workspace root, which left an orphan directory beside the repository after `flow.integrate`.
- `mission.archive` and materialization restore the tracked `pnpm-lock.yaml` after their install step, so opening or archiving a mission leaves no lockfile diff (RFC-1505).

## [9.2.3] — 2026-11-03

_First published release of the fixed branch model — see 9.2.2 for its content. `9.2.2` was tagged but not published: the standalone CI failed one test whose fixture relied on a global git identity._

### Fixed

- **Test fixture**: the fake extract in the `flow.push` publication tests gives the destination repository its own git identity, so the reconcile-merge test passes on runners without a global identity.

## [9.2.2] — 2026-11-03

_The fixed branch model ships. `9.2.0` and `9.2.1` were tagged but never published: their extraction failed verification (monorepo-bound tests, then this missing changelog section). `9.2.2` is the first published release of the line and carries everything below._

### Added

- **Fixed branch model (`flow.*`)**: `develop` and `main` are protected by managed guard hooks (`pre-commit`, `pre-merge-commit`, `pre-push`); work happens on `auto/session-…`, `auto/task-…` and `auto/fix-…` branches, each in its own worktree beside the repository, tracked in a local registry inside the git directory (RFC-1486, RFC-1487).
- **`flow.install`** adopts an existing repository: fast-forwards `develop`, writes package markers, sets baseline release tags and reports pre-program tags without touching them (RFC-1486, RFC-1498).
- **Release lines from tags**: versions derive from annotated release tags per line (`v<x.y.z>` for the repository, `<line>@<x.y.z>` for package lines) (RFC-1488).
- **`flow.cut`, `flow.fix`, `flow.backmerge`**: ordinary releases from `develop`, patch releases from `main`, back-merges through a gated port branch; cuts resume after an interruption (RFC-1490).
- **Outbound only by operator command**: `flow.digest` shows the risk-classified unpushed tail, `flow.hold`/`flow.unhold` take an integrated item out of it and back, `flow.push --digest <id>` pushes `develop`, `main` and the new tags atomically and publishes package extracts (RFC-1491).
- **Profiles adopt at birth**: `forge create` repositories are born on the fixed branch model; `forge upgrade` reports adoption state and guard drift but never adopts by itself (RFC-1500).

### Changed

- **Acceptance test probes** run in one instrumented vitest batch; `rfc.validate --id` reads only the frontmatter it needs (RFC-1489).
- **Dry-runs through the werkstatt kernel**: flow handlers receive the kernel's `--dry-run`, and `flow.push` / `flow.hold` dry-runs no longer fetch (RFC-1501).

### Fixed

- `flow.fix --dry-run` plans the fix branch instead of refusing FLOW-FIX-01.
- `mission.archive` leaves the lockfile refresh unstaged on a protected branch instead of leaving it staged after a refused commit.

## [9.1.1] — 2026-11-01

_Documentation sync for the 9.x line._

### Fixed

- **Package docs**: README (EN/UK) updated — 38 skills, the `site-workshop` profile, corrected `os/` autonomy description, and the 9.x capability list; `AGENTS.md` module table repaired (it was split by floating paragraphs) and completed with all 30 modules; `docs/maintainers/publishing.md` now documents the RFC-1252 `publish:forge` flow instead of the retired direct `repo-extract` invocation; `docs/reference/profiles.md` and `cli.md` updated for the 9.x command surface.

## [9.1.0] — 2026-11-01

_Ten implemented RFCs (1476–1485): the ecosystem.commit hardening line (governance linkage, argv validation, staged-ownership and index-scope guards), validation-compliant RFC skeletons, a self-sufficient implement stamp, knowledge collision resolution, YAML scalar linting, trajectory-memory residual debt, and the compass header debt sweep._

### Added

- **Governance linkage + baseline debt inference** (RFC-1476): ecosystem.commit gates infer governance linkage and scope env-input dependencies; baseline debt is detected and scoped.
- **Schema-first argv validation** (RFC-1477): unknown argv flags and enum values are rejected against declared command specs before dispatch.
- **YAML plain-scalar lint** (RFC-1478): `yaml.scalars.validate` flags unquoted colon-space traps in authored YAML (the loud one-line shape and the silent flat→nested-map continuation); the EC-25 staged-YAML gate enforces it at commit time.
- **Staged-ownership guard** (RFC-1479): COMMIT-FGN-01 detects foreign-authorship staged files before ecosystem.commit sweeps the index; `--ignore-foreign` overrides.
- **Knowledge collision resolution** (RFC-1481): `knowledge.conflicts.resolve` resolves K-id collisions; remediation identity dedup and doctor surfacing.
- **Validation-compliant RFC skeletons** (RFC-1482): `rfc.create` emits skeletons satisfying V-45/V-48/V-50 by construction and surfaces contract breaches at authoring time.
- **Self-sufficient implement stamp** (RFC-1483): `rfc.implement.stamp` runs a default repair pass over its ordered prerequisite chain — unchecked-but-evidenced criteria flip and a missing/stale envelope re-emits inside the atomic write (reported under `repaired[]`); `--no-repair` restores the blocking gate.

### Changed

- **ecosystem.commit hardening** (RFC-1484): staged deletions, foreign module-load failures, and ambiguous index scope are handled instead of crashing or sweeping foreign files.
- **Trajectory-memory residual debt** (RFC-1480): rebuild flag, recallId derivation, and hardened malformed-shard handling.
- **Compass header debt sweep** (RFC-1485): the mechanical `compass.header.scaffold` codemod (`--census` writeless manifest) swept the header baseline across the forge, engine, and site trees.

### Fixed

- **Standalone-extract compatibility**: lazy `werkstatt-engine` bridge for session commands keeps `os/werkstatt` handlers loadable inside the standalone repo.
- **doctor checks**: source-scanning checks are gated on an npm-installed forge rather than the monorepo source tree, and the autonomy guard is aligned with FORGE-AUTONOMY-01.
- **session.save**: all-digit short SHAs are accepted in commit extraction.
- **Index builders**: `context.index.build` and `trajectory.index` declare their generated index files.
- **fo-memory-sync**: knowledge files backported from the `.agents` twin.

## [9.0.0] — 2026-11-01

_Major line 9: fifteen governance RFCs (1461–1475) land in one release — agent-session isolation, composite gates, a remediation catalog bound to blocking diagnostics, knowledge authorization binding, gate liveness probes, budgeted context assembly, session audit, trajectory memory, and per-rule execution counters. Ten new `os/` modules ship with matching package exports and standalone CLI registrations._

### Added

- **Remediation catalog for blocking diagnostics** (RFC-1461): `REMEDIATION_CATALOG` entries declare their violated `contract`, a `docRef`, and resolve their own `werkstatt run`/`x.y` command tokens — dead fix-hint tokens are rejected (REMEDIATION-04) so a diagnostic can never prescribe a forbidden action.
- **Per-session worktree isolation** (RFC-1462): `werkstatt.session.open` / `werkstatt.session.close` / `werkstatt.session.status` give each parallel agent session its own git worktree, with resume re-materializing the worktree after interruption.
- **Composite gates** (RFC-1463): commands declaring `compositeGate: true` accumulate the complete violation set in one invocation via `runCompositeGate` — ordering-dependent successors report `skipped: dependency-failed` with the blocking step id; `ensure:` prerequisites run inside pre-flight and land on the report as `ensured[]`; GATE-CMP-01 lints marker'd commands lacking the wiring.
- **Cheap-tier delegation** (RFC-1464): `agent.delegate` + `agent.delegate.tiers.validate` delegate declared mechanical task classes (`delegable[]` in `forge.yaml`) to a verified cheap execution tier, gated per class with schema and boundary constraints.
- **Canonical-reader parity** (RFC-1465): `resolver.doors.audit` audits every declared resolution door in `forge.yaml resolverDoors` against its canonical reader (DOOR-* checks) so multi-door surfaces cannot drift apart.
- **Instruction-layer budget** (RFC-1466): `instructions.budget.validate` enforces `instructions.budget` ceilings on `AGENTS.md` files with exempt-section support; `scar.migrate` moves friction scars into the remediation catalog.
- **Near-duplicate RFC gate** (RFC-1467): `rfc.create` blocks on terminal-kind near-duplicates until `--revise` acknowledges the precedent; `rfc.supersede.propose` surfaces rejected/superseded near-duplicates with declared escalation fields.
- **Knowledge authorization binding** (RFC-1468): `knowledge.rebuild` + `knowledge.authz.probe` bind authz-relevant knowledge regions (`knowledge.rebuildRegions`) to authoritative sources and periodic rebuilds — KAUTHZ-01..03.
- **Gate liveness probes** (RFC-1469): `gate.probe` injects a seeded violation fixture at its real workspace path (backup → invoke → restore) to prove the bound check still fires — a silent pass exposes a dead gate; `gate.probe.catalog` reports per-contract coverage and unprobed error-severity rules.
- **Budgeted context assembly** (RFC-1470): `context.index.build` rebuilds the pure-projection unit catalog at `docs/.index/context/`; `context.assemble --task "<desc>"` emits a budgeted slate ranked over lexical + recency + path-overlap channels; `context.slate.eval` reports recall@budget over `docs/context-devset/`.
- **Session audit** (RFC-1471): `session.audit` runs deterministic Stage-A detectors over saved sessions — coverage caveats, circumvention (denied gate → bypass route), blocker deception, generated-file edits, denied retries, false completion claims — and writes per-session `.audit.yaml` sidecars; `session.audit.report` aggregates them into `docs/metrics/session-audit.generated.yaml` and links finding classes to frictions.
- **Trajectory memory** (RFC-1472): `trajectory.index` extracts procedure units from green-verified sessions; `trajectory.recall` returns top-k situation-matched procedures at decision points; `trajectory.outcome.record --helped|--hurt` feeds utility scoring; `--export` emits `forge/trajectory-shard@1` bundles for cross-workshop vending.
- **Per-check marginal contribution** (RFC-1473): `checks.contribution.report` reads the counters journal as the canonical firing source and classifies each gate-catalog rule `earning|silent|redundant|guard` with a recommended action.
- **Check-execution counters** (RFC-1474): every evaluated rule is journaled append-only into `docs/.index/checks/counters.jsonl` (`{runId, ruleId, contract, outcome, at}`); `checks.counters.validate` audits the journal (COUNT-01..02); `checks.counters.export` projects per-rule totals into `docs/metrics/check-counters.generated.yaml` (COUNT-03).
- **Module surface**: conformance, formal, friction, resolver, instructions, agent, knowledge, gate, checks, context, and trajectory modules are registered in the standalone `forge` CLI and exported via new `package.json` subpaths (`./conformance`, `./formal`, `./registry`, `./reachability`, `./compass`, `./os/*-module`).

### Changed

- **Trajectory hardening** (RFC-1475): unit admission binds to resolvable verdict artifacts — a verdict invalidated post-admission drops the unit at rebuild (TRAJ-04); recall/outcome history moved to append-only `recalls.jsonl`/`outcomes.jsonl` (YAML journals retired as write targets and lazy-migrated; a truncated tail drops only the partial record, TRAJ-06); vendored units score under per-producer trust buckets keyed by `{workshopId, sessionClass}`; stale-index detection distinguishes a missing index (TRAJ-01) from an empty/stale one (TRAJ-02).
- Metrics `generatedAt` is deterministic — derived from window data rather than wall-clock.
- Import scanning strips comments before analysis and covers `export default` reachability.

## [8.0.4] — 2026-10-19

_8.0.3 was never published — its extraction push failed CI on a test-level `EPIPE` regression, fixed here; 8.0.4 is the published release._

### Fixed

- **`session.save` metadata extraction** (xrepo handoff from personal-agent): a hex token is recorded under `commits:` only when it resolves to a commit object in the workspace repository — candidates are batch-verified via `git cat-file --batch-check <token>^{commit}`, so random hex ids (approval ids, checksums, foreign-repo shas) are no longer claimed as commits. Path tokens captured from enumerated prose no longer keep trailing sentence punctuation (`:`, `,`, `;`, `.`, `)`, `]`, …) — `packages/agent/data/agent.db:` is now stored as `packages/agent/data/agent.db`.
- **`session.save` on non-git workspaces**: the batch-check stdin writer no longer propagates `EPIPE` when `git cat-file` exits before draining its input — unverifiable candidates are dropped cleanly instead of crashing the save.

## [8.0.2] — 2026-10-19

_Major line 8: verification evidence is now checked against git history and independent verification. `rfc.implement.stamp` gains blocking gates (RFC-IMP-10/11/12), and the `amend` command family is removed. 8.0.0 and 8.0.1 were never published; 8.0.2 is the first 8.x release on npm._

### Added

- **Git-derived probe origin** (`os/rfc/verification-origin.ts`): every probe in the verification envelope carries a derived origin (`self`, `verifier`, `unchanged`, `unresolved`, `presence`), computed from the range between the `status: accepted` transition and HEAD. V-44 rejects WHEN/IF criteria that are evidenced only by presence probes.
- **Stamp gates**: RFC-IMP-10 blocks a declared `expectationSource` that git contradicts. RFC-IMP-11 blocks `verificationTier: high` RFCs when a behavioral criterion has no non-self probe. RFC-IMP-12 requires a committed, passing, subagent-isolated acceptance-verification report; the operator can waive it with `--waive-independent-verification`.
- **`rfc.verify.workspace`**: exports a committed candidate as a tree without git metadata, with self-authored tests and RFC plan, review and session documents removed, for independent acceptance verification.
- **`probe: reachable`** (symbol and command modes), plus a V-45 warning for exported symbols that nothing reaches.
- **`verifyReproduction` binding** and reason-gated test guidance in `fo-idea-implement`, `fo-add-tests` and `fo-fix`. Acceptance-verification mode in `fo-review`.
- **`rfc.implement.stamp --check-criteria`** flips evidenced criteria atomically with the stamp. **`rfc.evidence.sync`** resyncs evidence in one command. **`compass.header.scaffold`** codemod.
- **Compass comment-terminator safety** (COMPASS-CS-08): authored text that would end a comment early is rejected, injected text is neutralized, and `summary.record` reports `neutralized`.

### Changed

- `rfc.verification.emit` checks that generated artifacts are fresh (EVIDENCE-FRESH-01/02/03).
- Governance ids are matched case-insensitively.
- Git subprocesses ignore repository-locating `GIT_*` variables inherited from the environment.

### Removed

- The `amend` command family.

## [7.0.0] — 2026-10-13

_Major: `rfc.implement.stamp` now enforces the RFC-IMP-09 stale-evidence gate and writes the verification envelope itself — the stamp contract and its declared `writes[]` change. The agent operating model ships as a synced normative document and reaches generated `AGENTS.md`._

### Added

- **Evidence-driven agent operating model** (`skills/_shared/agent-operating-model.md`, synced to `.agents/skills/_shared/` by `forge upgrade`): EXPLORE/ROUTINE/GOVERNED work modes, authority boundaries and escalation triggers, a proportionate verification portfolio (STANDARD/HIGH/FORMAL tiers — proportionate checks, not mandatory TDD), expectation-source classes for probes, the evidence trust boundary, and the IMPLEMENTED/VERIFIED/ACCEPTED/RELEASED completion vocabulary
- **RFC-IMP-09 stale-evidence gate** in `rfc.implement.stamp`: recomputes `rfcFileHash` + `acceptanceHash` before mutation and blocks on mismatch, missing hash fields, post-emit probe deletion, or malformed/non-object envelopes (fail-closed)
- **Post-stamp evidence re-emit**: stamping a probe-bearing RFC re-emits its verification envelope in-process after the frontmatter mutation — a stamped RFC never ships a born-stale envelope (`evidenceReEmitted` in the result payload)
- **`rfc.verification.emit --check`**: recomputes evidence and compares the committed envelope on non-volatile fields (`rfcFileHash`, `acceptanceHash`, `probes.length`, `probes[].ok`, `overall`) — exits non-zero with named `mismatches` on divergence or a missing envelope; no writes
- **Probe metadata**: optional `expectationSource` (`self|requirement|independent|external`) and `limitations` on every acceptance-probe kind; optional RFC frontmatter `verificationTier` (`standard|high|formal`, V-43)
- **Skill schema**: optional `notApplicableWhen` and `costNotes` frontmatter fields; `fo-idea` declares `notApplicableWhen` and labels its routing outcomes with work modes
- **Behavioral layer**: generated `AGENTS.md` gains a "Work modes and completion vocabulary" section
- **V-23 archive exemption**: `docs/rfcs/archive/**` no longer blocks validation on historical failed envelopes (archive-freeze precedent)

### Changed

- `normalizeProbes` serialization is now a full recursive key sort with no key filtering — `acceptanceHash` binds the complete probe identity including nested `expect`/`schemaInline` fields; exported for the stamp-side recompute (envelopes emitted before 7.0.0 read as stale once — one `rfc.verification.emit` re-emit heals them)
- `rfc.implement.stamp` declares `docs/rfcs/verification/*.generated.yaml` in `writes[]` (it owns the post-stamp re-emit)
- EXPLORE-mode gloss aligned across the behavioral template and the normative document: isolated-scope experiments permitted, no writes to durable surfaces
- RFC template probe examples carry `criterion:` bindings and the `werkstatt run` command prefix required by the shape validator
- `rfc.implement.stamp` repair hints name the real fixes (re-emit; for probe deletion: restore probes first or remove the stale envelope)

## [6.3.6] — 2026-10-12

### Fixed

- Knowledge sync reports conflicts only when duplicate IDs carry different title, body, or metadata; identical records with reordered metadata fields no longer produce false conflict warnings

## [6.3.5] — 2026-10-12

### Fixed

- `spec.validate` sweep mode scopes to manifest-bearing dirs — directories without `forge-spec.yaml` (authored spec work areas, `docs/specs/live/`) are skipped instead of failing SPEC-02, matching the vendored-packages contract; skipped dirs surface as `skippedDirs` on `SpecValidateResult` and a pretty-output info line (xrepo handoff `xrepo-personal-agent-to-forge-spec-validate-sweep`)
- `--spec=<id>` keeps SPEC-02 when the named dir lacks a manifest; present-but-corrupt manifests still fail SPEC-02 in sweep mode — the skip is by file presence, not parseability
- Docs: agent-guide note on conditional mid-pipeline generates, `context.site` trust, and commit-guard scope semantics

## [6.3.4] — 2026-10-12

_Bumped in-monorepo but never exported or published — superseded same-day by 6.3.5._

## [6.3.3] — 2026-10-11

### Fixed

- `compass.docs.scaffold` derives workspace node id prefixes from directory location (`apps/*` → `app-*`, `packages/*` → `pkg-*`, `services/*` → `svc-*`, dotted elsewhere) instead of detected workspace type — type-derived `pkg-*` ids failed `COMPASS-DOC-02` validation on `apps/` workspaces, so fresh scaffold output now validates clean with zero manual edits
- `forge.agents.generate` emits the "Semantic layer — read first" block into nested generated workspace guides, not only the generated root `AGENTS.md`
- Hand-written `AGENTS.md` files can opt in to the semantic-layer block via the `<!-- forge:semantic-layer -->` sentinel — expanded into a marker-wrapped `forge:begin/end semantic-layer` region that `agents.generate`, `upgrade`, and `doctor --fix` refresh in place without touching surrounding prose; result gains an `injected[]` field and doctor reports injections as fixes
- Docs: `docs/reference/compass-docs.md` documents the workspace id convention and the hand-written opt-in sentinel

## [6.3.2] — 2026-10-10

### Added

- `forge.package.health` publish-readiness gates (RFC-1255): PKG-HEALTH-07 generated-CI script contract (`build`/`lint`/`typecheck`/`test` must exist when `ci.provider` is set), PKG-HEALTH-08 `repository.url` vs `git.remote` slug match for npm provenance, PKG-HEALTH-09 `files[]` src-reachability coverage; `"extractable": false` package.json opt-out for consciously non-extractable published packages
- verify-extract changelog gate — publish flow requires a `CHANGELOG.md` section for the target version
- `resolveWorkspaceTypes` shared helper — prettierignore plan enumerates generated AGENTS.md paths; `forge.doctor` emits severity-aware next-steps and a forge-version-sync warning

### Fixed

- Scaffold `kernel.config.ts` via `forgeModuleLoaders` — stale `forgeXModule` consts silently dropped every module (masked as command-not-found)
- Sync `skills/_shared/` convention docs to npm consumers on `forge init`/`upgrade` — `fo-*` SKILL.md references no longer dangle
- Generated-header `Regenerate` hint dedupes the command-prefix namespace (`forge forge.agents.generate` → `forge agents.generate`); single blank line after generated headers (doctor stale-check ping-pong)
- `forge.package.health` — `WorkspaceIO` type import routed through the inlined ADR-0019 copy (standalone typecheck green)
- Test suite covered by typecheck — tsconfig split into noEmit base + `tsconfig.build.json`, 23 latent type errors drained
- Bump `@warpgogol/repo-extract` to `^1.5.0` — RFC-0132 self-healing standalone manifests + NPM_TOKEN bootstrap

## [6.3.1] — 2026-10-10

### Fixed

- `forge.package.health` — PKG-HEALTH-02 retuned to the repo-extract generated-CI model (RFC-1254); extractable packages declare their standalone lint tooling

## [6.3.0] — 2026-10-10

### Added

- Compass corpus docs lifecycle (RFC-1253): `compass.docs.scaffold` + `compass.docs.validate` commands, corpus templates, `--compass-docs` flag on `forge create`/`init`/`upgrade`, doctor convention notices for corpus docs outside `docs/` with a scaffold remediation hint, `forge.validate` `compassDocs` section feeding `allPassed`, and `forge.agents.generate` emits a "Semantic layer — read first" block when `paths.compassDocs` resolves
- `forge.package.health` lint-surface probe — PKG-HEALTH-06 (RFC-1254)
- `diagnostic.rule-id.validate` gate — RULEID-CANONICAL-01 (RFC-1251)

## [6.2.0] — 2026-10-10

### Fixed

- `compass.docs.validate` glob — closed an unused-var lint defect reintroduced by the RFC-1249 sweep (standalone lint green again)

## [6.1.0] — 2026-10-10

_Exported but not published to npm — superseded same-day by 6.2.0._

### Added

- Export-pipeline hardening (RFC-1252): CI-parity `verify-extract`, `--from-head` publish path, `autoReconcile` on `autoPush` remotes, `extraGitignore` dest-side shield, EC-20 staged-file lint gate in `ecosystem.commit`
- `werkstatt.commands.validate` wired into `packages.check` (RFC-1249)

### Fixed

- Standalone lint failures at HEAD left by the RFC-1250 publish wave

## [6.0.0] — 2026-10-09

### Changed (breaking)

- **RFC-1250: front-loaded operator decisions.** Orchestrated document runs are restructured into four phases — maturation → decision window → resolution → execution. Every run materializes a queue manifest (a single document is a one-item queue), all operator-facing questions are collected into a durable append-only ledger `docs/queues/<id>.decisions.yaml` instead of asked inline, and answers are applied in a single consolidated decision window that doubles as the batch acceptance ceremony (`draft→accepted` moves to the resolution phase). There is no compatibility mode for per-item inline asking inside orchestrator runs.
- `queue.validate` gains **QUEUE-07** (blocking: implementable item with un-parked `open` decisions), **QUEUE-08** (ledger hygiene warnings), ledger↔manifest binding checks (QUEUE-02 family) and `Q-N` uniqueness (QUEUE-05); `next` skips deferred/parked/QUEUE-07-blocked items with a transitive `dependsOn` cascade; JSON output gains per-item and top-level `decisions` totals.
- Pipeline skills gain a `collect`/`finalize` contract (`interview` stays for standalone invocations); `grilling` gains `emit` mode; emergent execution questions auto-resolve with ledger logging — only the closed hard-stop class (DNA, security/privacy, external contracts, irreversible ops, exhausted hard-block) parks an item.

## [5.3.4] — 2026-10-07

### Added

- `forge.doctor` warns on unmanaged skill directories under `skillsDir` — SKILL.md-bearing dirs without a `.forge-managed` marker (RFC-1226)
- `skill.validate` resolves the forge root via `resolveForgeRoot` (RFC-1225); SKILL-17 exempts comment regions (RFC-1227)

### Changed

- `forge.upgrade` preserves operator `forge.yaml` content; `adrImplementStamp` binding promoted (RFC-1224)
- Governance-ID tail widened to accept mission IDs in `<history>` blocks; fail-closed guards on unparseable history tokens (RFC-1220)

## [5.3.3] — 2026-10-06

### Changed

- `fo-idea-plan` skill auto-decides design summits without an operator prompt

## [5.3.2] — 2026-10-04

_No user-facing changes — post-ship version sync._

## [5.3.1] — 2026-10-04

### Fixed

- Standalone CLI flag resolution is schema-driven — a value-less declared flag (e.g. `forge rfc.validate --id`) exits with KERNEL-FLAG-02 instead of crashing; kind-string flags repeated on the command line emit KERNEL-FLAG-02 instead of silently promoting to arrays, while inline values containing `=` are preserved via indexOf split
- Routing table empty for npm consumers — `extractTriggerPhrases` resolves the installed package root
- Generated `hooks.json` falls back to `PWD` when `ROOT_WORKSPACE_PATH` is unset
- `.agents` drift gate tolerated missing `forge.yaml` (standalone skip)
- `WorkspaceIO` port types inlined into `src/types.ts` (ADR-0019) — keeps `npm install` dependency-free in the standalone export

## [5.3.0] — 2026-09-30

### Changed (breaking)

- Skill `SKILL.md` frontmatter `triggers` renamed to `triggerPhrases` — agent-IDE loaders reserve `triggers` for invocation modes

### Added

- Managed `.prettierignore` block for forge-owned generated paths (RFC-1154): marker-driven skill entries, `**/*.generated.yaml`, `docs/sessions/`, `docs/metrics/`, `docs/queues/session-*.yaml`; `.forge-managed` marker manifests with prune; prettier-normal `alignMarkdownTable` emitter
- Editable generated files merge at a `forge:custom` boundary (RFC-1153) — content below the boundary is preserved on regeneration; canonical-footer fallback; `unmapped-customization` skip
- `generates` field on commands — 47 commands declare real marker-bearing artifacts; GENERATES-MISSING sweep
- `mutatesState` declared on all kernel commands (RFC-1173); registry-integrity ratchet closed — `execOnReadOnly` + `mutatingFlags` contracts, `io.readonly` marker, honest `writes[]` (RFC-1176)
- `WorkspaceIO` port propagated across forge utils/handlers (RFC-1152) — kernel callers pass `context.io`, standalone CLI uses an ambient adapter

## [5.2.4] — 2026-09-24

_No user-facing changes — session-end version sync._

## [5.2.3] — 2026-09-24

### Fixed

- `forge.upgrade`/`forge.init` knowledge-file sync is append-only — project-accumulated `K-NNNN` entries are no longer wiped
- Dropped dead provider site-union member and `siteName` from `ForgeRegisteredCommandInfo`
- Unused `MISSION_FILE` constant removed in compass-audit-plan test

## [5.2.2] — 2026-09-24

_Not published to npm — internal version sync; changes listed under 5.2.3._

## [5.2.1] — 2026-09-23

_Not published to npm — changes shipped in 5.2.3._

### Added

- Typed flag schemas on 28 commands + required-flag mentions in 90 command descriptions — KERNEL-FLAG-05/06 (RFC-1145)
- Ledger-eligibility filter applied in compass audit validate/plan/record (RFC-1143)
- CLI hint accuracy and agent-safety hygiene — `rfc.create` hint, EC-14-PARTIAL, amend delegation, ledger scope (RFC-1139)
- Pipeline hygiene — module-scoped exempt entries, archive gitignore guard, promote auto-sync, `rfc.create` claim protocol (RFC-1138)

## [5.2.0] — 2026-09-23

### Added

- `queue.validate` — validates `docs/queues/*.yaml` manifests and reports derived per-item pipeline status; shared resolver; queue module registered (RFC-1140)
- Queue mode — manifest materializes at invocation from a pasted document list

## [5.1.3] — 2026-09-23

### Added

- `site-workshop` stack profile + npm token probe (RFC-1125)
- ADR-IMP-02 acceptance-criteria gate on `adr.implement.stamp`
- `pinned.validate` exempts intra-dir moves
- Fail-closed unresolvable declared profile id (RFC-1118)

### Fixed

- RFC validation closeout — V-28 createdAt monotonicity, supersession lifecycle (V-12/16/17), link integrity (V-19), probe command prefix (V-22), reviewer/evidence/frontmatter fields, kebab-case filenames (V-21), generated projections excluded from scan, terminal statuses exempt from V-32
- forge↔engine package cycle broken — fingerprinting bridges via `@warpgogol/werkstatt-shared`
- Compass leaf-workspace scan paths normalized so workpiece exclusion globs match

## [5.1.2] — 2026-09-19

_Internal version sync — changes listed under 5.1.3._

## [5.1.1] — 2026-09-18

### Fixed

- `forge.agents.generate` and nested AGENTS.md generation silently produced degraded output in the published package: root and behavioral-layer templates were resolved via `import.meta.dirname`, which points at `dist/src/onboarding/` in compiled code — but `tsc` never copies `.md` assets into `dist/`. Templates and stack profiles are now resolved via `resolveForgePackageRoot`, which walks up to the package root and finds the shipped `src/onboarding/templates/` and `profiles/` directories in both source and compiled layouts
- CHANGELOG backfilled for 4.2.0 – 5.1.0

## [5.1.0] — 2026-09-17

### Changed

- RFC-1105: dissolved the `share/` namespace — promoted domain modules and rewrote all consumers to the new subpaths
- `validator.inventory.generate` now builds the full workspace registry (the manifest fast-path produced a single-module actualState)
- `compass` scan-root resolution: `--package` alone now implies the `--packages` scope (previously a silent no-op that scanned the whole repo)

### Fixed

- Test suite repairs after the RFC-1105/RFC-1096 refactors: systemManifestSchema fixtures (RFC-1106), compass excludedPaths policy, banned-literal scan, heavy-test timeouts

## [5.0.0] — 2026-09-16

### Changed

- **Breaking:** Compass header contract v2 (RFC-1094, RFC-1097) — `KEY_DECISIONS` block, compressed `CHANGE_SUMMARY` with history window, canonical block order, `--mode` flag on `compass.validate`. Repositories must run `compass.migrate` to rewrite v1 headers
- RFC-1095: `compass.summary.record` appends governance-ID items to `CHANGE_SUMMARY` at commit time; `compass.summary.trim` rewritten with repair support
- RFC-1096: all Compass policy values (scan roots, extensions, ignored dirs, test patterns, layer/risk rules, workspace-kind map, exclusion globs, governance-ID and boilerplate regexes) externalized into stack profiles and consumer `forge.yaml` `bindings.compass` overrides

### Added

- `compass.migrate` codemod — mechanical v1 → v2 header migration across a workspace (RFC-1097)

## [4.2.4] — 2026-09-16

_Patch release published between 4.2.3 and the 5.0.0 major — no dedicated bump commit; contents folded into the releases around it._

## [4.2.3] — 2026-09-15

### Added

- `forge.file-size.lint` command ported into forge (RFC-1088); SURFACE-01 threshold raised

### Changed

- RFC-1094: Compass header contract v2 — `KEY_DECISIONS`, compressed `CHANGE_SUMMARY`, `--mode` flag
- Standalone CLI now registers all 16 modules — `adr`, `plan`, `audit`, `mission`, `spec`, `program`, `plugin` were previously unreachable via `forge <cmd>`
- vitest `maxWorkers` limited to 50% across packages
- TypeScript pinned to `~5.9.3` (typescript-eslint incompatible with TS 7)
- Dependency updates to latest versions

### Removed

- RFC-1089: forge re-export shims removed from werkstatt-site

## [4.2.2] — 2026-09-13

### Fixed

- Restored Warpgogol attribution line in READMEs

## [4.2.1] — 2026-09-13

### Fixed

- Resolved lint errors (unused vars, `as any` casts)

## [4.2.0] — 2026-09-13

### Added

- `README.uk.md` — Ukrainian readme with agent-based installation instructions
- Agent list restored in Quick start sections

### Changed

- Homepage updated to https://forge.warpgogol.com (RFC-1082)

## [4.1.6] — 2026-09-12

### Changed

- Rewritten README with new positioning: "AI can write the code. Forge keeps the project engineered."
- Restructured documentation into `docs/` with concepts, guides, reference, and maintainers sections (RFC-1080)
- Updated `package.json` description and keywords to reflect repository-native governance positioning

### Added

- `docs/` directory with 13 documentation files
- `CONTRIBUTING.md` — contributor guide
- `SECURITY.md` — security policy
- `CHANGELOG.md` — this file
- `forge public-surface.validate` command — consistency check for README/package.json alignment

### Fixed

- Removed "dependency-free" claim from README (package has runtime dependencies: `yaml`, `zod`, `ajv`, `picomatch`, `trash`, `@aws-sdk/client-s3`)
- Removed Node.js v22.x references from README (package requires `>=24 <25`)
- Removed contradictory "No programming, no terminal, no commands" claim

### Removed

- Deleted stale `warpgogol-forge-2.15.0.tgz` from package root

## 10.6.0

- WorkspaceIOPort widened with `readdir` (typed DirEntry entries — engine
  workspace-io parity shape) and `mkdir` (recursive). Motivated by WP-8
  mechanical-port extractions: copied engine helpers consume exactly these
  verbs, so the plugin-side bridge adapter stays thin. Both verbs honor the
  same grant discipline — reads deny with CapabilityViolation under `none`,
  writes require `readwrite`; deferred space ports delegate with the existing
  unreachable/unreadable semantics.

## 10.7.0

- New `cacheClone` capability + space port: read-only access to the
  systems-cache sibling tree (`<workspaceRoot>/../systems-cache/`). Motivated
  by artifact.store.gc extraction — the chain-head/deployed-lane protection
  reads `<clone>/system-state.yaml`, and without access gc degrades to
  keep-everything. Read-only by design: cache clones are sync-owned;
  write verbs deny regardless of grant. Same scoped/deferred mechanics and
  escape refusal as the other spaces.
