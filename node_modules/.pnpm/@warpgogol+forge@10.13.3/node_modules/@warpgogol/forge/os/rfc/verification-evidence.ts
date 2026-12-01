/*
<MODULE_CONTRACT>
<purpose>
RFC-0330: emit per-RFC verification evidence artifacts. Executes acceptance
probes via the existing runProbe, captures git/kernel context, and writes
a JSON evidence envelope to docs/rfcs/verification/<slug>.generated.yaml.
</purpose>
<non-goals>
  <item>Do not duplicate probe execution — reuse runProbe from acceptance.ts.</item>
  <item>Do not run automatically inside build pipelines — on-demand only.</item>
  <item>Do not backfill evidence for pre-cutoff RFCs.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1516: bind evidence reuse to the oldest replayed result and harden committed-envelope reads for rfc-1516</item>
  <item>RFC-1616: close RFC-1616 r9 trust-boundary counterexamples

Independent clean-context verification (round 9, candidate 4436339db)
returned REFUTED with ten live counterexamples against the r8-hardened
evidence channel — this commit closes all root causes.

- Pack-carried objects get the loose-sweep integrity anchor: every
  .idx/.pack pair under objects/pack is verify-pack -s'd at preflight
  and the sweep memo key is the unforgeable (ino, ctimeMs, size) stat
  triple (CX-113/114); pack.useBitmapIndex=false pins the bitmap
  reachability cache off.
- Every trusted-path git call routes through the judged/preflighted
  channel: execGit/readCommittedEnvelope/readAcceptanceReports/
  listWorkspaceFiles and the snapshot gitGrep closure now run
  verifierGit/createOriginGit with structured fail-closed dirty
  verdicts (CX-115/118/120/122).
- Export materialization no longer trusts git archive, ambient tar, or
  committed .gitattributes: exportTree enumerates ls-tree -r -z and
  materializes committed bytes through the re-hashed cat-file --batch
  channel, bounding symlink targets to the export root (CX-116/117).
- Index-consulting reads run on a verifier-owned claims rebuild:
  prepareEvidenceIndex copies staged object claims into a fresh index
  with zeroed stat metadata, so status/diff content-hash the worktree
  instead of trusting a session-written stat tuple (CX-121).
- The heredoc lexer is quote-aware: a << inside quotes is string
  content, never an operator (CX-119).
- Pins ride GIT_CONFIG_* env so the spawned argv stays the judged
  query verbatim; diff.external moved from a broken pin to
  refuse-on-presence; OriginGit.run/runExit now judge caller argv with
  the same read table; batch stdin is EPIPE-safe.
- kernel-source-scan models the two channel files as judged bodies so
  the channel migration does not read as new unguarded subprocess hits
  in the werkstatt-site mutation ratchet.

The independent r9 probe file and acceptance report land in the
follow-up port commit.</item>
  <item>RFC-1616: close RFC-1616 r14 trust-boundary counterexamples</item>
  <item>RFC-1616: close r17 refusal-polarity consumers — ADR stamp/validate twins + attested dirty verdict</item>
  <item>RFC-1616: close r19 counterexamples CX-166 through CX-171</item>
  <history>RFC-0330, RFC-0999, RFC-1237, RFC-1249, RFC-1271, RFC-1320, RFC-1330, RFC-1334, RFC-1372, RFC-1391, RFC-1453, RFC-1458, RFC-1489, RFC-1516</history>
</CHANGE_SUMMARY>
*/

import { ambientIo, resolveIo } from "../../src/utils/io.ts";
import { sessionIgnoreRulePaths, verifierGit } from "../../src/utils/verifier-git.ts";

import { join, relative } from "node:path";
import { byteHash } from "../../src/utils/hash.ts";

import { classifyProbeReuse, runProbeSet } from "./acceptance.ts";
import {
  evaluateEvidenceReuse,
  readCommittedEnvelope,
  type EvidenceReuseVerdict,
} from "./handlers/rfc-evidence-sync.ts";
import { createOutcomeSession } from "./outcome-probe.ts";
import { attachProbeOrigins } from "./verification-origin.ts";
import { attachVerdictEvidence } from "./verification-verdicts.ts";
import { EVIDENCE_SYNC_STEPS } from "./handlers/rfc-evidence-sync.ts";
import { listRfcFiles, readRfcFrontmatter } from "./frontmatter-io.ts";
import { generatedHeaderFields } from "../../src/utils/generated-marker.ts";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { RFC_DIR } from "./types.ts";

// Ambient default for helper fns without a context param — handlers override
// with `const io = resolveIo(context.io)` inside their own scope.
const io = ambientIo;
import type {
  AcceptanceProbe,
  RfcStatus,
  VerificationEvidence,
  VerificationEvidenceProbeRecord,
  RfcVerificationEmitResult,
} from "./types.ts";
import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../src/types.ts";

export const VERIFICATION_DIR = join(RFC_DIR, "verification");
const HASH_PREFIX = "sha" + "256:";

// RFC-1320: emitted envelopes are owned by this command — an RFC's own
// evidence artifact must never freshness-block its own emission.
const EMIT_OWNED_EVIDENCE_RE = /^docs\/rfcs\/verification\/.*\.generated\.yaml$/;
const COMMAND_MANIFEST_PATH = "docs/command-manifest.generated.yaml";

/**
 * RFC-1320: exhaustive probe-kind → candidate-artifact mapping. Probes that
 * execute live (run/test/page) carry no generated dependency; path-bearing
 * probes map to their referenced file; command-registered reads the command
 * manifest via acceptance.ts's manifest fallback. An unrecognized kind fails
 * loudly — a future kind must opt into this table.
 */
export function probeArtifactCandidates(probe: AcceptanceProbe): string[] {
  switch (probe.probe) {
    case "command-registered":
      return [COMMAND_MANIFEST_PATH];
    case "file-contains":
    case "file-exists":
      if (typeof probe.path !== "string" || probe.path.length === 0) {
        throw new Error(
          `EVIDENCE-FRESH-03: probe "${probe.probe}" carries no string path — fix the acceptance frontmatter.`,
        );
      }
      return [probe.path];
    case "json-schema":
      if (typeof probe.artifact !== "string" || probe.artifact.length === 0) {
        throw new Error(
          'EVIDENCE-FRESH-03: probe "json-schema" carries no string artifact — fix the acceptance frontmatter.',
        );
      }
      return [probe.artifact];
    case "reachable":
      return "command" in probe
        ? [COMMAND_MANIFEST_PATH]
        : [probe.module, ...(probe.root ? [probe.root] : [])];
    case "run":
    case "test":
    case "page":
    case "proof":
      // RFC-1391: a `proof` probe executes the checker live — the spec is
      // authored input bound by sha256, not a generated artifact to freshness-
      // check. Without this branch every formal-tier RFC was emit-blocked
      // (EVIDENCE-FRESH-03), dead-ending the IMP-13 evidence path.
      return [];
    default:
      throw new Error(
        `EVIDENCE-FRESH-03: unknown probe kind "${String((probe as { probe?: unknown }).probe)}" — extend the freshness artifact map.`,
      );
  }
}

interface DriftArtifactVerdict {
  path: string;
  owner: string | null;
  verdict:
    | "fresh"
    | "stale"
    | "missing"
    | "skipped-volatile"
    | "skipped-binary"
    | "render-unavailable"
    | "unowned";
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * RFC-1320: pre-probe freshness gate. Collects probe-referenced artifacts,
 * delegates byte-comparison to `generated.drift.validate --target=workspace
 * --paths` via context.invoke, and maps verdicts: stale/missing → blocking
 * EVIDENCE-FRESH-01 (no envelope written); invoke-absent/throw/payload-gap/
 * render-unavailable → EVIDENCE-FRESH-02 warning and probes still run.
 * `unowned` verdicts mean no generates[] declaration — no fire.
 */
async function freshnessPrecheck(
  rfcId: string,
  probes: AcceptanceProbe[],
  context: ForgeRuntimeContext,
): Promise<{ block?: Diagnostic; warnings: Diagnostic[] }> {
  const warnings: Diagnostic[] = [];
  const warn = (message: string): Diagnostic => ({
    ruleId: "EVIDENCE-FRESH-02",
    severity: "warning",
    message: `${rfcId}: ${message}`,
  });

  const candidates = new Set<string>();
  for (const probe of probes) {
    try {
      const paths = probeArtifactCandidates(probe);
      for (const p of paths) {
        const norm = toPosixPath(p);
        if (EMIT_OWNED_EVIDENCE_RE.test(norm)) continue;
        candidates.add(norm);
      }
    } catch (err) {
      // Loud failure — a future probe kind must opt into the artifact map
      // rather than silently mapping to none, and a malformed path-bearing
      // probe must fail this RFC, never crash the sweep (RFC-1320 review).
      return {
        warnings,
        block: {
          ruleId: "EVIDENCE-FRESH-03",
          severity: "error",
          message: `${rfcId}: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
  }
  if (candidates.size === 0) return { warnings };

  const invoke = context.invoke;
  if (!invoke) {
    warnings.push(
      warn(
        `EVIDENCE-FRESH-02: no kernel host (context.invoke absent) — probe-referenced generated artifact freshness unverified: ${[...candidates].join(", ")}`,
      ),
    );
    return { warnings };
  }

  let report: Awaited<ReturnType<typeof invoke>>;
  try {
    report = await invoke("generated.drift.validate", {
      target: "workspace",
      paths: [...candidates],
    });
  } catch (err) {
    warnings.push(
      warn(
        `EVIDENCE-FRESH-02: freshness check threw (${err instanceof Error ? err.message : String(err)}) — artifacts trusted unverified: ${[...candidates].join(", ")}`,
      ),
    );
    return { warnings };
  }

  const data =
    report && typeof report.data === "object" && report.data !== null
      ? (report.data as { artifacts?: unknown })
      : undefined;
  const artifacts = Array.isArray(data?.artifacts)
    ? (data.artifacts as DriftArtifactVerdict[])
    : undefined;
  if (!artifacts) {
    warnings.push(
      warn(
        `EVIDENCE-FRESH-02: freshness check returned no artifact verdicts — trusted unverified: ${[...candidates].join(", ")}`,
      ),
    );
    return { warnings };
  }

  const blocking = artifacts.filter((a) => a.verdict === "stale" || a.verdict === "missing");
  if (blocking.length > 0) {
    const details = blocking
      .map((a) => {
        const remedy =
          a.owner && EVIDENCE_SYNC_STEPS.includes(a.owner)
            ? `forge rfc.evidence.sync --id ${rfcId}`
            : `forge ${a.owner ?? "<generator>"}`;
        return `"${a.path}" (${a.verdict}, owner: ${a.owner ?? "unowned"}, remedy: ${remedy})`;
      })
      .join("; ");
    return {
      warnings,
      block: {
        ruleId: "EVIDENCE-FRESH-01",
        severity: "error",
        message: `${rfcId}: probe-referenced generated artifact(s) not fresh — ${details}. Emission blocked; regenerate the artifact(s) and re-run rfc.verification.emit.`,
      },
    };
  }

  const unverifiable = artifacts.filter(
    (a) =>
      a.verdict === "render-unavailable" ||
      a.verdict === "skipped-volatile" ||
      a.verdict === "skipped-binary",
  );
  if (unverifiable.length > 0) {
    warnings.push(
      warn(
        `EVIDENCE-FRESH-02: freshness unverifiable for ${unverifiable.map((a) => `"${a.path}" (${a.verdict}${a.owner ? `, owner: ${a.owner}` : ""})`).join(", ")} — probes still run`,
      ),
    );
  }
  return { warnings };
}

export async function captureGitContext(
  workspaceRoot: string,
): Promise<{ commit: string; workingTreeDirty: boolean }> {
  // verifierGit: the recorded context is judged evidence — ambient GIT_*
  // selectors and a session-forged `.git/index` cannot bias the dirty
  // verdict (CX-121/CX-122).
  const [commit, status] = await Promise.all([
    verifierGit(workspaceRoot, ["rev-parse", "HEAD"]),
    verifierGit(workspaceRoot, ["status", "--porcelain"]),
  ]);
  // `!!` entries are committed-rule ignores the injected `--ignored`
  // only makes visible — never dirt (CX-142). A session-authored
  // `.gitignore` can hide itself from status entirely, so the fs walk +
  // tracked-set check is what keeps a planted `*` rule from forging a
  // clean verdict.
  const sessionRules =
    status.exitCode === 0
      ? await sessionIgnoreRulePaths(workspaceRoot, async (paths, root) => {
          const t = await verifierGit(root, ["ls-files", "-z", "--", ...paths]);
          return t.exitCode === 0
            ? new Set(t.stdout.split("\0").filter((p) => p.length > 0))
            : null;
        })
      : null;
  return {
    commit: commit.exitCode === 0 ? commit.stdout.trim() : "unknown",
    // A refused dirty verdict records `true` — the envelope is signed
    // evidence and an unprovable surface can never attest "clean"
    // (CX-161: `exitCode !== 0` collapsed to false, so the attested
    // record paired a real HEAD sha with a curated clean on a dirty
    // tree — the conservative direction is the only honest one).
    workingTreeDirty:
      status.exitCode !== 0 ||
      status.stdout.split("\n").some((line) => line.length > 0 && !line.startsWith("!! ")) ||
      // `null` = toplevel unresolvable right after status answered —
      // the envelope attests dirty, never curated-clean (CX-167).
      sessionRules === null ||
      sessionRules.length > 0,
  };
}

export async function getKernelVersion(workspaceRoot: string): Promise<string> {
  for (const rel of [join("packages", "os", "site-kernel", "package.json"), "package.json"]) {
    try {
      const pkg = JSON.parse(await io.readFile(join(workspaceRoot, rel)));
      if (pkg.version) return String(pkg.version);
    } catch {
      // try the next candidate path
    }
  }
  return "unknown";
}

export function byteHashHex(content: string): string {
  return byteHash(content).slice(HASH_PREFIX.length);
}

/**
 * Bounded-parallel map preserving input order — one in-flight worker per slot,
 * results land in the same positions as their inputs. Used by the emit/refresh
 * sweeps so `--concurrency N` overlaps probe subprocesses across RFCs.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const lanes = Array.from({ length: Math.min(Math.max(concurrency, 1), items.length) }, () =>
    (async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index]!, index);
      }
    })(),
  );
  await Promise.all(lanes);
  return results;
}

/**
 * Resolve the `--concurrency` flag (string flag; the kernel schema has no
 * number kind). Garbage/NaN/non-positive degrades to 1 with a warning;
 * clamped to 16 — probe workers spawn vitest/site-kernel children and wider
 * fan-out starves CPU rather than speeding the sweep.
 */
export function resolveConcurrency(flag: unknown, warn?: (message: string) => void): number {
  if (flag === undefined) return 1;
  const raw = Array.isArray(flag) ? flag[0] : flag;
  const parsed = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    warn?.(`--concurrency "${String(raw)}" is not a positive integer — falling back to 1.`);
    return 1;
  }
  if (parsed > 16) {
    warn?.(
      `--concurrency ${parsed} exceeds the 16 cap — clamped (probe workers spawn subprocesses).`,
    );
    return 16;
  }
  return parsed;
}

/**
 * RFC-1237: the emit-canonical envelope serialization — structured marker keys
 * (generatedMarker/doNotEdit/ownerCommand/editInstead/regenerateCommand) as
 * leading YAML fields, then the envelope body. emit and refresh MUST share
 * this serializer: refresh owns content freshness, never envelope identity
 * (OWN-DUP-01), so refresh output is identical-by-construction.
 */
export function serializeEvidenceEnvelope(envelope: VerificationEvidence): string {
  return `${yamlStringify({
    ...generatedHeaderFields({
      ownerCommand: "rfc.verification.emit",
      commandPrefix: "pnpm exec forge",
    }),
    ...envelope,
  })}\n`;
}

/**
 * RFC-1271: canonical serialization for acceptanceHash. Keys are sorted
 * recursively at every depth and NO key is filtered — every probe field
 * (top-level or nested inside expect/schemaInline) must reach the hash,
 * otherwise retargeting a nested probe field leaves the hash unchanged.
 * Exported so rfc.implement.stamp recomputes with the identical function.
 */
export function normalizeProbes(probes: AcceptanceProbe[]): string {
  return JSON.stringify(sortKeysDeep(probes));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, sortKeysDeep(v)]),
    );
  }
  return value;
}

export function buildEvidenceEnvelope(
  rfcId: string,
  title: string,
  rfcStatus: RfcStatus,
  rfcMarkdown: string,
  probes: AcceptanceProbe[],
  probeRecords: VerificationEvidenceProbeRecord[],
  gitContext: { commit: string; workingTreeDirty: boolean },
  kernelVersion: string,
  emittedAt: string,
  outcomeWaiver?: { reason: string; by: string },
  resultsFrom?: string,
): VerificationEvidence {
  const overall: "pass" | "fail" = probeRecords.every((r) => r.ok) ? "pass" : "fail";
  return {
    rfcId,
    title,
    rfcStatus,
    emittedAt,
    commit: gitContext.commit,
    workingTreeDirty: gitContext.workingTreeDirty,
    kernelVersion,
    rfcFileHash: byteHashHex(rfcMarkdown),
    acceptanceHash: byteHashHex(normalizeProbes(probes)),
    probes: probeRecords,
    overall,
    ...(outcomeWaiver ? { outcomeWaiver } : {}),
    ...(resultsFrom ? { resultsFrom } : {}),
  };
}

/**
 * RFC-1271 `--check`: compare a committed envelope against a fresh
 * computation on non-volatile fields only. Volatile per-run metadata
 * (emittedAt, lastRefreshedAt, durationMs, commit, workingTreeDirty,
 * kernelVersion, probe details) is per-run evidence context, not evidence
 * identity — it is intentionally not compared. RFC-1330 `origin` records are
 * volatile too: they depend on git history, not on the RFC bytes.
 */
export function checkEvidenceEnvelope(
  committed: Partial<VerificationEvidence>,
  fresh: VerificationEvidence,
): string[] {
  const mismatches: string[] = [];
  if (committed.rfcFileHash !== fresh.rfcFileHash) mismatches.push("rfcFileHash");
  if (committed.acceptanceHash !== fresh.acceptanceHash) mismatches.push("acceptanceHash");
  const committedProbes = committed.probes ?? [];
  if (committedProbes.length !== fresh.probes.length) {
    mismatches.push("probes.length");
  } else {
    fresh.probes.forEach((rec, i) => {
      if (committedProbes[i]?.ok !== rec.ok) mismatches.push(`probes[${i}].ok`);
    });
  }
  if (committed.overall !== fresh.overall) mismatches.push("overall");
  return mismatches;
}

export async function runRfcVerificationEmit(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcVerificationEmitResult>> {
  const io = resolveIo(context.io);
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = join(workspaceRoot, RFC_DIR);
  const targetId = input.flags["id"] as string | undefined;
  const checkOnly = input.flags["check"] === true;
  const targetStatus = input.flags["status"] as string | undefined;
  // RFC-1237: consumeCommonFlags strips --dry-run into context.dryRun before
  // dispatch — the input.flags read stays for direct/programmatic callers.
  const dryRun = context.dryRun === true || input.flags["dry-run"] === true;
  const concurrency = resolveConcurrency(input.flags["concurrency"], (m) => logger.warn(m));
  // RFC-1453: the stamp passes --waive-outcome through so the emitted envelope
  // records the operator waiver that bypassed RFC-IMP-14.
  const waiveOutcomeFlag = input.flags["waive-outcome"];
  const outcomeWaiver =
    typeof waiveOutcomeFlag === "string" && waiveOutcomeFlag.trim()
      ? {
          reason: waiveOutcomeFlag.trim(),
          by: process.env["USER"] ?? process.env["USERNAME"] ?? "operator",
        }
      : undefined;

  if (!targetId && !targetStatus) {
    return {
      data: {
        command: "rfc.verification.emit",
        status: "pass",
        emitted: [],
        skipped: [],
        diagnostics: [],
      },
      exitCode: 0,
      summary:
        "rfc.verification.emit: pass --id <rfc-id> or --status <status> to select target RFC(s)",
    };
  }

  const allFiles = await listRfcFiles(rfcDirPath);
  const emitted: RfcVerificationEmitResult["emitted"] = [];
  const skipped: RfcVerificationEmitResult["skipped"] = [];
  const diagnostics: Diagnostic[] = [];

  const gitContext = await captureGitContext(workspaceRoot);
  if (gitContext.commit === "unknown") {
    diagnostics.push({
      ruleId: "RFC-EVID-01",
      severity: "warning",
      message: "Git context unavailable — commit recorded as 'unknown'.",
    });
  }
  const kernelVersion = await getKernelVersion(workspaceRoot);
  const verificationDirAbs = join(workspaceRoot, VERIFICATION_DIR);
  if (!dryRun && !checkOnly) await io.mkdir(verificationDirAbs);

  const processFile = async (
    fileName: string,
  ): Promise<{
    emittedEntry?: NonNullable<RfcVerificationEmitResult["emitted"]>[number];
    skippedEntry?: NonNullable<RfcVerificationEmitResult["skipped"]>[number];
    checkEntry?: NonNullable<RfcVerificationEmitResult["check"]>[number];
    diagnostic?: Diagnostic;
  }> => {
    // RFC-1489: emit reads frontmatter only — the body is re-read separately
    // below for freshness/artifact checks, never through this scan.
    const parsedFile = await readRfcFrontmatter(rfcDirPath, fileName);
    if (!parsedFile) return {};
    if ("error" in parsedFile) return {};
    const fm = parsedFile.parsed.frontmatter;
    const rfcId = String(fm["id"] ?? "");

    if (targetId && rfcId.toLowerCase() !== targetId.toLowerCase()) return {};
    if (targetStatus && String(fm["status"] ?? "") !== targetStatus) return {};

    const acceptance = fm["acceptance"];
    if (!Array.isArray(acceptance) || acceptance.length === 0) {
      return { skippedEntry: { rfcId, reason: "no-probes" } };
    }

    const probes = acceptance as AcceptanceProbe[];

    // RFC-1320: generated-artifact freshness gate runs BEFORE any probe —
    // a probe reading stale bytes proves nothing. EVIDENCE-FRESH-01 skips
    // emission (blocking diagnostic, non-zero exit); EVIDENCE-FRESH-02 only
    // warns.
    const fresh = await freshnessPrecheck(rfcId, probes, context);
    diagnostics.push(...fresh.warnings);
    if (fresh.block) {
      return {
        skippedEntry: {
          rfcId,
          reason:
            fresh.block.ruleId === "EVIDENCE-FRESH-03"
              ? "unknown-probe-kind"
              : "stale-generated-artifact",
        },
        diagnostic: fresh.block,
      };
    }

    const probeRecords: VerificationEvidenceProbeRecord[] = [];
    const rfcFilePath = join(rfcDirPath, fileName);
    const rfcMarkdown = await io.readFile(rfcFilePath);
    const emittedAt = new Date().toISOString();

    const slug = rfcId.toLowerCase();
    const evidenceFileName = `${slug}.generated.yaml`;
    const evidenceRelPath = join(VERIFICATION_DIR, evidenceFileName);
    const evidenceAbsPath = join(workspaceRoot, evidenceRelPath);

    // RFC-1516: evidence-freshness window. The committed (HEAD) envelope —
    // never the worktree file — is eligible when it is well formed, green,
    // acceptance-matching and its oldest replayed result
    // (`resultsFrom ?? emittedAt`) is younger than EVIDENCE_REUSE_WINDOW_MS.
    // On a hit, `reusable`-class probes (run/test/page/proof) replay their
    // committed records while every cheap or unknown-kind probe still
    // re-resolves against the live tree. `--check` never reuses: its whole
    // contract is committed-vs-fresh comparison.
    const reuseDisabled = input.flags["no-evidence-reuse"] === true;
    let reuse: EvidenceReuseVerdict | undefined;
    let committedEnvelope: VerificationEvidence | undefined;
    if (!checkOnly) {
      const committedRead = await readCommittedEnvelope(
        workspaceRoot,
        evidenceRelPath,
        probes.length,
      );
      reuse = evaluateEvidenceReuse({
        committed: committedRead.envelope ?? null,
        malformed: committedRead.malformed === true,
        probeCountMismatch: committedRead.probeCountMismatch === true,
        acceptanceHashHex: byteHashHex(normalizeProbes(probes)),
        disabled: reuseDisabled,
      });
      if (reuse.reusable) committedEnvelope = committedRead.envelope;
    }

    // RFC-1489: batch-compatible test probes share one Vitest run via
    // runProbeSet; `--no-batch` forces the legacy per-probe path. RFC-1516:
    // on a reuse hit only the non-reusable classes run.
    const runIndexes = committedEnvelope
      ? probes
          .map((probe, index) => ({ class: classifyProbeReuse(probe.probe), index }))
          .filter((e) => e.class !== "reusable")
          .map((e) => e.index)
      : probes.map((_, index) => index);
    const { results: setResults, durationsMs } = await runProbeSet(
      runIndexes.map((i) => probes[i]!),
      {
        workspaceRoot,
        commandRegistry: context.commandRegistry,
        forgeRoot: context.forgeRoot,
        outcomeSession,
        noBatch: input.flags["no-batch"] === true,
      },
    );
    const heavyProbesReused: string[] = [];
    const cheapProbesReRun: string[] = [];
    for (const [probeIndex, probe] of probes.entries()) {
      const label = probe.criterion ?? `#${probeIndex + 1}`;
      const committedRecord = committedEnvelope?.probes[probeIndex];
      const setPos = runIndexes.indexOf(probeIndex);
      if (committedRecord !== undefined && setPos === -1) {
        // Reused: the committed record's verdict fields carry over; the
        // probe object is re-pinned to the live frontmatter so the emitted
        // envelope still serializes the current probe declaration.
        heavyProbesReused.push(label);
        probeRecords.push({
          probe,
          ok: committedRecord.ok,
          detail: committedRecord.detail,
          durationMs: committedRecord.durationMs,
          verdict: committedRecord.verdict,
          ...(committedRecord.proof ? { proof: committedRecord.proof } : {}),
        });
        continue;
      }
      if (committedEnvelope) cheapProbesReRun.push(label);
      const result = setResults[setPos]!;
      const durationMs = durationsMs[setPos]!;
      probeRecords.push({
        probe,
        ok: result.ok,
        detail: result.detail,
        durationMs,
        verdict: result.verdict ?? (result.ok ? "pass" : "fail"),
        ...(result.proof ? { proof: result.proof } : {}),
      });
    }

    // RFC-1330: git-derived origin per probe (post-cutoff RFCs only).
    await attachProbeOrigins({
      workspaceRoot,
      rfcRelPath: relative(workspaceRoot, rfcFilePath),
      frontmatter: fm,
      probes,
      records: probeRecords,
    });

    // RFC-1458: ingest release verdicts as external-origin evidence (no-op
    // when no releases/*/.test-evidence/verdicts.json exists).
    await attachVerdictEvidence({ workspaceRoot, io, rfcId, records: probeRecords });

    const envelope = buildEvidenceEnvelope(
      rfcId,
      String(fm["title"] ?? ""),
      String(fm["status"] ?? "") as RfcStatus,
      rfcMarkdown,
      probes,
      probeRecords,
      gitContext,
      kernelVersion,
      emittedAt,
      outcomeWaiver,
      // RFC-1516: the freshness anchor propagates — the emitted envelope's
      // heaviest results still measure from the original execution, so a
      // later emit evaluates THAT age, not this run's emittedAt.
      committedEnvelope
        ? (committedEnvelope.resultsFrom ?? committedEnvelope.emittedAt)
        : undefined,
    );

    // RFC-1271 --check: same probe run as emit, but the committed envelope is
    // compared to the fresh computation and nothing is written. A missing
    // envelope is itself a divergence.
    if (checkOnly) {
      let committed: Partial<VerificationEvidence> | null = null;
      try {
        committed = yamlParse(await io.readFile(evidenceAbsPath)) as Partial<VerificationEvidence>;
      } catch {
        // No committed envelope.
      }
      const mismatches =
        committed === null ? ["envelope-missing"] : checkEvidenceEnvelope(committed, envelope);
      return { checkEntry: { rfcId, match: mismatches.length === 0, mismatches } };
    }

    // Committed-envelope baseline for the sweep delta — lets a fail-heavy run
    // separate still-failing drift from fresh regressions without git diff.
    let previousOverall: "pass" | "fail" | undefined;
    try {
      const existing = yamlParse(await io.readFile(evidenceAbsPath)) as VerificationEvidence | null;
      if (existing && (existing.overall === "pass" || existing.overall === "fail")) {
        previousOverall = existing.overall;
      }
    } catch {
      // No committed envelope — first emission for this RFC.
    }

    // RFC-1237: port write — the recording IO adapter intercepts under kernel
    // --dry-run even if the explicit guard regresses.
    if (!dryRun) await io.writeFile(evidenceAbsPath, serializeEvidenceEnvelope(envelope));

    if (outputFormat === "pretty") {
      const drift =
        previousOverall !== undefined && previousOverall !== envelope.overall
          ? `, was ${previousOverall}`
          : "";
      logger.info(
        `[evidence] ${rfcId} → ${evidenceRelPath} (${envelope.overall}, ${probeRecords.length} probes${drift}${dryRun ? ", dry-run" : ""})`,
      );
      // RFC-1516: the replay stays visible in pretty output — an old pass
      // must never read as a fresh execution.
      if (reuse?.reusable === true) {
        logger.info(
          `[evidence] ${rfcId} envelope-reused — ${heavyProbesReused.length} heavy probe(s) replayed from ${reuse.reusedFrom}`,
        );
      }
    }

    return {
      emittedEntry: {
        rfcId,
        file: evidenceRelPath,
        overall: envelope.overall,
        ...(previousOverall !== undefined ? { previousOverall } : {}),
        ...(reuse ? { reuse } : {}),
        ...(heavyProbesReused.length > 0 ? { heavyProbesReused } : {}),
        ...(cheapProbesReRun.length > 0 ? { cheapProbesReRun } : {}),
      },
      ...(envelope.overall === "fail"
        ? {
            diagnostic: {
              ruleId: "RFC-EVID-02",
              severity: "error",
              file: evidenceRelPath,
              message: `${rfcId}: evidence overall is "fail" — ${probeRecords.filter((r) => !r.ok).length} probe(s) failed${previousOverall === "pass" ? " (regressed: was pass)" : ""}.`,
            } satisfies Diagnostic,
          }
        : {}),
    };
  };

  // RFC-1453: one outcome session per emit — page probes of the same target
  // share one build + one serve; disposed when every file is processed.
  const outcomeSession = createOutcomeSession({
    workspaceRoot,
    forgeRoot: context.forgeRoot,
  });
  let results: Array<Awaited<ReturnType<typeof processFile>>>;
  try {
    results = await mapWithConcurrency(allFiles, concurrency, processFile);
  } finally {
    await outcomeSession.dispose();
  }
  const checked: NonNullable<RfcVerificationEmitResult["check"]> = [];
  for (const r of results) {
    if (r.emittedEntry) emitted.push(r.emittedEntry);
    if (r.skippedEntry) skipped.push(r.skippedEntry);
    if (r.checkEntry) checked.push(r.checkEntry);
    if (r.diagnostic) diagnostics.push(r.diagnostic);
  }

  // RFC-1320: a blocking diagnostic (EVIDENCE-FRESH-01/03) means the run
  // failed even when nothing was emitted.
  const hasFailures =
    emitted.some((e) => e.overall === "fail") ||
    checked.some((c) => !c.match) ||
    diagnostics.some((d) => d.severity === "error");
  const status: RfcVerificationEmitResult["status"] = hasFailures ? "fail" : "pass";
  const delta = {
    recovered: emitted
      .filter((e) => e.previousOverall === "fail" && e.overall === "pass")
      .map((e) => e.rfcId),
    regressed: emitted
      .filter((e) => e.previousOverall === "pass" && e.overall === "fail")
      .map((e) => e.rfcId),
  };
  const deltaSummary =
    delta.recovered.length + delta.regressed.length > 0
      ? `, ${delta.regressed.length} regressed, ${delta.recovered.length} recovered`
      : "";

  return {
    data: {
      command: "rfc.verification.emit",
      status,
      emitted,
      skipped,
      diagnostics,
      delta,
      ...(checkOnly ? { check: checked } : {}),
    },
    exitCode: hasFailures ? 1 : 0,
    summary: checkOnly
      ? `rfc.verification.emit --check: ${checked.filter((c) => c.match).length} match, ${checked.filter((c) => !c.match).length} diverged, ${skipped.length} skipped`
      : `rfc.verification.emit: ${emitted.length} emitted, ${skipped.length} skipped${deltaSummary}${dryRun ? ", dry-run" : ""}`,
  };
}
