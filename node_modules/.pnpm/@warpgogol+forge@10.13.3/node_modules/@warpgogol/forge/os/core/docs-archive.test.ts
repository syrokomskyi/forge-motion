/*
<MODULE_CONTRACT>
<purpose>Unit tests for the docs.archive this-run live-merge selection —
collectLiveMergeTargets derives merge candidates purely from the rfc.archive
moved[] result (into-archive + implemented), keeping a second docs.archive run
at zero merge operations (RFC-1230, AC-3).</purpose>
<non-goals>
  <item>Do not invoke the docs.archive execute closure — the selection helper is the test seam.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0126: owner-predicate exclusion tests — mixed-writes mutator, uncovered required flag, REGEN_FLAGS override, end-to-end stamp exclusion</item>
  <item>RFC-1528: exclude non-generator commands from docs.archive owner regen (F-0126)</item>
  <item>RFC-1535: stageMovedPairs real-git fixtures — both sides staged, non-git degrade, empty no-op</item>
  <item>RFC-1602: defer docs.archive owner-regen to the integrate fold and stage bookkeeping atomically

docs.archive recorded ~12-minute inline owner regen blocking session end
(F-0212) and left pnpm-lock.yaml MM after its safety-net restore (F-0245).
The invalidated owner inventory now lands in .git/forge/deferred-regen.json
for flow.integrate's post-rebase fold to sweep (record cleared only when
every owner ran); bookkeeping pathspecs are validated before the first
git add, the lockfile restore gained its index-side counterpart, and a
post-staging sweep surfaces MM residue with the git show : remediation.

RFC-1602</item>
  <item>RFC-1616: close r19 counterexamples CX-166 through CX-171</item>
  <history>RFC-1230, RFC-1235, RFC-1528</history>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  collectLiveMergeTargets,
  classifyLiveMergeOutcome,
  liveMergeFailureEntry,
  formatLiveMergeFailure,
  buildLiveMergeBlock,
} from "../spec/live-spec-shared.ts";
import {
  clearDeferredRegen,
  collectInvalidatedGenerators,
  consumeDeferredRegen,
  findUnstageablePaths,
  isGeneratedContent,
  isGeneratedPathName,
  recordDeferredRegen,
  runArchiveRegen,
  shouldRunArchiveRegen,
  stageMovedPairs,
  sweepMmResidue,
} from "./archive-regen.ts";
import type { ForgeRegisteredCommandInfo, ForgeRuntimeContext } from "../../src/types.ts";

function move(
  id: string,
  status: string,
  direction: "into-archive" | "out-of-archive" = "into-archive",
) {
  return { id, status, direction, file: `docs/rfcs/${id}.md`, from: "", to: "" };
}

describe("docs.archive collectLiveMergeTargets (AC-3)", () => {
  it("selects only RFCs moved into archive/implemented/ this run", () => {
    const selection = collectLiveMergeTargets([
      move("RFC-1001", "implemented"),
      move("RFC-1002", "rejected"),
      move("RFC-1003", "implemented", "out-of-archive"),
      move("RFC-1004", "superseded"),
    ]);

    expect(selection.candidates).toEqual(["RFC-1001"]);
    expect(selection.rejected).toEqual(["RFC-1002"]);
  });

  it("returns an empty selection when nothing moved — second docs.archive run", () => {
    const selection = collectLiveMergeTargets([]);
    expect(selection.candidates).toEqual([]);
    expect(selection.rejected).toEqual([]);
  });

  it("ignores out-of-archive moves entirely", () => {
    const selection = collectLiveMergeTargets([move("RFC-1001", "implemented", "out-of-archive")]);
    expect(selection.candidates).toEqual([]);
    expect(selection.rejected).toEqual([]);
  });
});

describe("docs.archive failed-merge accounting (RFC-1235)", () => {
  it("AC-1: exit-nonzero merge with populated data lands in failed[], not merged[]", () => {
    // RFC-1230 fail-fast shape: exit 1 with a full data object.
    const outcome = classifyLiveMergeOutcome("RFC-1299", {
      exitCode: 1,
      data: {
        command: "spec.live.merge",
        domain: "forge",
        operation: "modified",
        deltas: [],
        conflicts: [],
        dryRun: false,
      },
      summary:
        "spec.live.merge: forge.md exists but has no valid frontmatter — inspect or repair via spec.live.rebuild",
    });

    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.entry.id).toBe("RFC-1299");
      expect(outcome.entry.exitCode).toBe(1);
      expect(outcome.entry.error).toContain("no valid frontmatter");
    }
  });

  it("AC-2: thrown merge produces a failed[] entry carrying the error and a printable line", () => {
    const failure = liveMergeFailureEntry("RFC-1299", new Error("boom: disk full"));
    expect(failure.id).toBe("RFC-1299");
    expect(failure.exitCode).toBeUndefined();
    expect(failure.error).toBe("boom: disk full");

    // The pretty path prints formatLiveMergeFailure(entry) via logger.error —
    // asserting the formatted line proves the printed message carries id + error.
    const line = formatLiveMergeFailure(failure);
    expect(line).toContain("RFC-1299");
    expect(line).toContain("boom: disk full");
  });

  it("AC-3: exit-0 merge keeps the merged[] shape and failed[] stays empty", () => {
    const outcome = classifyLiveMergeOutcome("RFC-1230", {
      exitCode: 0,
      data: { domain: "forge", operation: "modified", conflicts: [] },
    });
    expect(outcome).toEqual({
      kind: "merged",
      entry: { id: "RFC-1230", domain: "forge", operation: "modified", conflicts: 0 },
    });
    expect(outcome.kind).toBe("merged");
    if (outcome.kind !== "merged") throw new Error("unreachable");

    const block = buildLiveMergeBlock([outcome.entry], [], 0, false);
    expect(block).toEqual({
      merged: [{ id: "RFC-1230", domain: "forge", operation: "modified", conflicts: 0 }],
      failed: [],
      skipped: 0,
      dryRun: false,
    });
  });

  it("AC-4: all-failed and all-empty runs produce data, never a throw — archive stays non-fatal", () => {
    const failure = liveMergeFailureEntry("RFC-1299", new Error("corrupt"));
    const block = buildLiveMergeBlock([], [failure], 0, false);
    // All-failed still emits the block — otherwise the failures stay invisible.
    expect(block).toEqual({
      merged: [],
      failed: [{ id: "RFC-1299", error: "corrupt" }],
      skipped: 0,
      dryRun: false,
    });
    // Nothing attempted → no block at all (unchanged pre-RFC-1235 silence).
    expect(buildLiveMergeBlock([], [], 0, false)).toBeUndefined();
  });
});

// ── RFC-1528: owner-regen selection + invoke seam ─────────────────────────

function cmd(
  name: string,
  reads: string[],
  writes: string[] = [],
  generates: Array<{ path: string }> = [],
  flags: ForgeRegisteredCommandInfo["flags"] = {},
): ForgeRegisteredCommandInfo {
  return {
    name,
    description: "",
    scope: "workspace",
    provider: "workspace",
    reads,
    writes,
    generates: generates.map((g) => ({ path: g.path, phase: "on-demand" as const })),
    flags,
  };
}

const GENERATED = new Set(["docs/rfcs/index.yaml", "docs/ecosystem.generated.yaml"]);
const probe = (p: string) => GENERATED.has(p) || p.includes(".generated.");

describe("docs.archive owner-regen selection (RFC-1528 AC-1)", () => {
  const registry = [
    cmd("rfc.index.generate", ["docs/rfcs/**/*.md"], ["docs/rfcs/index.yaml"]),
    cmd(
      "ecosystem.manifest.generate",
      ["pnpm-workspace.yaml", "docs/rfcs/**/*.md"],
      ["docs/ecosystem.generated.yaml"],
    ),
    cmd("rfc.create", ["docs/rfcs/**/*.md"], ["docs/rfcs/*.md"]),
    cmd("friction.append", ["docs/frictions.yaml"], ["docs/frictions.yaml"]),
    cmd("agents.generate", [], [], [{ path: "AGENTS.md" }]),
  ];

  it("selects owners whose reads[] match a moved path — non-generated writers excluded", () => {
    const selection = collectInvalidatedGenerators(
      ["docs/rfcs/rfc-1505-x.md", "docs/rfcs/archive/implemented/rfc-1505-x.md"],
      registry,
      probe,
    );
    expect(selection.candidates.map((s) => s.command)).toEqual([
      "rfc.index.generate",
      "ecosystem.manifest.generate",
    ]);
  });

  it("does not select owners when moves stay outside their reads[]", () => {
    const selection = collectInvalidatedGenerators(
      ["docs/adrs/adr-0120.md", "docs/adrs/archive/adr-0120.md"],
      registry,
      probe,
    );
    expect(selection.candidates).toEqual([]);
    expect(selection.excluded).toEqual([]);
  });

  it("always runs ecosystem.manifest.generate last — it hashes sibling artifacts", () => {
    const reordered = [...registry].reverse();
    const selection = collectInvalidatedGenerators(["docs/rfcs/rfc-1.md"], reordered, probe);
    expect(selection.candidates.at(-1)?.command).toBe("ecosystem.manifest.generate");
  });

  it("generates[].path counts as ownership even when the path fails the file probe", () => {
    const selection = collectInvalidatedGenerators(
      ["missions/m0001/workpiece/x.md"],
      [
        cmd(
          "mission.manifest.generate",
          ["missions/**"],
          [],
          [{ path: "docs/missions.generated.yaml" }],
        ),
      ],
      () => false,
    );
    expect(selection.candidates).toHaveLength(1);
    expect(selection.candidates[0]!.command).toBe("mission.manifest.generate");
  });

  it("never selects docs.archive itself", () => {
    const selection = collectInvalidatedGenerators(
      ["docs/rfcs/rfc-1.md"],
      [cmd("docs.archive", ["docs/rfcs/**/*.md"], ["docs/rfcs/index.yaml"])],
      probe,
    );
    expect(selection.candidates).toEqual([]);
  });

  it("F-0126: a mutator emitting generated side-artifacts among hand-authored writes is excluded", () => {
    // rfc.implement.stamp shape: writes rfc markdown AND *.generated.yaml
    // verification envelopes — the glob infix alone made it an "owner".
    const stamp = cmd(
      "rfc.implement.stamp",
      ["docs/rfcs/**/*.md", "docs/rfcs/verification/*.generated.yaml"],
      ["docs/rfcs/**/*.md", "docs/rfcs/verification/*.generated.yaml"],
      [],
      { id: { kind: "string", required: true, description: "RFC id" } },
    );
    const selection = collectInvalidatedGenerators(
      ["docs/rfcs/rfc-1528-x.md", "docs/rfcs/archive/implemented/rfc-1528-x.md"],
      [stamp, ...registry],
      probe,
    );
    expect(selection.candidates.map((s) => s.command)).toEqual([
      "rfc.index.generate",
      "ecosystem.manifest.generate",
    ]);
    expect(selection.excluded).toEqual([
      { command: "rfc.implement.stamp", reason: "mixed-writes" },
    ]);
  });

  it("F-0126: a pure generator with an uncovered required flag is excluded — bare invoke impossible", () => {
    const gated = cmd(
      "spec.manifest.generate",
      ["docs/rfcs/**/*.md"],
      ["docs/spec.generated.yaml"],
      [],
      { scope: { kind: "string", required: true, description: "scope" } },
    );
    const selection = collectInvalidatedGenerators(["docs/rfcs/rfc-1.md"], [gated], probe);
    expect(selection.candidates).toEqual([]);
    expect(selection.excluded).toEqual([
      { command: "spec.manifest.generate", reason: "required-flags" },
    ]);
  });

  it("F-0126: a required flag covered by REGEN_FLAGS stays a candidate", () => {
    const covered = cmd("rfc.index.generate", ["docs/rfcs/**/*.md"], ["docs/rfcs/index.yaml"], [], {
      write: { kind: "boolean", required: true, description: "persist" },
    });
    const selection = collectInvalidatedGenerators(["docs/rfcs/rfc-1.md"], [covered], probe);
    expect(selection.candidates).toHaveLength(1);
    expect(selection.candidates[0]!.flags).toEqual({ write: true });
    expect(selection.excluded).toEqual([]);
  });
});

describe("docs.archive regen gate (RFC-1528 AC-6)", () => {
  it("a --dry-run invocation is report-only — never invokes owner generators", () => {
    expect(shouldRunArchiveRegen(true, 3)).toBe(false);
    expect(shouldRunArchiveRegen(false, 3)).toBe(true);
    expect(shouldRunArchiveRegen(false, 0)).toBe(false);
  });
});

describe("docs.archive generated-path probes (RFC-1528)", () => {
  it("recognizes the .generated. infix, the marker, and the command:/generatedAt: header", () => {
    expect(isGeneratedPathName("docs/ecosystem.generated.yaml")).toBe(true);
    expect(isGeneratedPathName("docs/rfcs/index.yaml")).toBe(false);

    expect(
      isGeneratedContent(
        "# GENERATED. Do not change this line unless the file contains project specific changes.\nx",
      ),
    ).toBe(true);
    expect(
      isGeneratedContent("command: rfc.index.generate\ngeneratedAt: 2026-11-07\ncount: 3\n"),
    ).toBe(true);
    expect(isGeneratedContent("id: RFC-0001\nstatus: draft\n")).toBe(false);
  });
});

describe("docs.archive runArchiveRegen (RFC-1528 AC-1/AC-7)", () => {
  function makeContext(invoke?: ForgeRuntimeContext["invoke"]): ForgeRuntimeContext {
    return {
      workspaceRoot: "/tmp/x",
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      outputFormat: "json",
      commandRegistry: {
        listCommands: () => registryCmds,
        listCommandNames: () => [],
        getCommand: () => undefined,
      },
      invoke,
    } as unknown as ForgeRuntimeContext;
  }

  const registryCmds = [
    cmd("rfc.index.generate", ["docs/rfcs/**/*.md"], ["docs/rfcs/index.yaml"]),
    cmd("ecosystem.manifest.generate", ["docs/rfcs/**/*.md"], ["docs/ecosystem.generated.yaml"]),
  ];
  const moved = ["docs/rfcs/rfc-1505-x.md"];

  it("invokes each owner with the flags map and reports regenerated paths", async () => {
    const calls: Array<{ name: string; flags?: Record<string, unknown> }> = [];
    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context: makeContext(async (name, flags) => {
        calls.push({ name, flags: flags as Record<string, unknown> });
        return {
          ok: true,
          exitCode: 0,
          filesModified:
            name === "rfc.index.generate"
              ? ["docs/rfcs/index.yaml"]
              : ["docs/ecosystem.generated.yaml"],
        };
      }),
      isGeneratedPath: probe,
    });

    expect(calls).toEqual([
      { name: "rfc.index.generate", flags: { write: true } },
      { name: "ecosystem.manifest.generate", flags: {} },
    ]);
    expect(outcome.regenerated).toEqual(["docs/rfcs/index.yaml", "docs/ecosystem.generated.yaml"]);
    expect(outcome.failures).toEqual([]);
  });

  it("absent invoke → all candidates skipped, zero invokes, no failure", async () => {
    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context: makeContext(undefined),
      isGeneratedPath: probe,
    });
    expect(outcome.invoked).toEqual([]);
    expect(outcome.skipped).toEqual(["rfc.index.generate", "ecosystem.manifest.generate"]);
    expect(outcome.skipReason).toBe("no-invoke");
    expect(outcome.failures).toEqual([]);
  });

  it("owner failure is recorded and later owners still run", async () => {
    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context: makeContext(async (name) =>
        name === "rfc.index.generate"
          ? { ok: false, exitCode: 1, summary: "RFC-IDX-04 unparseable" }
          : { ok: true, exitCode: 0, filesModified: ["docs/ecosystem.generated.yaml"] },
      ),
      isGeneratedPath: probe,
    });
    expect(outcome.failures).toEqual([
      { command: "rfc.index.generate", error: "RFC-IDX-04 unparseable" },
    ]);
    expect(outcome.invoked).toEqual(["ecosystem.manifest.generate"]);
    expect(outcome.regenerated).toEqual(["docs/ecosystem.generated.yaml"]);
  });

  it("empty filesModified falls back to the invalidated declared paths (AC-7)", async () => {
    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context: makeContext(async () => ({ ok: true, exitCode: 0 })),
      isGeneratedPath: probe,
    });
    expect(outcome.regenerated).toEqual(["docs/rfcs/index.yaml", "docs/ecosystem.generated.yaml"]);
  });

  it("forge host shape — no commandRegistry, manifest-derived inventory still regens", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "archive-regen-"));
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(
      path.join(root, "docs", "command-manifest.generated.yaml"),
      [
        "commands:",
        "  - name: ecosystem.manifest.generate",
        "    module: checks/ecosystem/manifest",
        "    reads: ['docs/rfcs/**/*.md']",
        "    writes: ['docs/ecosystem.generated.yaml']",
        "",
      ].join("\n"),
    );
    const calls: string[] = [];
    const context = {
      workspaceRoot: root,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      outputFormat: "json",
      invoke: async (name: string) => {
        calls.push(name);
        return { ok: true, exitCode: 0, filesModified: ["docs/ecosystem.generated.yaml"] };
      },
    } as unknown as ForgeRuntimeContext;

    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context,
      isGeneratedPath: probe,
    });
    expect(calls).toEqual(["ecosystem.manifest.generate"]);
    expect(outcome.regenerated).toEqual(["docs/ecosystem.generated.yaml"]);
  });

  it("F-0126: the real stamp entry is excluded — zero invokes, no flag-error failure", async () => {
    const calls: string[] = [];
    const outcome = await runArchiveRegen({
      movedPaths: moved,
      context: makeContext(async (name) => {
        calls.push(name);
        return { ok: true, exitCode: 0 };
      }),
      commands: [
        cmd(
          "rfc.implement.stamp",
          ["docs/rfcs/**/*.md", "docs/rfcs/verification/*.generated.yaml"],
          ["docs/rfcs/**/*.md", "docs/rfcs/verification/*.generated.yaml"],
          [],
          { id: { kind: "string", required: true, description: "RFC id" } },
        ),
        ...registryCmds,
      ],
      isGeneratedPath: probe,
    });
    expect(calls).toEqual(["rfc.index.generate", "ecosystem.manifest.generate"]);
    expect(outcome.excluded).toEqual([{ command: "rfc.implement.stamp", reason: "mixed-writes" }]);
    expect(outcome.failures).toEqual([]);
  });
});

// ---- RFC-1535 (F-0038): stageMovedPairs — docs.archive self-staging ----

describe("RFC-1535 stageMovedPairs", () => {
  it("non-dry-run staging leaves both sides of a move in the index", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-stage-"));
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.email", "t@t"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.name", "T"], { stdio: "pipe" });
    mkdirSync(path.join(root, "docs/rfcs"), { recursive: true });
    writeFileSync(path.join(root, "docs/rfcs/rfc-1.md"), "# rfc\n");
    execFileSync("git", ["-C", root, "add", "."], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "commit", "-qm", "init"], { stdio: "pipe" });
    mkdirSync(path.join(root, "docs/rfcs/archive"), { recursive: true });
    renameSync(
      path.join(root, "docs/rfcs/rfc-1.md"),
      path.join(root, "docs/rfcs/archive/rfc-1.md"),
    );
    const outcome = await stageMovedPairs({
      movedPaths: ["docs/rfcs/rfc-1.md", "docs/rfcs/archive/rfc-1.md"],
      workspaceRoot: root,
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.staged).toBe(2);
    const status = execFileSync("git", ["-C", root, "status", "--porcelain"], {
      encoding: "utf8",
    });
    // Destination add staged; source delete staged — no ` D` half-staged row.
    expect(status).not.toMatch(/^ D /m);
    expect(status).toMatch(/docs\/rfcs\/archive\/rfc-1\.md/);
  });

  it("a gitignored move destination surfaces in the ignored diagnostic", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-ignored-"));
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.email", "t@t"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.name", "T"], { stdio: "pipe" });
    // F-0004 shape: a consumer's `archive/` ignore rule silently swallows the
    // destination add — the commit would carry the source delete alone.
    writeFileSync(path.join(root, ".gitignore"), "archive/\n");
    mkdirSync(path.join(root, "docs/rfcs"), { recursive: true });
    writeFileSync(path.join(root, "docs/rfcs/rfc-1.md"), "# rfc\n");
    execFileSync("git", ["-C", root, "add", ".", "-f"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "commit", "-qm", "init"], { stdio: "pipe" });
    mkdirSync(path.join(root, "docs/rfcs/archive"), { recursive: true });
    renameSync(
      path.join(root, "docs/rfcs/rfc-1.md"),
      path.join(root, "docs/rfcs/archive/rfc-1.md"),
    );
    const outcome = await stageMovedPairs({
      movedPaths: ["docs/rfcs/rfc-1.md", "docs/rfcs/archive/rfc-1.md"],
      workspaceRoot: root,
    });
    expect(outcome.error).toBeUndefined();
    expect(outcome.ignored).toEqual(["docs/rfcs/archive/rfc-1.md"]);
  });

  it("a non-git tree reports the error without throwing", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-nogit-"));
    const outcome = await stageMovedPairs({
      movedPaths: ["docs/a.md", "docs/archive/a.md"],
      workspaceRoot: root,
    });
    expect(outcome.staged).toBe(0);
    expect(outcome.error).toBeTruthy();
  });

  it("an empty moved set is a no-op — dry-run shape stays untouched", async () => {
    const outcome = await stageMovedPairs({
      movedPaths: [],
      workspaceRoot: "/nonexistent",
    });
    expect(outcome.staged).toBe(0);
    expect(outcome.error).toBeUndefined();
  });
});

// ---- RFC-1602 (F-0212/F-0245): deferred regen record + atomic bookkeeping ----

describe("RFC-1602 deferred regen record", () => {
  const initRepo = (root: string) => {
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.email", "t@t"], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "config", "user.name", "T"], { stdio: "pipe" });
  };

  it("record → consume → clear round-trips through the git common dir", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-defer-"));
    initRepo(root);
    const written = await recordDeferredRegen({
      workspaceRoot: root,

      movedPaths: ["docs/rfcs/rfc-1.md", "docs/rfcs/archive/rfc-1.md"],
      owners: [
        {
          command: "rfc.index.generate",
          flags: { write: true },
          artifactPaths: ["docs/rfcs/index.yaml"],
        },
      ],
    });
    expect(written).not.toBeNull();
    const consumed = await consumeDeferredRegen({ workspaceRoot: root });
    expect(consumed?.record.owners.map((o) => o.command)).toEqual(["rfc.index.generate"]);
    expect(consumed?.record.movedPaths).toContain("docs/rfcs/rfc-1.md");
    clearDeferredRegen(consumed!.file);
    expect(await consumeDeferredRegen({ workspaceRoot: root })).toBeNull();
  });

  it("a second archive run merges owners instead of clobbering the record", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-defer-merge-"));
    initRepo(root);
    await recordDeferredRegen({
      workspaceRoot: root,

      movedPaths: ["docs/rfcs/rfc-1.md"],
      owners: [{ command: "rfc.index.generate", flags: {}, artifactPaths: [] }],
    });
    await recordDeferredRegen({
      workspaceRoot: root,

      movedPaths: ["docs/adrs/adr-2.md"],
      owners: [
        { command: "rfc.index.generate", flags: { write: true }, artifactPaths: [] },
        { command: "ecosystem.manifest.generate", flags: {}, artifactPaths: [] },
      ],
    });
    const consumed = await consumeDeferredRegen({ workspaceRoot: root });
    expect(consumed?.record.owners.map((o) => o.command)).toEqual([
      "rfc.index.generate",
      "ecosystem.manifest.generate",
    ]);
    expect(consumed?.record.movedPaths).toEqual(
      expect.arrayContaining(["docs/rfcs/rfc-1.md", "docs/adrs/adr-2.md"]),
    );
  });

  it("AC-2: an untracked-and-missing pathspec is caught before staging", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-unstageable-"));
    initRepo(root);
    mkdirSync(path.join(root, "docs"), { recursive: true });
    writeFileSync(path.join(root, "docs/a.md"), "# a\n");
    execFileSync("git", ["-C", root, "add", "."], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "commit", "-qm", "init"], { stdio: "pipe" });
    const unstageable = await findUnstageablePaths({
      paths: ["docs/a.md", "missions/m-1/close-report.json"],
      workspaceRoot: root,

      exists: (relPath) => Promise.resolve(existsSync(path.join(root, relPath))),
    });
    expect(unstageable).toEqual(["missions/m-1/close-report.json"]);
    // And nothing was staged — the index is untouched.
    const status = execFileSync("git", ["-C", root, "status", "--porcelain"], {
      encoding: "utf8",
    });
    expect(status.trim()).toBe("");
  });

  it("AC-4: a staged-prune + worktree-HEAD path surfaces the git show : remediation", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-mm-"));
    initRepo(root);
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "lock:1\n");
    execFileSync("git", ["-C", root, "add", "."], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "commit", "-qm", "init"], { stdio: "pipe" });
    // F-0245 mechanism: stage a modification (the importer prune), then the
    // worktree restore puts HEAD bytes back — index and worktree diverge.
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "lock:pruned\n");
    execFileSync("git", ["-C", root, "add", "pnpm-lock.yaml"], { stdio: "pipe" });
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "lock:1\n");
    const warnings = await sweepMmResidue({
      paths: ["pnpm-lock.yaml"],
      workspaceRoot: root,
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("git show :pnpm-lock.yaml > pnpm-lock.yaml");
  });

  it("a clean bookkeeping set sweeps no warnings", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "docs-archive-clean-"));
    initRepo(root);
    writeFileSync(path.join(root, "a.md"), "# a\n");
    execFileSync("git", ["-C", root, "add", "."], { stdio: "pipe" });
    execFileSync("git", ["-C", root, "commit", "-qm", "init"], { stdio: "pipe" });
    const warnings = await sweepMmResidue({
      paths: ["a.md"],
      workspaceRoot: root,
    });
    expect(warnings).toEqual([]);
  });
});
