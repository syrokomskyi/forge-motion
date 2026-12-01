/*
<MODULE_CONTRACT>
<purpose>forge.upgrade — additive sync for npm consumers. Refreshes .agents/skills/
from the installed forge package, adds missing binding defaults (RFC-0540) without
overwriting operator-set values, updates forge.syncedVersion, and runs forge.doctor.
With --update-npm, also updates @warpgogol/forge from npm before syncing (skipped in monorepo).</purpose>
<non-goals>
  <item>Do not overwrite operator-set non-null bindings — additive only.</item>
  <item>Do not create forge.yaml — that is forge.create's responsibility.</item>
  <item>Do not modify PREFERENCES.md or AGENTS.md — upgrade is skill + binding sync only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1615: round-3 acceptance counterexamples CX-13..CX-20

Operator-granted third fix round. Proto-named top-level keys now visible
(Object.hasOwn presence), canon()/policyLeaves() distinguish tagged YAML
scalars and non-finite numbers with a cycle guard, a non-map forge.yaml is a
structured CORR-GATE-01 never a TypeError or silent inert, the judged side
reads the HEAD commit (uncommitted reverts/rebinds neither mask nor fabricate
weakenings), --policy-only accept whitelists only policy paths, freezeFiles
negation globs are malformed, and forge.upgrade heals a malformed policy:
block (write-when-absent now reads write-when-not-well-formed).</item>
  <item>RFC-1615: round-4 acceptance counterexamples CX-21..CX-26

Operator-granted fourth fix round. policyLeaves unwinds the cycle guard
after each walk so aliased (anchor-shared) nodes leaf normally — an anchor
re-point is now visible. canon() distinguishes BigInt/non-finite numbers
(intAsBigInt parse, num:/int: tags). isPolicyWellFormed mirrors the
negation-glob malformed rule so forge.upgrade heals !-prefixed freezeFiles.
The isolation strip drops policy:/correctness unconditionally — a
meaningless mutable membership can no longer dead-end the accept path.
Deletions of frozen files honor the verifier trailer pair like any other
touch. lastCommitBody uses :(literal) pathspecs so glob-metachar filenames
cannot borrow a sibling's verifier commit (also closes the same hole in
origin.ts).</item>
  <item>RFC-1616: external verification trust boundary

policy.digest (canonical SHA-256 over the frozen surface), adversarial.run
with a 12-scenario catalog replayed through the real gate in a scratch
clone, flow.push verifier-trailer hard stop (fail-closed on unreadable
forge.yaml), project.owner + push.requireVerifierReview config, trust-boundary
scaffold (CODEOWNERS + forge-policy workflow) and reference docs.</item>
  <item>RFC-1616: close verifier r1 counterexamples for the RFC-1616 trust boundary</item>
  <item>RFC-1616: close RFC-1616 r5 trust-boundary counterexamples</item>
  <item>RFC-1617: outcomeBuildTimeoutMs binding for sites exceeding the 15-minute probe build cap; regenerate command manifest; heal SKILL-17 id + twin drift</item>
  <history>RFC-0543, RFC-0611, RFC-0663, RFC-0664, RFC-1097, RFC-1154, RFC-1224, RFC-1255, RFC-1481, RFC-1500, RFC-1515, RFC-1615</history>
</CHANGE_SUMMARY>
*/

import {
  ensureGitignoreEntry,
  hasTrackedFiles,
} from "../utils/gitignore-entry.ts";
import type { WorkspaceIO } from "../types.ts";
import { resolveIo } from "../utils/io.ts";
import { hasGeneratedMarker, mergeEditableGenerated } from "../utils/index.ts";
import path from "node:path";

import { stringify as stringifyYaml, parse as parseYaml } from "yaml";
import {
  FORGE_CLI_BINDING_DEFAULTS,
  DEFAULT_FORGE_POLICY,
  resolveForgeRoot,
  loadForgeConfig,
  serializeForgeConfig,
  applyForgeYamlPatches,
  resolvePmRunner,
  resolvePmInstall,
  type ForgeConfig,
  type ForgeBindings,
  type ForgeYamlPatch,
} from "../config/forge-config.ts";
import { FORGE_SKILLS, discoverPackSkills } from "../registry.ts";
import { syncKnowledgeFile } from "../knowledge/index.ts";
import { writeFileIfChanged } from "../utils/fs-idempotent.ts";
import {
  writeSkillMarker,
  pruneStaleSkillDirs,
  listFilesRecursive,
  type PruneResult,
  writeSkillMarkerSync,
} from "./skill-markers.ts";
import {
  planPrettierignore,
  applyPrettierignore,
  type PrettierignoreResult,
} from "./prettierignore.ts";
import { generateNestedAgentsMd } from "./nested-agents-generate.ts";
import { resolveWorkspaceTypes } from "./workspace-discovery.ts";
import { scaffoldMemoryLayer } from "./memory-scaffold.ts";
import { scaffoldTrustBoundary } from "./trust-boundary.ts";
import type { SkippedSkill } from "./init.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeNextStep,
  ForgeRuntimeContext,
} from "../types.ts";

export interface UpgradeResult {
  command: "forge.upgrade";
  status: "pass" | "noop" | "fail";
  fromVersion: string;
  toVersion: string;
  skillsUpdated: string[];
  bindingsAdded: { key: string; value: string }[];
  skippedSkills: SkippedSkill[];
  nestedAgentsGenerated: string[];
  /** RFC-1153: dry-run only — nested guides whose merged output differs from disk. */
  nestedAgentsPlanned: string[];
  /** RFC-1153: files merged with a carried custom tail below the boundary. */
  nestedAgentsPreserved: string[];
  /** RFC-1153: hand-written or unmapped files skipped by the merge. */
  nestedAgentsSkipped: string[];
  memoryScaffold: {
    created: string[];
    gitignoreUpdated: boolean;
    skipped: string[];
  };
  npmUpdated: boolean;
  npmUpdateSkipped: string | null;
  latestNpmVersion: string | null;
  npmVersionWarning: string | null;
  doctorReport: unknown;
  // RFC-1154: reconcile phase results (runs on every upgrade incl. noop).
  skillsPruned: string[];
  skillsKeptWithConsumerFiles: string[];
  prettierignore: PrettierignoreResult;
  /** Knowledge entries diverging between package and project — local kept. */
  knowledgeConflicts?: string[];
  /** Repo-relative path of the written conflicts report, when any. */
  knowledgeConflictsReport?: string | null;
  /** RFC-1500: fixed-branch-model adoption report — read-only, never mutates. */
  flow?: {
    state: "adopted" | "not-adopted" | "exempt" | "guard-drift";
    nextSteps: string[];
  };
  /** RFC-1615: the `policy:` block was scaffolded by this run. */
  policyScaffolded?: boolean;
  /** RFC-1616: trust-boundary files scaffolded by this run (write-when-absent). */
  trustBoundaryScaffolded?: string[];
}

/**
 * RFC-1500 step 3 — classify the repository's fixed-branch-model state.
 * Read-only: detectRepoKind, isFlowAdopted and committed-hook comparisons
 * only; upgrade never runs flow.install and never creates or moves a branch.
 * Returns null when the repository kind cannot be determined — the caller
 * warns and omits the field rather than failing.
 */
async function detectFlowReport(
  workspaceRoot: string,
  io: WorkspaceIO,
): Promise<NonNullable<UpgradeResult["flow"]> | null> {
  const { detectRepoKind } = await import("../../os/flow/repo-kind.ts");
  const { isFlowAdopted } = await import("../../os/flow/index.ts");
  const { git, topLevel } = await import("../../os/flow/git.ts");
  const {
    mergeManagedBlockForMode,
    readGuardAsset,
    GUARD_FILE,
    PRECOMMIT_FILE,
    PREMERGE_FILE,
    PREPUSH_FILE,
  } = await import("../../os/flow/guard-files.ts");

  const repoRoot = (await topLevel(workspaceRoot, io)) ?? workspaceRoot;
  const detection = await detectRepoKind(repoRoot, io);
  if (!detection.ok) return null;
  if (detection.repoKind.kind === "exempt")
    return { state: "exempt", nextSteps: [] };
  if (detection.repoKind.kind === "ungoverned") return null;

  if (!(await isFlowAdopted(repoRoot, io))) {
    return {
      state: "not-adopted",
      nextSteps: [
        "Preview adoption: pnpm exec forge flow.install --dry-run",
        "Read the fixed branch model guide: packages/forge/docs/branch-model.md",
      ],
    };
  }

  // Guard drift — the committed hook surface on develop must match what the
  // installed Forge ships. mergeManagedBlockForMode returns null exactly when
  // the committed block equals the canonical managed block (same test
  // flow.install applies to working-tree content).
  const guard = await git(repoRoot, io, ["show", `develop:${GUARD_FILE}`]);
  let drift = guard.exitCode !== 0 || guard.stdout !== readGuardAsset();
  if (!drift) {
    for (const [file, mode] of [
      [PRECOMMIT_FILE, "pre-commit"],
      [PREMERGE_FILE, "pre-merge-commit"],
      [PREPUSH_FILE, "pre-push"],
    ] as const) {
      const res = await git(repoRoot, io, ["show", `develop:${file}`]);
      if (
        res.exitCode !== 0 ||
        mergeManagedBlockForMode(res.stdout, mode) !== null
      ) {
        drift = true;
        break;
      }
    }
  }
  return drift
    ? {
        state: "guard-drift",
        nextSteps: [
          "Re-run pnpm exec forge flow.install — it replaces the guard block",
        ],
      }
    : { state: "adopted", nextSteps: [] };
}

async function isMonorepoForge(
  workspaceRoot: string,
  io: WorkspaceIO,
): Promise<boolean> {
  return io.exists(
    path.join(workspaceRoot, "packages", "forge", "package.json"),
  );
}

async function updateNpmPackage(
  workspaceRoot: string,
  config: ForgeConfig,
  isDryRun: boolean,
  io: WorkspaceIO,
): Promise<{ updated: boolean; skipped: string | null }> {
  if (await isMonorepoForge(workspaceRoot, io)) {
    return {
      updated: false,
      skipped: "monorepo (local package, not npm-installed)",
    };
  }

  const pm = config.project.packageManager;
  const installCmd = resolvePmInstall(pm);
  const installArgs = installCmd.split(/\s+/);

  if (isDryRun) {
    return { updated: false, skipped: "dry-run" };
  }

  const result = await io
    .exec(
      installArgs[0]!,
      [...installArgs.slice(1), "@warpgogol/forge@latest"],
      {
        cwd: workspaceRoot,
        timeoutMs: 120_000,
      },
    )
    .catch(() => null);
  if (result && result.exitCode === 0) {
    return { updated: true, skipped: null };
  }
  return {
    updated: false,
    skipped: "install failed (network error or registry unavailable)",
  };
}

async function readForgePackageVersion(
  forgeRoot: string,
  io: WorkspaceIO,
): Promise<string> {
  const pkgPath = path.join(forgeRoot, "package.json");
  const pkg = JSON.parse(await io.readFile(pkgPath)) as { version?: string };
  return pkg.version ?? "0.0.0-unknown";
}

async function checkLatestNpmVersion(
  workspaceRoot: string,
  installedVersion: string,
  isMonorepo: boolean,
  io: WorkspaceIO,
): Promise<{ latest: string | null; warning: string | null }> {
  if (isMonorepo) {
    return { latest: null, warning: null };
  }
  try {
    const result = await io.exec(
      "npm",
      ["view", "@warpgogol/forge", "version"],
      {
        cwd: workspaceRoot,
        timeoutMs: 15_000,
      },
    );
    if (result.exitCode !== 0)
      throw new Error(result.stderr || "npm view failed");
    const latest = result.stdout.trim();
    if (!latest || !/^\d+\.\d+\.\d+/.test(latest)) {
      return { latest: null, warning: null };
    }
    if (latest !== installedVersion) {
      const pm = (() => {
        try {
          const config = loadForgeConfig(workspaceRoot);
          return resolvePmInstall(config.project.packageManager);
        } catch {
          return "npm install";
        }
      })();
      return {
        latest,
        warning: `Forge ${installedVersion} is installed, but ${latest} is available on npm. Run: ${pm} @warpgogol/forge@latest`,
      };
    }
    return { latest, warning: null };
  } catch {
    return { latest: null, warning: null };
  }
}

async function syncForgeSkills(
  workspaceRoot: string,
  forgeRoot: string,
  skillsDir: string,
  dryRun: boolean,
  io: WorkspaceIO,
): Promise<{ updated: string[]; knowledgeConflicts: string[] }> {
  const updated: string[] = [];
  const knowledgeConflicts: string[] = [];
  // RFC-1648: generated view — untracked by construction (see init.ts),
  // unless the repository already versions the tree (an ignore entry would
  // only hide new skill files there).
  if (!dryRun && !hasTrackedFiles(workspaceRoot, skillsDir)) {
    ensureGitignoreEntry(workspaceRoot, `${skillsDir}/`);
  }
  const agentsSkillsDir = path.join(workspaceRoot, skillsDir);

  for (const skill of FORGE_SKILLS) {
    const srcPath = path.join(forgeRoot, skill.path);
    if (!(await io.exists(srcPath))) continue;

    const skillName = skill.name;
    const destDir = path.join(agentsSkillsDir, skillName);
    const destPath = path.join(destDir, "SKILL.md");

    if (!dryRun) {
      await io.mkdir(destDir);
      const content = await io.readFile(srcPath);
      await writeFileIfChanged(destPath, content, io);

      // RFC-1154: marker manifest lists SKILL.md + knowledge files that carry
      // pure forge content. Merged/skipped knowledge files hold consumer
      // entries — excluded so a stale dir is kept rather than deleted.
      const markerFiles = ["SKILL.md"];

      // Sync knowledge files (append-only — never overwrite local entries)
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (fmMatch) {
        try {
          const fm = parseYaml(fmMatch[1]) as Record<string, unknown>;
          const knowledgeFiles = fm["knowledge"];
          if (Array.isArray(knowledgeFiles)) {
            const skillSrcDir = path.dirname(srcPath);
            for (const kf of knowledgeFiles) {
              if (typeof kf !== "string") continue;
              const kfSrcPath = path.join(skillSrcDir, kf);
              const kfDestPath = path.join(destDir, kf);
              if (await io.exists(kfSrcPath)) {
                const syncResult = syncKnowledgeFile(kfSrcPath, kfDestPath);
                for (const id of syncResult.conflicts) {
                  knowledgeConflicts.push(`${skillName}/${kf}#${id}`);
                }
                if (
                  syncResult.action === "copied" ||
                  syncResult.action === "unchanged"
                ) {
                  markerFiles.push(kf);
                }
              }
            }
          }
        } catch {
          // Frontmatter parse error — SKILL-01 will catch in validation
        }
      }
      await writeSkillMarker(destDir, markerFiles, io);
    }
    updated.push(skillName);
  }

  return { updated, knowledgeConflicts };
}

async function syncSharedKnowledge(
  workspaceRoot: string,
  forgeRoot: string,
  skillsDir: string,
  dryRun: boolean,
  io: WorkspaceIO,
): Promise<{ updated: string[]; knowledgeConflicts: string[] }> {
  const updated: string[] = [];
  const knowledgeConflicts: string[] = [];
  const srcPath = path.join(
    forgeRoot,
    "skills",
    "shared",
    "knowledge",
    "learned-principles.md",
  );
  if (!(await io.exists(srcPath))) return { updated, knowledgeConflicts };

  const destDir = path.join(workspaceRoot, skillsDir, "shared-knowledge");
  const destPath = path.join(destDir, "learned-principles.md");

  if (!dryRun) {
    await io.mkdir(destDir);
    const syncResult = syncKnowledgeFile(srcPath, destPath);
    for (const id of syncResult.conflicts) {
      knowledgeConflicts.push(`shared-knowledge/learned-principles.md#${id}`);
    }
    // RFC-1154: marker lists the file only when its content is purely forge's.
    const markerFiles =
      syncResult.action === "copied" || syncResult.action === "unchanged"
        ? ["learned-principles.md"]
        : [];
    await writeSkillMarker(destDir, markerFiles, io);
  }
  updated.push("shared-knowledge");
  return { updated, knowledgeConflicts };
}

/**
 * Sync `_shared/` convention docs (fo-pipeline-conventions.md et al.) into
 * `.agents/skills/_shared/`. fo-* SKILL.md files link these by relative path —
 * without the copy the references dangle for npm consumers. Verbatim sync like
 * SKILL.md, forge-managed via marker so a dropped upstream dir prunes cleanly.
 */
async function syncSharedConventions(
  workspaceRoot: string,
  forgeRoot: string,
  skillsDir: string,
  dryRun: boolean,
  io: WorkspaceIO,
): Promise<{ updated: string[] }> {
  const srcDir = path.join(forgeRoot, "skills", "_shared");
  if (!(await io.exists(srcDir))) return { updated: [] };

  const files = await listFilesRecursive(srcDir, io);
  if (files.length === 0) return { updated: [] };

  if (!dryRun) {
    const destDir = path.join(workspaceRoot, skillsDir, "_shared");
    await io.mkdir(destDir);
    for (const rel of files) {
      const content = await io.readFile(path.join(srcDir, rel));
      await writeFileIfChanged(path.join(destDir, rel), content, io);
    }
    await writeSkillMarker(destDir, files, io);
  }
  return { updated: ["_shared"] };
}

/**
 * RFC-1648: sync plugin-contributed skills into the generated tree. Sources are
 * active plugins' skillsDirs resolved through the standard SDK loader — one
 * code path for npm and project-local species. Name conflicts with forge or
 * pack skills skip (the first writer wins, conflict is reported, never merged).
 */
async function syncPluginSkills(
  workspaceRoot: string,
  skillsDir: string,
  dryRun: boolean,
  io: WorkspaceIO,
  alreadyWritten: Set<string>,
): Promise<{ updated: string[]; skipped: SkippedSkill[] }> {
  const updated: string[] = [];
  const skipped: SkippedSkill[] = [];
  const agentsSkillsDir = path.join(workspaceRoot, skillsDir);
  let plugins: Array<{ manifest: { id: string }; skillsDir: string | null }> =
    [];
  try {
    const { loadConsumerPlugins } = await import("../sdk/cli-bridge.ts");
    const loaded = await loadConsumerPlugins(workspaceRoot);
    plugins = loaded.plugins;
  } catch {
    return { updated, skipped };
  }
  for (const plugin of plugins) {
    if (!plugin.skillsDir) continue;
    let entries: Array<{ name: string; isDirectory: boolean }> = [];
    try {
      const raw = await io.readdir(plugin.skillsDir);
      entries = raw.map((e) => ({ name: e.name, isDirectory: e.isDirectory }));
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      const skillSrcDir = path.join(plugin.skillsDir, entry.name);
      if (!(await io.exists(path.join(skillSrcDir, "SKILL.md")))) continue;
      if (alreadyWritten.has(entry.name)) {
        skipped.push({
          name: entry.name,
          reason: `conflict — already provided (plugin ${plugin.manifest.id})`,
        });
        continue;
      }
      const destDir = path.join(agentsSkillsDir, entry.name);
      if (!dryRun) {
        const written: string[] = [];
        const walk = async (dir: string, rel: string): Promise<void> => {
          for (const e of await io.readdir(dir)) {
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory) await walk(path.join(dir, e.name), r);
            else {
              await io.mkdir(path.dirname(path.join(destDir, r)));
              await io.copyFile(path.join(dir, e.name), path.join(destDir, r));
              written.push(r);
            }
          }
        };
        await walk(skillSrcDir, "");
        writeSkillMarkerSync(destDir, written);
      }
      alreadyWritten.add(entry.name);
      updated.push(entry.name);
    }
  }
  return { updated, skipped };
}

async function syncPackSkills(
  workspaceRoot: string,
  config: ForgeConfig,
  skillsDir: string,
  dryRun: boolean,
  io: WorkspaceIO,
): Promise<{
  updated: string[];
  skipped: SkippedSkill[];
  knowledgeConflicts: string[];
}> {
  const updated: string[] = [];
  const skipped: SkippedSkill[] = [];
  const knowledgeConflicts: string[] = [];
  const agentsSkillsDir = path.join(workspaceRoot, skillsDir);
  let packSkills: ReturnType<typeof discoverPackSkills> = [];
  try {
    packSkills = discoverPackSkills(workspaceRoot, config);
  } catch {
    // Manifest missing or invalid — skip pack skill sync
  }
  const forgeSkillNames = new Set(FORGE_SKILLS.map((s) => s.name));

  for (const skill of packSkills) {
    const srcPath = path.join(workspaceRoot, skill.dir, skill.path);
    if (!(await io.exists(srcPath))) continue;

    const skillName = skill.name;

    if (forgeSkillNames.has(skillName)) {
      skipped.push({ name: skillName, reason: "conflict with Forge skill" });
      continue;
    }

    const destDir = path.join(agentsSkillsDir, skillName);
    const destPath = path.join(destDir, "SKILL.md");

    if (!dryRun) {
      await io.mkdir(destDir);
      const content = await io.readFile(srcPath);
      await writeFileIfChanged(destPath, content, io);

      // RFC-1154: same marker rule as forge skills — merged/skipped knowledge
      // files carry consumer entries and are excluded from the manifest.
      const markerFiles = ["SKILL.md"];

      // Sync knowledge files (append-only — never overwrite local entries)
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (fmMatch) {
        try {
          const fm = parseYaml(fmMatch[1]) as Record<string, unknown>;
          const knowledgeFiles = fm["knowledge"];
          if (Array.isArray(knowledgeFiles)) {
            const skillSrcDir = path.dirname(srcPath);
            for (const kf of knowledgeFiles) {
              if (typeof kf !== "string") continue;
              const kfSrcPath = path.join(skillSrcDir, kf);
              const kfDestPath = path.join(destDir, kf);
              if (await io.exists(kfSrcPath)) {
                const syncResult = syncKnowledgeFile(kfSrcPath, kfDestPath);
                for (const id of syncResult.conflicts) {
                  knowledgeConflicts.push(`${skillName}/${kf}#${id}`);
                }
                if (
                  syncResult.action === "copied" ||
                  syncResult.action === "unchanged"
                ) {
                  markerFiles.push(kf);
                }
              }
            }
          }
        } catch {
          // Frontmatter parse error
        }
      }
      await writeSkillMarker(destDir, markerFiles, io);
    }
    updated.push(skillName);
  }

  return { updated, skipped, knowledgeConflicts };
}

/**
 * RFC-1154 reconcile phase — runs on every forge upgrade, including the
 * same-version noop path: markers for synced dirs, prune stale marked dirs,
 * managed .prettierignore block. Idempotent; dry-run passes through.
 */
async function reconcileGeneratedSurface(
  workspaceRoot: string,
  forgeRoot: string,
  config: ForgeConfig,
  dryRun: boolean,
  io: WorkspaceIO,
): Promise<{
  updated: string[];
  knowledgeConflicts: string[];
  skipped: SkippedSkill[];
  prune: PruneResult;
  prettierignore: PrettierignoreResult;
  /** Non-fatal reconcile failures — surface as warnings, never block upgrade. */
  warnings: string[];
}> {
  const forgeSkillsResult = await syncForgeSkills(
    workspaceRoot,
    forgeRoot,
    config.paths.skillsDir,
    dryRun,
    io,
  );
  const packResult = await syncPackSkills(
    workspaceRoot,
    config,
    config.paths.skillsDir,
    dryRun,
    io,
  );
  const sharedKnowledgeResult = await syncSharedKnowledge(
    workspaceRoot,
    forgeRoot,
    config.paths.skillsDir,
    dryRun,
    io,
  );
  const sharedConventionsResult = await syncSharedConventions(
    workspaceRoot,
    forgeRoot,
    config.paths.skillsDir,
    dryRun,
    io,
  );

  const alreadyWritten = new Set([
    ...forgeSkillsResult.updated,
    ...packResult.updated,
  ]);
  const pluginResult = await syncPluginSkills(
    workspaceRoot,
    config.paths.skillsDir,
    dryRun,
    io,
    alreadyWritten,
  );

  const currentSyncSet = new Set([
    ...forgeSkillsResult.updated,
    ...packResult.updated,
    ...pluginResult.updated,
    ...sharedKnowledgeResult.updated,
    ...sharedConventionsResult.updated,
  ]);

  const warnings: string[] = [];

  let prune: PruneResult = { pruned: [], keptWithConsumerFiles: [] };
  if (!dryRun) {
    try {
      prune = await pruneStaleSkillDirs(
        path.join(workspaceRoot, config.paths.skillsDir),
        currentSyncSet,
        io,
      );
    } catch (err) {
      warnings.push(`stale skill dir prune failed: ${(err as Error).message}`);
    }
  }

  let prettierignore: PrettierignoreResult = "skipped";
  if (!dryRun) {
    try {
      prettierignore = await applyPrettierignore(
        workspaceRoot,
        await planPrettierignore(workspaceRoot, config.paths.skillsDir, io, {
          workspaceTypes: resolveWorkspaceTypes(config, forgeRoot),
          workspaceSkipDirs: config.bindings?.workspaces?.skipDirs,
        }),
        io,
      );
    } catch (err) {
      warnings.push(
        `.prettierignore reconcile failed: ${(err as Error).message}`,
      );
    }
  }

  return {
    updated: [
      ...forgeSkillsResult.updated,
      ...packResult.updated,
      ...pluginResult.updated,
      ...sharedKnowledgeResult.updated,
      ...sharedConventionsResult.updated,
    ],
    knowledgeConflicts: [
      ...forgeSkillsResult.knowledgeConflicts,
      ...packResult.knowledgeConflicts,
      ...sharedKnowledgeResult.knowledgeConflicts,
    ],
    skipped: [...packResult.skipped, ...pluginResult.skipped],
    prune,
    prettierignore,
    warnings,
  };
}

/**
 * Knowledge-conflict report — the full divergence list lands in
 * `.forge/knowledge-conflicts.txt` (overwritten each run, no churn); the
 * console keeps a one-line summary + path instead of a 60+ entry dump.
 */
async function writeKnowledgeConflictsReport(
  workspaceRoot: string,
  conflicts: string[],
  io: WorkspaceIO,
): Promise<string | null> {
  const rel = ".forge/knowledge-conflicts.txt";
  try {
    // RFC-1515 AC-5: the writer self-ensures .gitignore coverage — the report
    // must never count as worktree dirt (the pinned-audit.log pattern).
    const gitignorePath = path.join(workspaceRoot, ".gitignore");
    try {
      const existing = await io.readFile(gitignorePath);
      if (!existing.split("\n").some((line) => line.trim() === rel)) {
        await io.writeFile(gitignorePath, `${existing.trimEnd()}\n${rel}\n`);
      }
    } catch {
      await io.writeFile(gitignorePath, `${rel}\n`);
    }
    await io.writeFile(
      path.join(workspaceRoot, rel),
      [
        "# forge.upgrade knowledge conflicts — local project versions were kept.",
        "# Review and merge the package entries manually, then delete this file.",
        `# generated: ${new Date().toISOString()}`,
        "",
        ...conflicts.map((c) => `- ${c}`),
        "",
      ].join("\n"),
    );
    return rel;
  } catch {
    return null;
  }
}

async function reportKnowledgeConflicts(
  workspaceRoot: string,
  conflicts: string[],
  isDryRun: boolean,
  io: WorkspaceIO,
  logger: ForgeRuntimeContext["logger"],
): Promise<string | null> {
  if (conflicts.length === 0) return null;
  const reportPath = isDryRun
    ? null
    : await writeKnowledgeConflictsReport(workspaceRoot, conflicts, io);
  logger.warn(
    `forge.upgrade: ${conflicts.length} knowledge entr${conflicts.length === 1 ? "y" : "ies"} ` +
      `diverge between package and project — local versions kept` +
      (reportPath ? `; list: ${reportPath}` : ""),
  );
  return reportPath;
}

function addMissingBindingDefaults(
  config: ForgeConfig,
  dryRun: boolean,
): { key: string; value: string }[] {
  if (!config.bindings) return [];

  const pm = config.project.packageManager;
  const runner = resolvePmRunner(pm);
  const added: { key: string; value: string }[] = [];

  for (const entry of FORGE_CLI_BINDING_DEFAULTS) {
    const bareKey = entry.key.replace("commands.", "") as Exclude<
      keyof ForgeBindings["commands"],
      "outcomeBuildTimeoutMs"
    >;
    const currentValue = config.bindings.commands[bareKey];

    if (currentValue === null || currentValue === undefined) {
      const resolvedValue = `${runner} ${entry.template}`;
      added.push({ key: entry.key, value: resolvedValue });

      if (!dryRun) {
        config.bindings.commands[bareKey] = resolvedValue;
      }
    }
  }

  return added;
}

async function updateSyncedVersion(
  workspaceRoot: string,
  config: ForgeConfig,
  version: string,
  bindingsAdded: { key: string; value: string }[],
  dryRun: boolean,
  io: WorkspaceIO,
  warn: (msg: string) => void,
): Promise<void> {
  if (dryRun) return;

  // Keep the in-memory config truthful for downstream steps (doctor).
  config.forge = { syncedVersion: version };

  // RFC-1224: patch the existing document — syncedVersion plus newly added
  // binding defaults — instead of re-serializing, so consumer-owned keys,
  // sections, comments and ordering survive the rewrite.
  const patches: ForgeYamlPatch[] = [
    { path: ["forge", "syncedVersion"], value: version },
    ...bindingsAdded.map((b) => ({
      path: ["bindings", ...b.key.split(".")],
      value: b.value,
    })),
    // RFC-1615 (Q-3): scaffold the policy block when absent — and heal a
    // declared-but-malformed one (CX-20): a non-conforming `policy:` is not a
    // tuned block, and without healing every gate run refuses CORR-GATE-01
    // with no in-repo forward path. A well-formed tuned block is never
    // rewritten.
    ...(isPolicyWellFormed(config.policy)
      ? []
      : [{ path: ["policy"], value: DEFAULT_FORGE_POLICY }]),
  ];
  const forgeYamlPath = path.join(workspaceRoot, "forge.yaml");
  const raw = await io.readFile(forgeYamlPath).catch(() => null);
  const patched = raw === null ? null : applyForgeYamlPatches(raw, patches);
  if (patched !== null) {
    await io.writeFile(forgeYamlPath, patched);
    return;
  }
  warn(
    "forge.upgrade: forge.yaml patch failed — falling back to full serialization (schema-unknown keys may be dropped)",
  );
  // RFC-1118: serializeForgeConfig writes the declared profile id verbatim —
  // never the resolved StackProfile object, never drops an unresolvable id.
  await io.writeFile(
    forgeYamlPath,
    stringifyYaml(serializeForgeConfig(config)),
  );
}

/**
 * RFC-1615 (CX-12): a version-noop upgrade must still scaffold `policy:` —
 * adoption of the trust boundary can't wait for the next forge release.
 * Write-when-absent; a consumer-tuned block is never rewritten.
 */
/**
 * RFC-1615 (CX-20): mirrors the gate's malformed rule — a `policy:` that is
 * not a `{mutable?, additive?, freezeFiles?}` map of string lists is not a
 * tuned block and may be healed by upgrade.
 */
function isPolicyWellFormed(policy: unknown): boolean {
  if (policy === null || typeof policy !== "object" || Array.isArray(policy))
    return false;
  const obj = policy as Record<string, unknown>;
  return (
    ["mutable", "additive", "freezeFiles"].every(
      (k) =>
        obj[k] === undefined ||
        (Array.isArray(obj[k]) &&
          (obj[k] as unknown[]).every((m) => typeof m === "string")),
    ) &&
    // mirror the gate: a `!`-prefixed freezeFiles glob is a picomatch
    // negation — malformed, and healable by upgrade (RFC-1615 review CX-23)
    !(
      Array.isArray(obj["freezeFiles"]) &&
      (obj["freezeFiles"] as unknown[]).some(
        (g) => typeof g === "string" && g.startsWith("!"),
      )
    )
  );
}

async function applyPolicyScaffold(
  workspaceRoot: string,
  config: ForgeConfig,
  dryRun: boolean,
  io: WorkspaceIO,
  warn: (msg: string) => void,
): Promise<boolean> {
  if (dryRun || isPolicyWellFormed(config.policy)) return false;
  const forgeYamlPath = path.join(workspaceRoot, "forge.yaml");
  const raw = await io.readFile(forgeYamlPath).catch(() => null);
  if (raw === null) return false;
  const patched = applyForgeYamlPatches(raw, [
    { path: ["policy"], value: DEFAULT_FORGE_POLICY },
  ]);
  if (patched === null) {
    warn(
      "forge.upgrade: policy scaffold patch failed — policy: block not added",
    );
    return false;
  }
  if (patched === raw) return false;
  await io.writeFile(forgeYamlPath, patched);
  config.policy = {
    mutable: [...DEFAULT_FORGE_POLICY.mutable],
    additive: [...DEFAULT_FORGE_POLICY.additive],
    freezeFiles: [...DEFAULT_FORGE_POLICY.freezeFiles],
  };
  return true;
}

export async function runUpgrade(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<UpgradeResult>> {
  const { workspaceRoot, dryRun } = context;
  const fio = resolveIo(context.io);
  const isDryRun = dryRun || input.flags["dry-run"] === true;
  const isUpdateNpm = input.flags["update-npm"] === true;

  // Step 0: Check forge.yaml exists
  const forgeYamlPath = path.join(workspaceRoot, "forge.yaml");
  if (!(await fio.exists(forgeYamlPath))) {
    return {
      data: {
        command: "forge.upgrade",
        status: "fail",
        fromVersion: "",
        toVersion: "",
        skillsUpdated: [],
        bindingsAdded: [],
        skippedSkills: [],
        nestedAgentsGenerated: [],
        nestedAgentsPlanned: [],
        nestedAgentsPreserved: [],
        nestedAgentsSkipped: [],
        memoryScaffold: { created: [], gitignoreUpdated: false, skipped: [] },
        npmUpdated: false,
        npmUpdateSkipped: null,
        latestNpmVersion: null,
        npmVersionWarning: null,
        doctorReport: null,
        skillsPruned: [],
        skillsKeptWithConsumerFiles: [],
        prettierignore: "skipped",
      },
      nextSteps: [
        {
          action: "Run 'forge create' to create forge.yaml first",
          kind: "required",
        },
      ],
      exitCode: 1,
      summary:
        "[forge.upgrade] FAIL — forge.yaml not found. Run 'forge create' first.",
    };
  }

  // Step 0.5: Update npm package if --update-npm flag is set
  let npmUpdated = false;
  let npmUpdateSkipped: string | null = null;
  if (isUpdateNpm) {
    let configForNpm: ForgeConfig;
    try {
      configForNpm = loadForgeConfig(workspaceRoot);
    } catch {
      configForNpm = {
        project: { packageManager: "npm" },
      } as unknown as ForgeConfig;
    }
    const npmResult = await updateNpmPackage(
      workspaceRoot,
      configForNpm,
      isDryRun,
      fio,
    );
    npmUpdated = npmResult.updated;
    npmUpdateSkipped = npmResult.skipped;
  }

  // Step 1: Resolve forge root and read installed version
  let forgeRoot: string;
  let toVersion: string;
  try {
    forgeRoot = context.forgeRoot ?? resolveForgeRoot(workspaceRoot);
    toVersion = await readForgePackageVersion(forgeRoot, fio);
  } catch (err) {
    return {
      data: {
        command: "forge.upgrade",
        status: "fail",
        fromVersion: "",
        toVersion: "",
        skillsUpdated: [],
        bindingsAdded: [],
        skippedSkills: [],
        nestedAgentsGenerated: [],
        nestedAgentsPlanned: [],
        nestedAgentsPreserved: [],
        nestedAgentsSkipped: [],
        memoryScaffold: { created: [], gitignoreUpdated: false, skipped: [] },
        npmUpdated: false,
        npmUpdateSkipped: null,
        latestNpmVersion: null,
        npmVersionWarning: null,
        doctorReport: null,
        skillsPruned: [],
        skillsKeptWithConsumerFiles: [],
        prettierignore: "skipped",
      },
      nextSteps: [
        {
          action:
            "Install @warpgogol/forge first: npm install @warpgogol/forge",
          kind: "required",
        },
      ],
      exitCode: 1,
      summary: `[forge.upgrade] FAIL — ${(err as Error).message}`,
    };
  }

  // Step 1.5: Check npm for newer version (non-fatal)
  const npmCheck = await checkLatestNpmVersion(
    workspaceRoot,
    toVersion,
    await isMonorepoForge(workspaceRoot, fio),
    fio,
  );
  if (npmCheck.warning && context.outputFormat === "pretty") {
    context.logger.warn(`⚠ ${npmCheck.warning}`);
  }

  // Step 2: Load config and check syncedVersion
  let config: ForgeConfig;
  try {
    config = loadForgeConfig(workspaceRoot);
  } catch (err) {
    return {
      data: {
        command: "forge.upgrade",
        status: "fail",
        fromVersion: "",
        toVersion,
        skillsUpdated: [],
        bindingsAdded: [],
        skippedSkills: [],
        nestedAgentsGenerated: [],
        nestedAgentsPlanned: [],
        nestedAgentsPreserved: [],
        nestedAgentsSkipped: [],
        memoryScaffold: { created: [], gitignoreUpdated: false, skipped: [] },
        npmUpdated: false,
        npmUpdateSkipped: null,
        latestNpmVersion: npmCheck.latest,
        npmVersionWarning: npmCheck.warning,
        doctorReport: null,
        skillsPruned: [],
        skillsKeptWithConsumerFiles: [],
        prettierignore: "skipped",
      },
      nextSteps: [
        {
          action: `Fix forge.yaml: ${(err as Error).message}`,
          kind: "required",
        },
      ],
      exitCode: 1,
      summary: `[forge.upgrade] FAIL — forge.yaml invalid: ${(err as Error).message}`,
    };
  }

  const fromVersion = config.forge?.syncedVersion ?? null;

  // RFC-1500 step 3: report fixed-branch-model adoption state — read-only.
  let flow: UpgradeResult["flow"];
  try {
    flow = (await detectFlowReport(workspaceRoot, fio)) ?? undefined;
    if (flow === undefined) {
      context.logger.warn(
        "forge.upgrade: could not determine flow adoption state — flow field omitted",
      );
    }
  } catch (err) {
    context.logger.warn(
      `forge.upgrade: flow state probe failed — ${(err as Error).message}`,
    );
    flow = undefined;
  }

  if (fromVersion === toVersion) {
    // Noop version-wise — but the RFC-1154 reconcile (markers, stale-dir prune,
    // managed .prettierignore) still runs so a same-version upgrade fixes lint debt.
    const reconcile = await reconcileGeneratedSurface(
      workspaceRoot,
      forgeRoot,
      config,
      isDryRun,
      fio,
    );
    for (const kept of reconcile.prune.keptWithConsumerFiles) {
      context.logger.warn(`forge.upgrade: kept stale skill dir ${kept}`);
    }
    for (const warn of reconcile.warnings) {
      context.logger.warn(`forge.upgrade: ${warn}`);
    }
    // RFC-1615 (CX-12): scaffold `policy:` even though the version is a noop.
    const policyScaffolded = await applyPolicyScaffold(
      workspaceRoot,
      config,
      isDryRun,
      fio,
      (m) => context.logger.warn(m),
    );
    // RFC-1616 (O-3): same boundary, same rule — adoption can't wait for a
    // version bump; operator files are never overwritten.
    const noopTrust = isDryRun
      ? {
          created: [] as string[],
          skipped: [] as string[],
          replaced: [] as string[],
          conflicts: [] as string[],
        }
      : scaffoldTrustBoundary(workspaceRoot, config.project.owner);
    const noopConflictsReport = await reportKnowledgeConflicts(
      workspaceRoot,
      reconcile.knowledgeConflicts,
      isDryRun,
      fio,
      context.logger,
    );
    return {
      data: {
        command: "forge.upgrade",
        status: "noop",
        fromVersion,
        toVersion,
        skillsUpdated: reconcile.updated,
        bindingsAdded: [],
        skippedSkills: reconcile.skipped,
        nestedAgentsGenerated: [],
        nestedAgentsPlanned: [],
        nestedAgentsPreserved: [],
        nestedAgentsSkipped: noopTrust.replaced,
        memoryScaffold: { created: [], gitignoreUpdated: false, skipped: [] },
        npmUpdated: npmUpdated,
        npmUpdateSkipped: npmUpdateSkipped,
        latestNpmVersion: npmCheck.latest,
        npmVersionWarning: npmCheck.warning,
        doctorReport: null,
        skillsPruned: reconcile.prune.pruned,
        skillsKeptWithConsumerFiles: reconcile.prune.keptWithConsumerFiles,
        prettierignore: reconcile.prettierignore,
        knowledgeConflicts: reconcile.knowledgeConflicts,
        knowledgeConflictsReport: noopConflictsReport,
        flow,
        policyScaffolded,
        trustBoundaryScaffolded: noopTrust.created,
      },
      nextSteps: [
        ...(npmCheck.warning
          ? [{ action: npmCheck.warning, kind: "optional" as const }]
          : []),
        ...(reconcile.knowledgeConflicts.length > 0
          ? [
              {
                action: `Run 'forge knowledge.conflicts.resolve' to resolve ${reconcile.knowledgeConflicts.length} knowledge ID conflict(s)`,
                kind: "optional" as const,
              },
            ]
          : []),
      ],
      exitCode: 0,
      summary: npmCheck.warning
        ? `[forge.upgrade] Already up to date (v${toVersion}) — ⚠ ${npmCheck.warning}`
        : `[forge.upgrade] Already up to date (v${toVersion})`,
    };
  }

  // Step 3: RFC-1154 reconcile — sync forge+pack skills + shared knowledge,
  // write .forge-managed markers, prune stale marked dirs, reconcile the
  // managed .prettierignore block.
  const reconcile = await reconcileGeneratedSurface(
    workspaceRoot,
    forgeRoot,
    config,
    isDryRun,
    fio,
  );

  const skillsUpdated = reconcile.updated;
  const knowledgeConflicts = reconcile.knowledgeConflicts;
  const packSkipped = reconcile.skipped;
  for (const kept of reconcile.prune.keptWithConsumerFiles) {
    context.logger.warn(`forge.upgrade: kept stale skill dir ${kept}`);
  }
  for (const warn of reconcile.warnings) {
    context.logger.warn(`forge.upgrade: ${warn}`);
  }
  const knowledgeConflictsReport = await reportKnowledgeConflicts(
    workspaceRoot,
    knowledgeConflicts,
    isDryRun,
    fio,
    context.logger,
  );

  // Step 3d: Scaffold memory layer (RFC-0664)
  const memoryScaffold = isDryRun
    ? { created: [], gitignoreUpdated: false, skipped: [] }
    : scaffoldMemoryLayer(workspaceRoot);

  // Step 4: Add missing binding defaults
  const bindingsAdded = addMissingBindingDefaults(config, isDryRun);

  // Step 5: Update forge.syncedVersion
  if (!isDryRun) {
    await updateSyncedVersion(
      workspaceRoot,
      config,
      toVersion,
      bindingsAdded,
      false,
      fio,
      (msg) => context.logger.warn(msg),
    );
  }

  // Step 5a: RFC-1616 (O-3) — scaffold the external trust boundary files
  // (write-when-absent; an operator-tuned workflow/CODEOWNERS is never touched).
  const trustBoundary = isDryRun
    ? {
        created: [] as string[],
        skipped: [] as string[],
        replaced: [] as string[],
        conflicts: [] as string[],
      }
    : scaffoldTrustBoundary(workspaceRoot, config.project.owner);

  // Step 5b: Generate nested AGENTS.md (RFC-0611). RFC-1153: the write path
  // merges at the forge:custom boundary, and --dry-run previews which guides
  // would be rewritten vs. skipped (the destructive step is no longer silent).
  let nestedAgentsGenerated: string[] = [];
  const nestedAgentsPlanned: string[] = [];
  let nestedAgentsPreserved: string[] = [];
  const nestedAgentsSkipped: string[] = [];
  try {
    const nestedResult = await generateNestedAgentsMd(
      workspaceRoot,
      config,
      isDryRun,
      undefined,
      fio,
    );
    if (isDryRun) {
      for (const [relPath, rendered] of Object.entries(
        nestedResult.renderedFiles,
      )) {
        const absPath = path.join(workspaceRoot, relPath);
        let existing: string | null = null;
        if (await fio.exists(absPath)) {
          try {
            existing = await fio.readFile(absPath);
          } catch {
            // Unreadable — treat as absent; merge will emit a fresh file.
          }
        }
        if (existing !== null && !hasGeneratedMarker(existing)) {
          nestedAgentsSkipped.push(`${relPath} (hand-written)`);
          continue;
        }
        const merged = mergeEditableGenerated(rendered, existing, relPath);
        if (merged === null) {
          nestedAgentsSkipped.push(`${relPath} (unmapped-customization)`);
        } else if (merged !== existing) {
          nestedAgentsPlanned.push(relPath);
        }
      }
    } else {
      nestedAgentsGenerated = nestedResult.generated;
      nestedAgentsPreserved = nestedResult.preserved;
      nestedAgentsSkipped.push(...nestedResult.skipped);
    }
  } catch {
    // Nested generation failure is non-fatal
  }

  // Step 6: Run doctor
  let doctorReport: unknown = null;
  if (!isDryRun) {
    try {
      const { runDoctor } = await import("./doctor.ts");
      const doctorResult = await runDoctor(input, context);
      doctorReport = doctorResult.data;
    } catch {
      // Doctor may fail in some contexts — non-fatal
    }
  }

  // Step 7: Build nextSteps
  const nextSteps: ForgeNextStep[] = [];
  if (isDryRun) {
    nextSteps.push({
      action: "Re-run without --dry-run to apply changes",
      kind: "required",
    });
  } else {
    nextSteps.push({
      action: "Review updated skills in .agents/skills/",
      kind: "optional",
    });
    if (bindingsAdded.length > 0) {
      nextSteps.push({
        action: "Review newly added binding defaults in forge.yaml",
        kind: "optional",
      });
    }
  }
  if (knowledgeConflicts.length > 0) {
    nextSteps.push({
      action: `Run 'forge knowledge.conflicts.resolve' to resolve ${knowledgeConflicts.length} knowledge ID conflict(s)`,
      kind: "optional",
    });
  }
  for (const c of trustBoundary.conflicts) {
    nextSteps.push({
      action: `Trust-boundary conflict: ${c}`,
      kind: "required",
    });
  }

  const status: UpgradeResult["status"] = "pass";

  return {
    data: {
      command: "forge.upgrade",
      status,
      fromVersion: fromVersion ?? "never-synced",
      toVersion,
      skillsUpdated,
      bindingsAdded,
      skippedSkills: packSkipped,
      nestedAgentsGenerated,
      nestedAgentsPlanned,
      nestedAgentsPreserved,
      nestedAgentsSkipped: [...nestedAgentsSkipped, ...trustBoundary.replaced],
      memoryScaffold,
      npmUpdated,
      npmUpdateSkipped,
      latestNpmVersion: npmCheck.latest,
      npmVersionWarning: npmCheck.warning,
      doctorReport,
      skillsPruned: reconcile.prune.pruned,
      skillsKeptWithConsumerFiles: reconcile.prune.keptWithConsumerFiles,
      prettierignore: reconcile.prettierignore,
      knowledgeConflicts,
      knowledgeConflictsReport,
      flow,
      trustBoundaryScaffolded: trustBoundary.created,
    },
    nextSteps,
    exitCode: 0,
    summary: isDryRun
      ? `[dry-run] forge.upgrade: would sync ${skillsUpdated.length} skill(s), add ${bindingsAdded.length} binding(s), update syncedVersion to ${toVersion}, rewrite ${nestedAgentsPlanned.length} nested AGENTS.md file(s)`
      : npmCheck.warning
        ? `[forge.upgrade] OK — ${skillsUpdated.length} skill(s) synced, ${bindingsAdded.length} binding(s) added, syncedVersion → ${toVersion} — ⚠ ${npmCheck.warning}`
        : `[forge.upgrade] OK — ${skillsUpdated.length} skill(s) synced, ${bindingsAdded.length} binding(s) added, syncedVersion → ${toVersion}` +
          (knowledgeConflicts.length > 0
            ? ` — ${knowledgeConflicts.length} knowledge conflict(s), local kept`
            : ""),
  };
}
