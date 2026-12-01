/*
<MODULE_CONTRACT>
<purpose>
RFC-0476: rfc.implement.stamp — the exclusive atomic path for every
accepted → implemented RFC transition. Validates preconditions, records
verification evidence, and atomically mutates RFC frontmatter.
</purpose>
<non-goals>
  <item>Does not transition non-accepted RFCs.</item>
  <item>Does not bypass V-26/V-27 criterion semantics — reuses evaluateAcceptanceCriteria.</item>
  <item>Does not call the GitHub API or require network access.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1516: add an evidence-freshness window to the stamp-sync chain for rfc-1516</item>
  <item>RFC-1569: lint rfc evidence annotations and transient probe targets</item>
  <item>RFC-1578: correctness manifest, validator, promotes gate

Add os/correctness (forge/correctness-manifest@1, correctness.manifest.validate CORR-01..09), bindings.paths.correctnessManifest, bindings.commands.checkRun and the correctness section, promotes with V-55 and RFC-IMP-16, the typescript profile skeleton, reference pages, and the promotes marking in fo-idea-create-rfc/fo-idea-audit. Repoint the RFC-1391 AC-8 registry test at src/command-modules.ts (stale since RFC-1573) and close the types.ts header comment without a glob-shaped terminator (EC-33).</item>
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
  <item>RFC-1616: close RFC-1616 r16 trust-boundary counterexamples</item>
  <history>RFC-0268, RFC-0476, RFC-0756, RFC-0795, RFC-0997, RFC-1053, RFC-1097, RFC-1249, RFC-1271, RFC-1306, RFC-1310, RFC-1321, RFC-1322, RFC-1330, RFC-1333, RFC-1383, RFC-1391, RFC-1453, RFC-1454, RFC-1483, RFC-1504, RFC-IMP-07</history>
</CHANGE_SUMMARY>
*/

import { ambientIo, resolveIo } from "../../../src/utils/io.ts";

import { join, relative, resolve, sep } from "node:path";

import { acquireStampLock } from "../../core/stamp-lock.ts";
import type { StampLockHeld, StampLockOptions } from "../../core/stamp-lock.ts";

import { writeFileAtomic } from "../../../src/utils/fs-atomic.ts";
import { parse as yamlParse } from "yaml";
import { generateRfcMetrics } from "../../session/handlers/metrics-rfc.ts";

import {
  listRfcFiles,
  readAndParseRfc,
  rfcFileMatchesId,
  loadRfcStatusMap,
} from "../frontmatter-io.ts";
import {
  evaluateAcceptanceCriteria,
  stripFencedCodeBlocks,
} from "./validate-rules.ts";
import { parseEvidenceAnnotation } from "../evidence-annotation.ts";
import { evaluateDeviationGate } from "./implement-stamp-deviations.ts";
import { evaluatePromotesGate } from "./implement-stamp-promotes.ts";
import { toIsoDate } from "./shared.ts";
import {
  byteHashHex,
  normalizeProbes,
  runRfcVerificationEmit,
} from "../verification-evidence.ts";
import {
  PREREQUISITE_ORDER,
  RFC_DIR,
  RFC_METADATA_CUTOFF,
  RFC_ORIGIN_CUTOFF,
  RFC_PROBE_BINDING_CUTOFF,
} from "../types.ts";
import {
  createOriginGit,
  createProofEntryResolver,
  deriveProbeOrigins,
  hasVerifierTrailers,
} from "../verification-origin.ts";
import { verifierGit } from "../../../src/utils/verifier-git.ts";
import {
  ACCEPTANCE_REPORTS_DIR,
  evaluateAcceptanceVerificationGate,
  evaluateFormalProofGate,
  evaluateOriginGates,
} from "./implement-stamp-origin.ts";
import { evaluateOutcomeGate } from "./implement-stamp-outcome.ts";
import { loadForgeConfig } from "../../../src/config/forge-config.ts";
import type {
  RfcStatus,
  RfcImplementStampViolation,
  RfcImplementStampResult,
  AcceptanceProbe,
  StampRepair,
  VerificationEvidence,
} from "../types.ts";
import type { WorkspaceIO } from "../../../src/types.ts";

// Ambient default for helper fns without a context param — handlers override
// with `const io = resolveIo(context.io)` inside their own scope.
const io = ambientIo;
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";

const VERIFICATION_DIR = join(RFC_DIR, "verification");

// ─── Git helpers ─────────────────────────────────────────────────────────────

// Pipeline convention: the implementation commit's subject carries an
// `implement:` (or `feat:`) conventional prefix — audit/enhance/plan/docs/
// review/fix/chore commits referencing the same RFC id never claim it.
const IMPLEMENTATION_SUBJECT_RE = /^(implement|feat)(\([^)]*\))?!?:/i;

/**
 * Trusted-path git reads go through `verifierGit` — the argv-judged,
 * preflighted channel whose `-c` pins neutralize repo-config programs
 * (`core.fsmonitor`, drivers) and whose HEAD-anchored index defeats
 * `.git/index` stat forgery (CX-115/CX-121). A refused surface degrades
 * to "" — the same "no answer" contract the raw spawn had, now
 * fail-closed instead of fabricated.
 */
async function execGit(workspaceRoot: string, args: string[]): Promise<string> {
  const r = await verifierGit(workspaceRoot, args);
  return r.exitCode === 0 ? r.stdout.trim() : "";
}

async function isRfcFileClean(
  workspaceRoot: string,
  rfcRelPath: string,
): Promise<boolean> {
  // A refused or failed read is NOT a clean file — the dirty verdict is
  // unverifiable, so `exitCode !== 0 → false` (CX-157: the `execGit`
  // nonzero→"" mapping reads a refusal as clean and skips RFC-IMP-04 on
  // exactly the dirty file it guards; the indexUnproven asymmetry keeps
  // every other stamp gate answering honestly, making this the only
  // blind gate).
  const r = await verifierGit(workspaceRoot, [
    "status",
    "--porcelain",
    "--",
    rfcRelPath,
  ]);
  return r.exitCode === 0 && r.stdout.trim().length === 0;
}

async function commitReachableFromHead(
  workspaceRoot: string,
  commitSha: string,
): Promise<boolean> {
  // merge-base --is-ancestor exits 0 if ancestor, 1 if not, >1 on error.
  const r = await verifierGit(workspaceRoot, [
    "merge-base",
    "--is-ancestor",
    commitSha,
    "HEAD",
  ]);
  return r.exitCode === 0;
}

async function autoDetectImplementationCommit(
  workspaceRoot: string,
  rfcId: string,
): Promise<
  | { sha: string }
  | { multiple: Array<{ sha: string; message: string }> }
  | { none: true }
> {
  const hashes = await execGit(workspaceRoot, [
    "log",
    "--fixed-strings",
    "--regexp-ignore-case",
    "--no-merges",
    `--grep=${rfcId}`,
    "--format=%H",
  ]);

  const hashList = hashes.split("\n").filter(Boolean);

  if (hashList.length === 0) return { none: true };
  if (hashList.length === 1) return { sha: hashList[0]! };

  const details = await execGit(workspaceRoot, [
    "log",
    "--fixed-strings",
    "--regexp-ignore-case",
    "--no-merges",
    `--grep=${rfcId}`,
    "--format=%h %s",
  ]);

  const candidates = details
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const spaceIdx = line.indexOf(" ");
      const sha = spaceIdx >= 0 ? line.slice(0, spaceIdx) : line;
      const message = spaceIdx >= 0 ? line.slice(spaceIdx + 1) : "";
      return { sha, message };
    });

  return { multiple: candidates };
}

/**
 * RFC-1310 STAMP-GOV-01: provenance, not mere reference — the commit carries
 * an `X-RFC:`/`X-ADR:` trailer naming the id (ecosystem.commit --rfc/--adr)
 * or its diff adds a CHANGE_SUMMARY `<item>` naming the id (the injection
 * itself, e.g. commits made before the trailer existed).
 */
async function commitCarriesGovernanceProvenance(
  workspaceRoot: string,
  commitSha: string,
  rfcId: string,
): Promise<boolean> {
  const idUpper = rfcId.toUpperCase();
  // RFC-1321 review-r2: same (?!\d) boundary as commitReferencesRfc —
  // X-RFC: RFC-00011 must not satisfy provenance for RFC-0001.
  const idRe = new RegExp(
    `${idUpper.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`,
  );
  const commitMsg = await execGit(workspaceRoot, [
    "log",
    "-1",
    "--format=%B",
    commitSha,
  ]);
  if (
    commitMsg
      .split("\n")
      .some(
        (l) => /^X-(?:RFC|ADR):\s*\S/i.test(l) && idRe.test(l.toUpperCase()),
      )
  ) {
    return true;
  }
  const diff = await execGit(workspaceRoot, [
    "show",
    "-U0",
    "--format=",
    commitSha,
  ]);
  return diff
    .split("\n")
    .some(
      (l) =>
        l.startsWith("+") &&
        !l.startsWith("+++") &&
        l.includes("<item>") &&
        idRe.test(l.toUpperCase()),
    );
}

async function commitReferencesRfc(
  workspaceRoot: string,
  commitSha: string,
  rfcId: string,
): Promise<boolean> {
  // Check the commit message and the diff for the RFC ID
  const commitMsg = await execGit(workspaceRoot, [
    "log",
    "-1",
    "--format=%B",
    commitSha,
  ]);
  // RFC-1321: governance ids compare case-insensitively — `--id rfc-1310` must
  // satisfy an `RFC-1310` subject (the RFC-IMP-03 false-fail). The (?!\d)
  // boundary keeps RFC-0001 from matching RFC-00011.
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (
    new RegExp(`${esc(rfcId.toUpperCase())}(?!\\d)`).test(
      commitMsg.toUpperCase(),
    )
  )
    return true;

  // Also check if the commit touched a file whose name contains the RFC id
  const changedFiles = await execGit(workspaceRoot, [
    "show",
    "--name-only",
    "--format=",
    commitSha,
  ]);
  const slug = rfcId.toLowerCase();
  if (new RegExp(`${esc(slug)}(?!\\d)`).test(changedFiles.toLowerCase()))
    return true;

  return false;
}

// ─── RFC-specific exclusive lock ─────────────────────────────────────────────

function lockFilePath(workspaceRoot: string, rfcId: string): string {
  const slug = rfcId.toLowerCase();
  return join(workspaceRoot, ".rfc-locks", `${slug}.lock`);
}

// RFC-1504: shared dead-holder recovery — a lock recording this host and a
// dead pid (or a foreign boot id) is broken and retried; a live pid still
// returns acquired:false → RFC-IMP-05. Exported for the lock tests.
export async function acquireRfcLock(
  workspaceRoot: string,
  rfcId: string,
  opts: StampLockOptions = {},
): Promise<{ acquired: boolean; lockPath: string; held?: StampLockHeld }> {
  const lockPath = lockFilePath(workspaceRoot, rfcId);
  return acquireStampLock(lockPath, opts);
}

// RFC-1504: release only the lock we hold — after a dead/stale break a
// contender may have written a fresh payload, and unlinking it would break
// mutual exclusion entirely. Mirrors withFlowLock's ownership check.
async function releaseRfcLock(
  lockPath: string,
  held?: StampLockHeld,
): Promise<void> {
  try {
    if (held !== undefined) {
      const parsed = JSON.parse(await io.readFile(lockPath)) as {
        pid?: number;
        at?: string;
      };
      if (parsed.pid !== held.pid || parsed.at !== held.at) return;
    }
    await io.rm(lockPath);
  } catch {
    // Lock file already removed — safe
  }
}

// ─── Evidence helpers ────────────────────────────────────────────────────────

async function checkExistingEvidence(
  workspaceRoot: string,
  rfcId: string,
): Promise<{
  exists: boolean;
  overall: string;
  envelope: VerificationEvidence | null;
  malformed: boolean;
}> {
  const slug = rfcId.toLowerCase();
  const evidencePath = join(
    workspaceRoot,
    VERIFICATION_DIR,
    `${slug}.generated.yaml`,
  );
  let content: string;
  try {
    content = await io.readFile(evidencePath);
  } catch {
    return {
      exists: false,
      overall: "missing",
      envelope: null,
      malformed: false,
    };
  }
  let parsed: unknown;
  try {
    parsed = yamlParse(content);
  } catch {
    return {
      exists: true,
      overall: "malformed",
      envelope: null,
      malformed: true,
    };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    // Fail closed: a committed envelope that parses to a scalar/array is
    // malformed evidence, not absent evidence.
    return {
      exists: true,
      overall: "malformed",
      envelope: null,
      malformed: true,
    };
  }
  const evidence = parsed as VerificationEvidence;
  return {
    exists: true,
    overall: String(evidence.overall ?? ""),
    envelope: evidence,
    malformed: false,
  };
}

// ─── Frontmatter mutation ────────────────────────────────────────────────────

function mutateFrontmatter(
  source: string,
  status: "implemented",
  implementedAt: string,
  updatedAt: string,
): string {
  let content = source;

  // Replace status
  content = content.replace(/^status: \w+$/m, `status: ${status}`);

  // Replace implementedAt (may be empty or already set)
  if (/^implementedAt:.*$/m.test(content)) {
    content = content.replace(
      /^implementedAt:.*$/m,
      `implementedAt: ${implementedAt}`,
    );
  } else {
    // Insert after updatedAt
    content = content.replace(
      /^updatedAt: .*$/m,
      `updatedAt: ${updatedAt}\nimplementedAt: ${implementedAt}`,
    );
  }

  // Replace updatedAt
  content = content.replace(/^updatedAt: .*$/m, `updatedAt: ${updatedAt}`);

  return content;
}

// ─── RFC-1322: --check-criteria ──────────────────────────────────────────────

/** Extract the inline `(evidence: ...)` annotation text from a criterion line. */
function extractEvidenceAnnotation(line: string): string | undefined {
  // The authoritative annotation is the LAST occurrence — criterion prose may
  // reference the literal `(evidence: ...)` syntax mid-sentence (RFC-1322's own
  // AC-1/AC-2 do), and taking the first match would certify `...` as evidence.
  const matches = [...line.matchAll(/\(evidence:\s*(.+?)\)/g)];
  return matches.at(-1)?.[1]?.trim();
}

/**
 * The AC-N identifier of a checklist line, or a truncated line excerpt when it
 * carries no id — STAMP-CHECK-01 diagnostics and criteriaAutoChecked key on it.
 */
function criterionLabelOf(line: string): string {
  const id = line.match(/- \[[ x]\]\s*(AC-\d+):/)?.[1];
  if (id) return id;
  const trimmed = line.trim();
  return trimmed.length > 72 ? `${trimmed.slice(0, 69)}…` : trimmed;
}

/**
 * Resolvable-annotation contract (RFC-1322 — deliberately stricter than V-37,
 * which validates the `probe:` binding only and lets `file:` annotations fall
 * through unvalidated): `test:<path>`, `file:<path>`, and `<path>:<line>`
 * resolve when the path exists on disk as a FILE; `probe:AC-N` resolves when
 * the evidence envelope carries a probe record bound to AC-N with ok === true.
 * Every other form is unresolvable — the stamp certifies, so it resolves
 * evidence, not just references. An empty or directory target never resolves
 * (an empty `test:`/`file:` joins onto workspaceRoot, whose directory always
 * exists — that would blank-check the criterion the gate exists to protect),
 * and `..` segments that escape the workspace root are refused.
 */
export async function resolveCriterionEvidence(
  annotation: string,
  envelope: VerificationEvidence | null,
  workspaceRoot: string,
  io: WorkspaceIO,
): Promise<boolean> {
  const statFile = async (filePath: string): Promise<boolean> => {
    if (filePath === "") return false;
    const resolved = resolve(workspaceRoot, filePath);
    if (
      resolved !== workspaceRoot &&
      !resolved.startsWith(workspaceRoot + sep)
    ) {
      return false;
    }
    try {
      return (await io.stat(resolved)).isFile;
    } catch {
      return false;
    }
  };
  // RFC-1569: the annotation grammar lives in os/rfc/evidence-annotation.ts —
  // this resolver consumes it, no second regex here.
  const parsed = parseEvidenceAnnotation(annotation);
  switch (parsed.kind) {
    case "probe":
      return (envelope?.probes ?? []).some(
        (r) => r.probe?.criterion === parsed.criterion && r.ok === true,
      );
    case "test":
    case "file":
    case "path-line":
      return statFile(parsed.path);
    case "invalid":
      return false;
  }
}

/**
 * The committed envelope needs an in-process refresh when it is absent,
 * malformed, lacks the hash fields IMP-09 binds, or its hashes diverge from
 * the committed RFC bytes / acceptance list — the same comparisons IMP-09
 * performs, evaluated pre-write so the auto-check pass sees probe: evidence.
 */
export function envelopeNeedsRefresh(
  evidenceCheck: {
    exists: boolean;
    malformed: boolean;
    envelope: VerificationEvidence | null;
  },
  rfcMarkdown: string,
  acceptance: unknown,
): boolean {
  if (
    !evidenceCheck.exists ||
    evidenceCheck.malformed ||
    !evidenceCheck.envelope
  ) {
    return true;
  }
  const env = evidenceCheck.envelope;
  if (!env.rfcFileHash || !env.acceptanceHash) return true;
  const currentFileHash = byteHashHex(rfcMarkdown);
  const currentAcceptanceHash = byteHashHex(
    normalizeProbes(
      Array.isArray(acceptance) ? (acceptance as AcceptanceProbe[]) : [],
    ),
  );
  return (
    env.rfcFileHash !== currentFileHash ||
    env.acceptanceHash !== currentAcceptanceHash
  );
}

/** RFC-1333: committed acceptance reports for an RFC (frontmatter only). */
export async function readAcceptanceReports(
  workspaceRoot: string,
  rfcId: string,
): Promise<Array<{ path: string; frontmatter: Record<string, unknown> }>> {
  const dir = join(ACCEPTANCE_REPORTS_DIR, rfcId.toLowerCase());
  const listed = await execGit(workspaceRoot, ["ls-files", "--", dir]);
  const out: Array<{ path: string; frontmatter: Record<string, unknown> }> = [];
  for (const path of listed.split("\n").filter((p) => p.endsWith(".md"))) {
    const text = await execGit(workspaceRoot, ["show", `HEAD:${path}`]);
    // CRLF checkouts and BOMs must not turn a real report into "no evidence".
    const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!m) continue;
    try {
      const fm = yamlParse(m[1]!) as Record<string, unknown>;
      if (fm && typeof fm === "object") out.push({ path, frontmatter: fm });
    } catch {
      // Unparseable report frontmatter is not evidence.
    }
  }
  return out;
}

/** RFC-1333: candidate..HEAD may contain only verifier-trailer or docs-only commits. */
export async function candidateBoundToHead(
  workspaceRoot: string,
  sha: string,
): Promise<boolean> {
  const isAnc =
    (
      await verifierGit(workspaceRoot, [
        "merge-base",
        "--is-ancestor",
        sha,
        "HEAD",
      ])
    ).exitCode === 0;
  if (!isAnc) return false;
  // --first-parent -m: a merge reports its full first-parent diff, so code
  // brought in by a merge cannot pass as an empty "docs-only" commit.
  const log = await execGit(workspaceRoot, [
    "log",
    "--first-parent",
    "-m",
    "--format=%x1e%B%x1f",
    "--name-only",
    `${sha}..HEAD`,
  ]);
  const count = Number(
    (await execGit(workspaceRoot, ["rev-list", "--count", `${sha}..HEAD`])) ||
      "0",
  );
  const chunks = log.split("\x1e").filter((c) => c.includes("\x1f"));
  // Fail closed: commits exist but their log could not be read.
  if (count > 0 && chunks.length === 0) return false;
  for (const chunk of chunks) {
    const [body = "", files = ""] = chunk.split("\x1f");
    const touched = files
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const docsOnly = touched.every((f) => f.startsWith("docs/"));
    if (!docsOnly && !hasVerifierTrailers(body)) return false;
  }
  return true;
}

/**
 * RFC-IMP-06 (probe-bearing RFCs need a passing envelope) + RFC-IMP-09
 * (committed envelope must hash-match the committed bytes — RFC-1271) as one
 * evaluator. The default path runs it pre-lock; --check-criteria runs it
 * in-lock against the envelope its emit-if-needed pass may have just
 * refreshed. One ruleset, two invocation orders — the paths cannot diverge.
 */
async function evaluateStampEvidenceGates(opts: {
  evidenceCheck: {
    exists: boolean;
    overall: string;
    envelope: VerificationEvidence | null;
    malformed: boolean;
  };
  requiresEvidence: boolean;
  hasProbes: boolean;
  targetId: string;
  rfcFilePath: string;
  acceptance: unknown;
  io: WorkspaceIO;
  /** RFC-1330: origin gates need the frontmatter and git access. */
  frontmatter: Record<string, unknown>;
  workspaceRoot: string;
  /** RFC-1333: operator waiver for a missing report or non-subagent isolation. */
  waiverReason?: string;
  /** RFC-1453: validated implementation commit — fallback diff source for RFC-IMP-14. */
  implementationCommit?: string;
  /** RFC-1453: operator waiver for the outcome gate (--waive-outcome). */
  waiveOutcome?: string;
  /**
   * RFC-1483: restrict evaluation to one phase of the gateset.
   * - "independent" — gates that do not read the evidence envelope
   *   (RFC-IMP-10/11/12/15); runs pre-lock so composite reporting is
   *   preserved while the envelope refresh is still pending.
   * - "dependent" — envelope-reading gates (RFC-IMP-06/09/13/14); runs
   *   in-lock after the emit-if-needed refresh.
   * Omitted — the full gateset (no-repair path, stale-state evaluation).
   */
  gatePhase?: "independent" | "dependent";
  /**
   * RFC-1483: used only for the doomed-run composite report — skips the
   * repairable staleness findings (RFC-IMP-06/09) that the refresh would
   * fix anyway, while still naming envelope-record verdicts (IMP-13/14).
   */
  suppressRepairable?: boolean;
}): Promise<{
  violations: RfcImplementStampViolation[];
  warnings: RfcImplementStampViolation[];
  evidenceRelPath?: string;
}> {
  const {
    evidenceCheck,
    requiresEvidence,
    hasProbes,
    targetId,
    rfcFilePath,
    acceptance,
  } = opts;
  const violations: RfcImplementStampViolation[] = [];
  const warnings: RfcImplementStampViolation[] = [];
  let evidenceRelPath: string | undefined;
  const runIndependent = opts.gatePhase !== "dependent";
  const runDependent = opts.gatePhase !== "independent";

  // ── RFC-IMP-10 / RFC-IMP-11: git-derived origin gates (RFC-1330) ─────────
  // Derived fresh at stamp time (head = HEAD) — the committed envelope's
  // origin records are volatile context and may predate later commits.
  if (
    runIndependent &&
    hasProbes &&
    String(opts.frontmatter["createdAt"] ?? "") >= RFC_ORIGIN_CUTOFF
  ) {
    const probes = acceptance as AcceptanceProbe[];
    const origins = await deriveProbeOrigins({
      git: createOriginGit(opts.workspaceRoot),
      rfcRelPath: relative(opts.workspaceRoot, rfcFilePath),
      frontmatter: opts.frontmatter,
      probes,
      resolveProofEntry: createProofEntryResolver(opts.workspaceRoot),
    });
    const gate = evaluateOriginGates({
      targetId,
      frontmatter: opts.frontmatter,
      body: await opts.io.readFile(rfcFilePath),
      probes,
      origins,
    });
    violations.push(...gate.errors);
    warnings.push(...gate.warnings);
  }

  // RFC-IMP-12 applies to every post-cutoff HIGH-tier RFC, probe-bearing or not.
  // ── RFC-IMP-12: acceptance-verification report (RFC-1333) ─────────────
  if (runIndependent) {
    const acc = await evaluateAcceptanceVerificationGate({
      targetId,
      frontmatter: opts.frontmatter,
      reports: await readAcceptanceReports(opts.workspaceRoot, targetId),
      isCandidateBound: (sha) => candidateBoundToHead(opts.workspaceRoot, sha),
      waiverReason: opts.waiverReason,
    });
    violations.push(...acc.errors);
    warnings.push(...acc.warnings);
  }

  // ── RFC-IMP-13: formal tier requires proved proof probes (RFC-1391) ────────
  // No waiver path — formal evidence is a mechanical checker verdict by
  // definition. Reads the committed envelope's proof verdicts.
  if (runDependent) {
    const formal = evaluateFormalProofGate({
      targetId,
      frontmatter: opts.frontmatter,
      probes: (Array.isArray(acceptance)
        ? acceptance
        : []) as AcceptanceProbe[],
      evidenceRecords: evidenceCheck.envelope?.probes,
    });
    violations.push(...formal.errors);
    warnings.push(...formal.warnings);
  }

  // ── RFC-IMP-14: outcome-surface diffs need a passing outcome probe (RFC-1453) ──
  // Evaluates the committed envelope's recorded verdicts — never re-executes.
  if (runDependent) {
    let outcomeSurfaces: string[] = [];
    let outcomeBuild: string | null = null;
    try {
      const cfg = loadForgeConfig(opts.workspaceRoot);
      outcomeSurfaces = cfg.outcomeSurfaces ?? [];
      outcomeBuild = cfg.bindings?.commands.outcomeBuild ?? null;
    } catch {
      // No readable forge.yaml → no declared surfaces → gate not evaluated.
    }
    if (outcomeSurfaces.length > 0) {
      const outcome = await evaluateOutcomeGate({
        targetId,
        probes: (Array.isArray(acceptance)
          ? acceptance
          : []) as AcceptanceProbe[],
        evidenceRecords: evidenceCheck.envelope?.probes,
        git: createOriginGit(opts.workspaceRoot),
        rfcRelPath: relative(opts.workspaceRoot, rfcFilePath),
        implementationCommit: opts.implementationCommit,
        outcomeSurfaces,
        outcomeBuild,
        waiveOutcome: opts.waiveOutcome,
      });
      violations.push(...outcome.errors);
      warnings.push(...outcome.warnings);
    }
  }

  // ── RFC-IMP-15: amend review deviations recorded in ## Deviations (RFC-1454) ──
  if (runIndependent) {
    let reviewsDir: string | null = null;
    try {
      reviewsDir =
        loadForgeConfig(opts.workspaceRoot).bindings?.paths?.reviewsDir ?? null;
    } catch {
      // No readable forge.yaml → null reviewsDir → gate passes.
    }
    const deviations = await evaluateDeviationGate({
      rfcId: targetId,
      strippedRfcBody: stripFencedCodeBlocks(
        await opts.io.readFile(rfcFilePath),
      ),
      git: createOriginGit(opts.workspaceRoot),
      reviewsDir,
    });
    violations.push(...deviations.errors);
  }

  // ── RFC-IMP-16: promoted criteria need correctness-manifest entries (RFC-1578) ──
  if (runIndependent) {
    const promotes = evaluatePromotesGate({
      targetId,
      frontmatter: opts.frontmatter,
      workspaceRoot: opts.workspaceRoot,
    });
    violations.push(...promotes.errors);
    warnings.push(...promotes.warnings);
  }

  // ── RFC-IMP-06: probe-bearing post-cutoff RFCs need a passing envelope ────
  if (requiresEvidence && runDependent && !opts.suppressRepairable) {
    if (!evidenceCheck.exists || evidenceCheck.overall !== "pass") {
      violations.push({
        rule: "RFC-IMP-06",
        message: `RFC ${targetId} declares acceptance probes but evidence file is missing or overall is not "pass" (got "${evidenceCheck.overall}"). Run: site-kernel run rfc.verification.emit --id ${targetId}`,
        fixHint: `run rfc.verification.emit --id ${targetId} and fix the failing probe(s) — the default repair pass emits a missing/stale envelope in-process but cannot make a failing probe pass`,
      });
    } else {
      evidenceRelPath = join(
        VERIFICATION_DIR,
        `${targetId.toLowerCase()}.generated.yaml`,
      );
    }
  }

  // ── RFC-IMP-09: stale evidence gate (RFC-1271) ────────────────────────────
  // Hashes are recomputed from the working tree; combined with RFC-IMP-04
  // (the RFC file must be committed-clean to stamp) the compared bytes are
  // effectively the committed bytes — deliberate, keeps the gate honest
  // without a second git read.
  if (evidenceCheck.exists && runDependent && !opts.suppressRepairable) {
    if (evidenceCheck.malformed || !evidenceCheck.envelope) {
      violations.push({
        rule: "RFC-IMP-09",
        message: `RFC ${targetId} evidence envelope is malformed (unreadable YAML or non-object content). Re-run: site-kernel run rfc.verification.emit --id ${targetId}, then commit the envelope — or delete the stale envelope file.`,
        fixHint: `re-run rfc.verification.emit --id ${targetId} and commit the envelope, or delete the stale envelope file`,
      });
    } else if (!hasProbes) {
      violations.push({
        rule: "RFC-IMP-09",
        message: `RFC ${targetId} has a committed evidence envelope but no acceptance: list — probes were deleted after emission, which is a criteria change. Either restore the probes and re-run: site-kernel run rfc.verification.emit --id ${targetId}, then commit the envelope — or delete the stale envelope file (rfc.verification.emit skips probe-less RFCs, so re-emit alone cannot clear this).`,
        fixHint: `restore the deleted probes and re-run rfc.verification.emit --id ${targetId}, or delete the stale envelope file`,
      });
    } else {
      const rfcMarkdown = await opts.io.readFile(rfcFilePath);
      const currentFileHash = byteHashHex(rfcMarkdown);
      const currentAcceptanceHash = byteHashHex(
        normalizeProbes(acceptance as AcceptanceProbe[]),
      );
      const env = evidenceCheck.envelope;
      if (!env.rfcFileHash || !env.acceptanceHash) {
        violations.push({
          rule: "RFC-IMP-09",
          message: `RFC ${targetId} evidence envelope lacks hash fields (pre-RFC-0330 format). Re-run: site-kernel run rfc.verification.emit --id ${targetId}, then commit the envelope.`,
          fixHint: `re-run rfc.verification.emit --id ${targetId} and commit the refreshed envelope`,
        });
      } else if (
        env.rfcFileHash !== currentFileHash ||
        env.acceptanceHash !== currentAcceptanceHash
      ) {
        const staleFields = [
          env.rfcFileHash !== currentFileHash ? "rfcFileHash" : "",
          env.acceptanceHash !== currentAcceptanceHash ? "acceptanceHash" : "",
        ]
          .filter(Boolean)
          .join(" + ");
        violations.push({
          rule: "RFC-IMP-09",
          message: `RFC ${targetId} evidence is stale: ${staleFields} mismatch — the RFC file or its acceptance list changed after emission. Re-run: site-kernel run rfc.verification.emit --id ${targetId}, then commit the envelope.`,
          fixHint: `re-run rfc.verification.emit --id ${targetId} after committing the RFC bytes, then commit the refreshed envelope`,
        });
      }
    }
  }

  return { violations, warnings, evidenceRelPath };
}

interface AutoCheckOutcome {
  /** Trimmed unchecked lines whose evidence resolved — flip targets. */
  flippable: string[];
  /** Criterion labels of flippable lines — the criteriaAutoChecked surface. */
  flippedIds: string[];
  /** Unresolvable/absent annotations — STAMP-CHECK-01 payloads. */
  failures: Array<{ criterion: string; annotation: string }>;
  /**
   * Dry-run only: `probe:` annotations that cannot resolve because the
   * envelope would be refreshed first. Not failures — the real run resolves
   * them against the freshly emitted envelope.
   */
  pendingRefresh: string[];
}

/** In-memory auto-check pass over the unchecked criteria of the committed body. */
async function autoCheckCriteria(opts: {
  uncheckedLines: string[];
  envelope: VerificationEvidence | null;
  /** False in dry-run when the envelope would be re-emitted before resolving. */
  probesUsable: boolean;
  workspaceRoot: string;
  io: WorkspaceIO;
}): Promise<AutoCheckOutcome> {
  const outcome: AutoCheckOutcome = {
    flippable: [],
    flippedIds: [],
    failures: [],
    pendingRefresh: [],
  };
  for (const line of opts.uncheckedLines) {
    const label = criterionLabelOf(line);
    const annotation = extractEvidenceAnnotation(line);
    if (!annotation) {
      outcome.failures.push({
        criterion: label,
        annotation: "<no (evidence: ...) annotation>",
      });
      continue;
    }
    if (!opts.probesUsable && annotation.startsWith("probe:")) {
      // Store the trimmed line so the post-flip gate can exclude pending
      // criteria from the residual-unchecked check (they flip post-emit in
      // the real run); labels derive via criterionLabelOf when reported.
      outcome.pendingRefresh.push(line);
      continue;
    }
    if (
      await resolveCriterionEvidence(
        annotation,
        opts.envelope,
        opts.workspaceRoot,
        opts.io,
      )
    ) {
      outcome.flippable.push(line);
      outcome.flippedIds.push(label);
    } else {
      outcome.failures.push({ criterion: label, annotation });
    }
  }
  return outcome;
}

/**
 * Flip `- [ ]` → `- [x]` for the given unchecked criterion lines inside the
 * source's `## Acceptance criteria` section only — fenced code blocks are
 * skipped so a section example inside ``` fences never becomes a flip target
 * (the same guard the section extractors apply), and `## Document readiness`
 * DR-N items are out of scope by construction.
 */
export function flipCriteriaInSource(
  source: string,
  uncheckedTargets: ReadonlySet<string>,
): string {
  const lines = source.split("\n");
  let inFence = false;
  let inSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^## /.test(line)) {
      inSection = /^## Acceptance criteria\s*$/.test(line);
      continue;
    }
    if (
      inSection &&
      /^\s*- \[ \]/.test(line) &&
      uncheckedTargets.has(line.trim())
    ) {
      lines[i] = line.replace(/- \[ \]/, "- [x]");
    }
  }
  return lines.join("\n");
}

// ─── Main handler ────────────────────────────────────────────────────────────

export async function runRfcImplementStamp(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcImplementStampResult>> {
  const io = resolveIo(context.io);
  const { workspaceRoot, logger, outputFormat, dryRun } = context;
  const rfcDirPath = join(workspaceRoot, RFC_DIR);

  // RFC-1321: canonicalize the governance id at parse — every stored surface
  // (result rfcId, post-stamp re-emit flags, metrics ids) carries the
  // canonical uppercase spelling regardless of flag casing. A non-string flag
  // (repeated --id forms an array) degrades to absent rather than crashing.
  const rawId = input.flags["id"];
  const targetId = typeof rawId === "string" ? rawId.toUpperCase() : undefined;
  let implementationCommit = input.flags["implementation-commit"] as
    string | undefined;

  // ── Flag validation ───────────────────────────────────────────────────────
  if (!targetId) {
    throw new Error(
      "rfc.implement.stamp requires --id flag (e.g. --id RFC-0476).",
    );
  }

  const violations: RfcImplementStampViolation[] = [];
  const isDryRun = dryRun || input.flags["dry-run"] === true;
  // RFC-1322: the stamp performs the checkbox flips itself — but only for
  // criteria whose (evidence: ...) annotation resolves — and refreshes a
  // missing/stale envelope in-process before the gates evaluate it.
  // RFC-1483: the --check-criteria repair machinery is the default path —
  // the flag stays an accepted alias for script stability; --no-repair
  // restores fail-fast gating and wins when both are passed.
  const noRepair = input.flags["no-repair"] === true;
  const repairEnabled = !noRepair;
  const repaired: StampRepair[] = [];

  // ── Find the target RFC ───────────────────────────────────────────────────
  const files = await listRfcFiles(rfcDirPath);
  const targetFile = files.find((f) => rfcFileMatchesId(f, targetId));

  if (!targetFile) {
    violations.push({
      rule: "RFC-IMP-01",
      message: `RFC ${targetId} not found in ${RFC_DIR}.`,
    });
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }

  const targetParsed = await readAndParseRfc(rfcDirPath, targetFile);
  if (!targetParsed) {
    violations.push({
      rule: "RFC-IMP-01",
      message: `Could not parse target RFC ${targetId}.`,
    });
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }
  if ("error" in targetParsed) {
    violations.push({
      rule: "RFC-IMP-01",
      message: `Could not parse target RFC ${targetId}: ${targetParsed.error}`,
    });
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }

  const fm = targetParsed.parsed.frontmatter;
  const body = targetParsed.parsed.body;
  const currentStatus = String(fm["status"] ?? "") as RfcStatus;

  // ── RFC-IMP-01: must be in accepted status ────────────────────────────────
  if (currentStatus !== "accepted") {
    violations.push({
      rule: "RFC-IMP-01",
      message: `RFC ${targetId} has status "${currentStatus}" — only "accepted" RFCs can be stamped to "implemented".`,
    });
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }

  // ── RFC-1306: --sync runs the evidence-resync chain before stamping ────────
  // Positioned after the target RFC resolves (so --id is real) and before any
  // criteria/commit/evidence read, so the IMP-06/09 gates see fresh artifacts.
  // The chain is delegated by name through the host's invoke port (the forge
  // CLI provides it); a programmatic host without one fails closed.
  if (input.flags["sync"] === true) {
    if (!context.invoke) {
      violations.push({
        rule: "EVIDENCE-SYNC-01",
        message:
          "--sync requires a host that provides context.invoke — run it through the forge CLI (`pnpm exec forge rfc.implement.stamp --id <id> --sync`), or resync manually.",
      });
      return stampFailResult(violations, isDryRun, outputFormat, logger);
    }
    let syncReport: Awaited<ReturnType<NonNullable<typeof context.invoke>>>;
    try {
      // RFC-1516: --no-evidence-reuse reaches the emit step through the
      // sync chain — probes re-execute even inside the freshness window.
      syncReport = await context.invoke("rfc.evidence.sync", {
        id: targetId,
        ...(input.flags["no-evidence-reuse"] === true
          ? { "no-evidence-reuse": "true" }
          : {}),
      });
    } catch (err) {
      violations.push({
        rule: "EVIDENCE-SYNC-02",
        message: `rfc.evidence.sync threw before stamping: ${err instanceof Error ? err.message : String(err)}. Resolve the failing step and re-run the stamp.`,
      });
      return stampFailResult(violations, isDryRun, outputFormat, logger);
    }
    if (syncReport.exitCode !== 0) {
      violations.push({
        rule: "EVIDENCE-SYNC-02",
        message: `rfc.evidence.sync failed before stamping${syncReport.summary ? `: ${syncReport.summary}` : ""}. Resolve the failing step and re-run the stamp.`,
      });
      return stampFailResult(violations, isDryRun, outputFormat, logger);
    }
    logger.info(
      `[rfc.implement.stamp] --sync: ${syncReport.summary ?? "resync chain completed"}`,
    );
  }

  // ── RFC-IMP-02: criterion checks (V-26/V-27 semantics) ────────────────────
  // Under the default repair pass both branches defer: unchecked lines become
  // flip candidates for the auto-check pass, and checkedWithoutEvidence
  // re-runs on the post-flip body — a flipped line always keeps its
  // annotation. --no-repair restores these blocking branches.
  const criteriaEval = evaluateAcceptanceCriteria(body);
  // RFC-1383: the unchecked violation names the remedy — dropping --no-repair
  // lets the default repair pass auto-verify resolvable criteria in-place.
  // This branch only runs under --no-repair, so the hint can never offer a
  // no-op.
  const criteriaTotal = criteriaEval.totalChecked + criteriaEval.totalUnchecked;
  if (!repairEnabled && criteriaEval.totalUnchecked > 0) {
    violations.push({
      rule: "RFC-IMP-02",
      message: `${criteriaEval.totalUnchecked} acceptance criteria are unchecked. All criteria must be checked before stamping: ${criteriaEval.uncheckedLines.join("; ")}. Re-run without --no-repair to let the default repair pass auto-verify resolvable criteria, or annotate evidence on each criterion and re-run.`,
      fixHint: `re-run without --no-repair (the default repair pass flips criteria whose (evidence: test:<path>|file:<path>|<path>:<line>|probe:AC-N) annotation resolves), or annotate evidence on each listed criterion`,
    });
  }
  if (!repairEnabled && criteriaEval.checkedWithoutEvidence.length > 0) {
    violations.push({
      rule: "RFC-IMP-02",
      message: `${criteriaEval.checkedWithoutEvidence.length} checked criteria lack inline (evidence: ...) annotation: ${criteriaEval.checkedWithoutEvidence.join("; ")}`,
      fixHint: `add an inline (evidence: ...) annotation to each listed checked criterion`,
    });
  }

  // ── RFC-IMP-07: dependsOn dependency gate (RFC-0795) ──────────────────────
  const dependsOn = fm["dependsOn"];
  if (Array.isArray(dependsOn) && dependsOn.length > 0) {
    const statusMap = await loadRfcStatusMap(rfcDirPath);
    for (const depRef of dependsOn) {
      const depId = String(depRef);
      if (!depId) continue;
      const depStatus = statusMap.get(depId);
      if (!depStatus) {
        violations.push({
          rule: "RFC-IMP-07",
          message: `RFC ${targetId} depends on ${depId}, which does not exist in ${RFC_DIR}.`,
        });
      } else if (depStatus !== "implemented") {
        violations.push({
          rule: "RFC-IMP-07",
          message: `RFC ${targetId} depends on ${depId}, which is not implemented (status: ${depStatus}). Implement ${depId} first.`,
        });
      }
    }
  }

  // ── RFC-0756: auto-detect implementation commit when --implementation-commit is omitted ──
  // RFC-1310 STAMP-GOV-01: auto-detect candidates join the provenance scan
  // set — a trailer on any implementation-shaped commit counts.
  const provenanceCandidateShas: string[] = [];
  if (!implementationCommit) {
    const detected = await autoDetectImplementationCommit(
      workspaceRoot,
      targetId,
    );
    if ("sha" in detected) {
      implementationCommit = detected.sha;
      provenanceCandidateShas.push(detected.sha);
    } else if ("none" in detected) {
      violations.push({
        rule: "RFC-IMP-03",
        message: `No commit referencing ${targetId} found in git history. Pass --implementation-commit <SHA> explicitly.`,
        fixHint: `land an implementation commit via ecosystem.commit referencing ${targetId}, then pass --implementation-commit <sha>`,
      });
    } else {
      // Auto-resolve when exactly one candidate looks like an implementation
      // commit — a multi-commit RFC pipeline (audit → plan → implement → docs →
      // review) references the id at every step, but only one step implements.
      provenanceCandidateShas.push(...detected.multiple.map((c) => c.sha));
      const implCandidates = detected.multiple.filter((c) =>
        IMPLEMENTATION_SUBJECT_RE.test(c.message),
      );
      if (implCandidates.length === 1) {
        implementationCommit = implCandidates[0]!.sha;
        logger.info(
          `[rfc.implement.stamp] auto-selected implementation commit ${implCandidates[0]!.sha} (sole implement/feat-prefixed candidate)`,
        );
      } else {
        const candidateList = detected.multiple
          .map(
            (c) =>
              `  ${c.sha} — ${c.message}${IMPLEMENTATION_SUBJECT_RE.test(c.message) ? "  [implementation-shaped]" : ""}`,
          )
          .join("\n");
        // git log lists newest first — the earliest implementation-shaped
        // commit is the most likely canonical pick for a step-wise wave.
        const earliest = implCandidates[implCandidates.length - 1];
        const suggestion = earliest
          ? `\nLikely: ${earliest.sha} (earliest implementation-shaped commit).`
          : "";
        violations.push({
          rule: "RFC-IMP-03",
          message: `Multiple commits reference ${targetId}:\n${candidateList}\nPass --implementation-commit <SHA> to specify which one.${suggestion}`,
          fixHint: `pass --implementation-commit <sha> naming the commit that carries the implementation payload`,
        });
      }
    }
  }

  // ── RFC-IMP-04: RFC file must be clean (no uncommitted edits to the target RFC) ──
  // Only the RFC file being stamped is checked, not the entire working tree.
  // This allows multi-agent workflows where other agents may have uncommitted
  // changes in unrelated files.
  const rfcRelPath = join(RFC_DIR, targetFile);
  const rfcFileClean = await isRfcFileClean(workspaceRoot, rfcRelPath);
  if (!rfcFileClean) {
    violations.push({
      rule: "RFC-IMP-04",
      message: `RFC file ${rfcRelPath} has uncommitted changes or its dirty state could not be verified. Commit the RFC file before stamping.`,
      fixHint: `commit or stash the uncommitted changes to ${rfcRelPath} (or restore a verifiable git surface), then re-run`,
    });
  }

  // ── RFC-IMP-03: implementation commit validation ──────────────────────────
  if (implementationCommit) {
    const reachable = await commitReachableFromHead(
      workspaceRoot,
      implementationCommit,
    );
    if (!reachable) {
      violations.push({
        rule: "RFC-IMP-03",
        message: `Implementation commit ${implementationCommit} is not reachable from HEAD. The commit must be an ancestor of the current HEAD.`,
        fixHint: `pass --implementation-commit <sha> naming an ancestor of HEAD`,
      });
    } else {
      const referencesRfc = await commitReferencesRfc(
        workspaceRoot,
        implementationCommit,
        targetId,
      );
      if (!referencesRfc) {
        violations.push({
          rule: "RFC-IMP-03",
          message: `Implementation commit ${implementationCommit} does not reference ${targetId} in its message or changed files.`,
          fixHint: `pass --implementation-commit <sha> naming a commit that references ${targetId} in its message or changed files`,
        });
      } else {
        // ── RFC-1310 STAMP-GOV-01: commit-time governance provenance ──────
        // A subject mention is not provenance — the implementation commit
        // (or an auto-detected sibling candidate) must carry the X-RFC
        // trailer or an injected CHANGE_SUMMARY item, else the stamp would
        // certify a provenance-broken implementation (DNA-59).
        const scanShas = [
          ...new Set([implementationCommit, ...provenanceCandidateShas]),
        ];
        logger.info(
          `[rfc.implement.stamp] STAMP-GOV-01 scanning ${scanShas.length} commit(s): ${scanShas.join(", ")}`,
        );
        let provenance = false;
        for (const sha of scanShas) {
          if (
            await commitCarriesGovernanceProvenance(
              workspaceRoot,
              sha,
              targetId,
            )
          ) {
            provenance = true;
            break;
          }
        }
        if (!provenance) {
          violations.push({
            rule: "STAMP-GOV-01",
            message: `Implementation commit(s) for ${targetId} carry no governance provenance (no X-RFC: ${targetId} trailer, no injected CHANGE_SUMMARY item) — scanned: ${scanShas.join(", ")}. Retro-fix: hand-edit CHANGE_SUMMARY <item>${targetId}: …</item> entries into the touched files' headers in the worktree, then land a follow-up ecosystem.commit --rfc ${targetId} --message "docs(${targetId.toLowerCase()}): retrofit governance provenance" and re-stamp.`,
            fixHint: `re-commit the implementation via ecosystem.commit so it carries governance provenance (or apply the retro-fix in the message), then pass --implementation-commit <sha>`,
          });
        }
      }
    }
  }

  // ── RFC-IMP-06: probe-bearing RFCs require passing evidence ───────────────
  const acceptance = fm["acceptance"];
  const hasProbes =
    Array.isArray(acceptance) && (acceptance as unknown[]).length > 0;
  const createdAtStr = String(fm["createdAt"] ?? "");
  const requiresEvidence = createdAtStr >= RFC_METADATA_CUTOFF && hasProbes;
  const rfcFilePath = join(rfcDirPath, targetFile);

  let evidenceRelPath: string | undefined;
  // RFC-1330/1333: non-blocking stamp findings (waived RFC-IMP-12: missing report or isolation).
  const stampWarnings: RfcImplementStampViolation[] = [];
  const waiverFlag = input.flags["waive-independent-verification"];
  const waiverReason =
    typeof waiverFlag === "string" && waiverFlag.trim()
      ? waiverFlag.trim()
      : undefined;
  // RFC-1453: operator-only waiver for the outcome gate — agents MUST NOT
  // pass it unless the operator directed it in the current request.
  const outcomeWaiverFlag = input.flags["waive-outcome"];
  const waiveOutcome =
    typeof outcomeWaiverFlag === "string" && outcomeWaiverFlag.trim()
      ? outcomeWaiverFlag.trim()
      : undefined;

  // RFC-1271: the envelope is fetched unconditionally — a committed envelope
  // must also be evaluated when hasProbes is now false, because probe
  // deletion IS a criteria change and would otherwise slip past
  // requiresEvidence entirely (RFC-IMP-08 exempts policy/deprecation kinds).
  // let — the repair pass re-reads the envelope after the emit-if-needed pass.
  let evidenceCheck = await checkExistingEvidence(workspaceRoot, targetId);

  // Default path: the shared evaluator fires pre-lock. --no-repair runs the
  // full gateset here; the default repair pass runs only the
  // envelope-independent subset (RFC-IMP-10/11/12/15) so composite reporting
  // is preserved — the envelope-dependent gates (RFC-IMP-06/09/13/14)
  // evaluate in-lock after the emit-if-needed pass may have refreshed the
  // envelope.
  {
    const gates = await evaluateStampEvidenceGates({
      evidenceCheck,
      requiresEvidence,
      hasProbes,
      targetId,
      rfcFilePath,
      acceptance,
      io,
      frontmatter: fm,
      workspaceRoot,
      waiverReason,
      implementationCommit,
      waiveOutcome,
      gatePhase: repairEnabled ? "independent" : undefined,
    });
    violations.push(...gates.violations);
    stampWarnings.push(...gates.warnings);
    for (const w of gates.warnings) logger.warn(`${w.rule}: ${w.message}`);
    if (gates.evidenceRelPath) evidenceRelPath = gates.evidenceRelPath;
  }

  // ── RFC-IMP-08: minimum-one-probe gate (RFC-0997) ─────────────────────────
  // Post-cutoff architecture/contract/command RFCs must declare at least one
  // acceptance probe. Policy and deprecation kinds are exempt.
  const rfcKind = String(fm["kind"] ?? "");
  const probeGateKinds = new Set(["architecture", "contract", "command"]);
  if (
    createdAtStr >= RFC_PROBE_BINDING_CUTOFF &&
    probeGateKinds.has(rfcKind) &&
    !hasProbes
  ) {
    violations.push({
      rule: "RFC-IMP-08",
      message: `RFC ${targetId} (kind: ${rfcKind}) has no acceptance probes. Post-cutoff architecture/contract/command RFCs require at least one probe (RFC-0997). See RFC-0996 for the authoring standard.`,
    });
  }

  // RFC-1463 composite reporting under the default repair pass: when the
  // run is already doomed pre-lock, the envelope-dependent gates still
  // evaluate on the current state (minus the repairable staleness findings
  // the refresh would fix anyway) so one report names every real blocker
  // instead of surfacing them serially across re-runs.
  if (repairEnabled && violations.length > 0) {
    const gates = await evaluateStampEvidenceGates({
      evidenceCheck,
      requiresEvidence,
      hasProbes,
      targetId,
      rfcFilePath,
      acceptance,
      io,
      frontmatter: fm,
      workspaceRoot,
      waiverReason,
      implementationCommit,
      waiveOutcome,
      gatePhase: "dependent",
      suppressRepairable: true,
    });
    violations.push(...gates.violations);
    stampWarnings.push(...gates.warnings);
    for (const w of gates.warnings) logger.warn(`${w.rule}: ${w.message}`);
    if (gates.evidenceRelPath) evidenceRelPath = gates.evidenceRelPath;
  }

  // If any violations found, return without mutation
  if (violations.length > 0) {
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }

  // ── RFC-IMP-05: acquire RFC-specific exclusive lock ───────────────────────
  // Under the default repair pass the lock must precede the FIRST write —
  // which is the emit-if-needed envelope refresh, not the stamp mutation —
  // so all envelope-independent gates above abort before this point.
  const { acquired, lockPath, held } = await acquireRfcLock(
    workspaceRoot,
    targetId,
    {
      onStale: (info) =>
        logger.warn(
          `broke ${info.reason} stamp lock ${info.path} (pid ${info.pid ?? "?"} on ${info.host ?? "?"})`,
        ),
    },
  );
  if (!acquired) {
    violations.push({
      rule: "RFC-IMP-05",
      message: `A concurrent stamp operation is in progress for ${targetId}. Wait for it to complete and retry.`,
    });
    return stampFailResult(violations, isDryRun, outputFormat, logger);
  }

  try {
    // ── Atomic mutation ──────────────────────────────────────────────────────
    const rfcSource = await io.readFile(rfcFilePath);
    // RFC-1322: the mutation-bound source — under the default repair pass it
    // carries the auto-check flips; under --no-repair it is the committed
    // file text.
    let stampSource = rfcSource;
    let criteriaAutoChecked: string[] | undefined;
    let criteriaPendingRefresh: string[] = [];
    let evidenceWouldRefresh = false;
    let effectiveCriteriaChecked = criteriaEval.totalChecked;

    if (repairEnabled) {
      // Emit-if-needed (RFC-1322 order step 4): a missing, malformed, or
      // hash-stale envelope is refreshed in-process through the same direct
      // runRfcVerificationEmit call the post-stamp re-emit uses — on the
      // committed bytes, so IMP-09 keeps evaluating a real file state. The
      // freshness precheck (RFC-1320) gates this emit exactly as a manual one.
      const needsEmit =
        hasProbes && envelopeNeedsRefresh(evidenceCheck, rfcSource, acceptance);
      evidenceWouldRefresh = needsEmit;
      // RFC-1483: the envelope emit is the first link of the repair chain —
      // computed for dry-run too, executed only on a real run.
      if (needsEmit) {
        repaired.push({
          kind: "envelope-emitted",
          detail: join(
            VERIFICATION_DIR,
            `${targetId.toLowerCase()}.generated.yaml`,
          ),
        });
      }
      if (needsEmit && !isDryRun) {
        let emitOk = false;
        let emitSummary = "";
        try {
          const emitResult = await runRfcVerificationEmit(
            {
              argv: [],
              flags: {
                id: targetId,
                ...(waiveOutcome ? { "waive-outcome": waiveOutcome } : {}),
                ...(input.flags["no-evidence-reuse"] === true
                  ? { "no-evidence-reuse": true }
                  : {}),
              },
            },
            context,
          );
          emitOk = emitResult.exitCode === 0;
          emitSummary = emitResult.summary ?? "";
        } catch (emitErr) {
          violations.push({
            rule: "EVIDENCE-SYNC-02",
            message: `pre-stamp evidence emit for ${targetId} threw: ${emitErr instanceof Error ? emitErr.message : String(emitErr)}. Resolve the failing step and re-run the stamp.`,
            fixHint: `resolve the failing emit step, then re-run the stamp`,
          });
          return stampFailResult(violations, isDryRun, outputFormat, logger);
        }
        if (!emitOk) {
          violations.push({
            rule: "EVIDENCE-SYNC-02",
            message: `pre-stamp evidence emit for ${targetId} failed${emitSummary ? `: ${emitSummary}` : ""}. Resolve the failing step and re-run the stamp.`,
            fixHint: `resolve the failing emit step, then re-run the stamp`,
          });
          // Composite-gate semantics (RFC-1463): the failed emit is not the
          // whole story — evaluate the envelope-dependent gates against the
          // unrefreshed state so the report still names the violations the
          // refresh would have had to satisfy (e.g. RFC-IMP-13 on a missing
          // envelope). The independent subset already ran pre-lock.
          const stale = await evaluateStampEvidenceGates({
            evidenceCheck,
            requiresEvidence,
            hasProbes,
            targetId,
            rfcFilePath,
            acceptance,
            io,
            frontmatter: fm,
            workspaceRoot,
            waiverReason,
            implementationCommit,
            waiveOutcome,
            gatePhase: "dependent",
          });
          violations.push(...stale.violations);
          stampWarnings.push(...stale.warnings);
          for (const w of stale.warnings)
            logger.warn(`${w.rule}: ${w.message}`);
          return stampFailResult(violations, isDryRun, outputFormat, logger);
        }
        logger.info(
          `[rfc.implement.stamp] repair: refreshed stale/missing envelope`,
        );
        evidenceCheck = await checkExistingEvidence(workspaceRoot, targetId);
      }

      // Auto-check pass (RFC-1322 order step 5, in-memory): each unchecked
      // criterion resolves its (evidence: ...) annotation; unresolvable ones
      // abort before any RFC mutation. In dry-run with a pending refresh the
      // probe: annotations are not yet resolvable — pending, not failures.
      const auto = await autoCheckCriteria({
        uncheckedLines: criteriaEval.uncheckedLines,
        envelope: evidenceCheck.envelope,
        probesUsable: !(isDryRun && needsEmit),
        workspaceRoot,
        io,
      });
      criteriaAutoChecked = auto.flippedIds;
      criteriaPendingRefresh = auto.pendingRefresh.map(criterionLabelOf);
      if (auto.failures.length > 0) {
        violations.push({
          rule: "STAMP-CHECK-01",
          message:
            `${auto.failures.length} unchecked acceptance criteria lack resolvable (evidence: ...) annotations — ` +
            `supply a resolvable reference (test:<path>, file:<path>, <path>:<line>, or probe:AC-N bound to a passing envelope probe): ` +
            auto.failures
              .map((f) => `${f.criterion} [${f.annotation}]`)
              .join("; "),
          fixHint: `annotate each listed criterion with a resolvable evidence reference — test:<path>, file:<path>, <path>:<line>, or probe:AC-N bound to a passing envelope probe`,
        });
      }

      if (auto.flippable.length > 0) {
        stampSource = flipCriteriaInSource(rfcSource, new Set(auto.flippable));
        repaired.push({
          kind: "criteria-checked",
          detail: auto.flippedIds.join(","),
        });
      }

      // Post-flip criteria gates on the mutation-bound bytes (step 6): a
      // still-unchecked line means the flip failed to land — fail closed
      // rather than write a partially checked document; checked lines must
      // keep their annotation (a flipped line always does). Dry-run pending
      // criteria (probe: awaiting the skipped emit) are excluded — the real
      // run resolves them against the refreshed envelope.
      const pendingSet = new Set(auto.pendingRefresh);
      const postFlipEval = evaluateAcceptanceCriteria(stampSource);
      const residualUnchecked = postFlipEval.uncheckedLines.filter(
        (l) => !pendingSet.has(l),
      );
      if (residualUnchecked.length > 0) {
        violations.push({
          rule: "RFC-IMP-02",
          message: `${residualUnchecked.length} acceptance criteria remain unchecked after the repair pass: ${residualUnchecked.join("; ")}`,
          fixHint: `the repair pass could not flip these criteria — annotate a resolvable evidence reference on each and re-run`,
        });
      }
      if (postFlipEval.checkedWithoutEvidence.length > 0) {
        violations.push({
          rule: "RFC-IMP-02",
          message: `${postFlipEval.checkedWithoutEvidence.length} checked criteria lack inline (evidence: ...) annotation: ${postFlipEval.checkedWithoutEvidence.join("; ")}`,
          fixHint: `add an inline (evidence: ...) annotation to each listed checked criterion`,
        });
      }
      effectiveCriteriaChecked = postFlipEval.totalChecked;

      // Envelope-dependent gates (RFC-IMP-06/09/13/14) against the (possibly
      // just-refreshed) envelope — skipped in dry-run when a refresh would
      // run, since committed-bytes verdicts are not predictive of the
      // post-emit state the real stamp evaluates. The independent subset
      // already reported pre-lock.
      if (!(isDryRun && needsEmit)) {
        const gates = await evaluateStampEvidenceGates({
          evidenceCheck,
          requiresEvidence,
          hasProbes,
          targetId,
          rfcFilePath,
          acceptance,
          io,
          frontmatter: fm,
          workspaceRoot,
          waiverReason,
          implementationCommit,
          waiveOutcome,
          gatePhase: "dependent",
        });
        violations.push(...gates.violations);
        stampWarnings.push(...gates.warnings);
        for (const w of gates.warnings) logger.warn(`${w.rule}: ${w.message}`);
        if (gates.evidenceRelPath) evidenceRelPath = gates.evidenceRelPath;
      }

      if (violations.length > 0) {
        return stampFailResult(violations, isDryRun, outputFormat, logger);
      }
    }

    const today = toIsoDate(new Date());
    const stampedAt = new Date().toISOString();
    const mutatedSource = mutateFrontmatter(
      stampSource,
      "implemented",
      today,
      today,
    );

    if (isDryRun) {
      if (outputFormat === "pretty") {
        logger.success(`[dry-run] ${targetId} would be stamped as implemented`);
        logger.info(`  implementation commit: ${implementationCommit}`);
        logger.info(
          `  criteria checked: ${effectiveCriteriaChecked} of ${criteriaTotal}`,
        );
        if (criteriaAutoChecked && criteriaAutoChecked.length > 0) {
          logger.info(
            `  criteria auto-checked: ${criteriaAutoChecked.join(", ")}`,
          );
        }
        if (criteriaPendingRefresh.length > 0) {
          logger.info(
            `  criteria pending envelope refresh: ${criteriaPendingRefresh.join(", ")}`,
          );
        }
        if (evidenceWouldRefresh) {
          logger.info(
            `  evidence envelope would be refreshed (missing or stale)`,
          );
        }
        if (evidenceRelPath) {
          logger.info(`  evidence: ${evidenceRelPath}`);
        }
      }
      return {
        data: {
          command: "rfc.implement.stamp",
          status: "pass",
          ...(stampWarnings.length > 0 ? { warnings: stampWarnings } : {}),
          data: {
            rfcId: targetId,
            implementationCommit: implementationCommit!,
            stampedAt,
            criteriaChecked: effectiveCriteriaChecked,
            criteriaTotal,
            dryRun: true,
            ...(repairEnabled
              ? {
                  criteriaAutoChecked: criteriaAutoChecked ?? [],
                  criteriaPendingRefresh,
                  evidenceWouldRefresh,
                }
              : {}),
            ...(repaired.length > 0 ? { repaired } : {}),
            ...(evidenceRelPath ? { evidencePath: evidenceRelPath } : {}),
          },
          violations: [],
        },
        exitCode: 0,
        summary: `rfc.implement.stamp: dry-run — ${targetId} would be stamped`,
      };
    }

    // Write the mutated RFC file atomically — under the repair pass this
    // single write carries the checkbox flips AND the frontmatter mutation.
    await writeFileAtomic(rfcFilePath, mutatedSource);

    // ── RFC-1053: Generate per-RFC metrics (non-fatal, guarded by !isDryRun) ─
    let metricsPath: string | undefined;
    if (!isDryRun) {
      try {
        metricsPath = await generateRfcMetrics(workspaceRoot, targetId, logger);
      } catch (metricsErr) {
        logger.warn(
          `[metrics] Failed to generate metrics for ${targetId}: ${(metricsErr as Error).message}`,
        );
      }
    }

    // ── RFC-1271: post-stamp evidence re-emit ────────────────────────────────
    // The frontmatter mutation above changes the bytes RFC-IMP-09 binds via
    // rfcFileHash — without re-emission every successful stamp manufactures a
    // stale envelope. Re-emit inside the stamp for probe-bearing RFCs so the
    // committed envelope describes the implemented-state file. Non-fatal:
    // the mutation is already written; a failed re-emit leaves a stale
    // envelope the operator re-emits manually.
    let evidenceReEmitted = false;
    if (hasProbes) {
      try {
        const emitResult = await runRfcVerificationEmit(
          {
            argv: [],
            flags: {
              id: targetId,
              ...(waiveOutcome ? { "waive-outcome": waiveOutcome } : {}),
              ...(input.flags["no-evidence-reuse"] === true
                ? { "no-evidence-reuse": true }
                : {}),
            },
          },
          context,
        );
        evidenceReEmitted = emitResult.exitCode === 0;
        if (evidenceReEmitted) {
          evidenceRelPath = join(
            VERIFICATION_DIR,
            `${targetId.toLowerCase()}.generated.yaml`,
          );
        } else {
          logger.warn(
            `[evidence] post-stamp re-emit failed for ${targetId} — re-run: site-kernel run rfc.verification.emit --id ${targetId}`,
          );
        }
      } catch (emitErr) {
        logger.warn(
          `[evidence] post-stamp re-emit failed for ${targetId}: ${(emitErr as Error).message}`,
        );
      }
    }

    if (outputFormat === "pretty") {
      logger.success(`${targetId} stamped as implemented`);
      logger.info(`  implementation commit: ${implementationCommit}`);
      logger.info(
        `  criteria checked: ${effectiveCriteriaChecked} of ${criteriaTotal}`,
      );
      if (criteriaAutoChecked && criteriaAutoChecked.length > 0) {
        logger.info(
          `  criteria auto-checked: ${criteriaAutoChecked.join(", ")}`,
        );
      }
      if (evidenceRelPath) {
        logger.info(`  evidence: ${evidenceRelPath}`);
      }
      logger.info(`  stamped at: ${stampedAt}`);
    }

    return {
      data: {
        command: "rfc.implement.stamp",
        status: "pass",
        ...(stampWarnings.length > 0 ? { warnings: stampWarnings } : {}),
        data: {
          rfcId: targetId,
          implementationCommit: implementationCommit!,
          stampedAt,
          criteriaChecked: effectiveCriteriaChecked,
          criteriaTotal,
          ...(repairEnabled
            ? { criteriaAutoChecked: criteriaAutoChecked ?? [] }
            : {}),
          ...(repaired.length > 0 ? { repaired } : {}),
          ...(evidenceRelPath ? { evidencePath: evidenceRelPath } : {}),
          ...(hasProbes ? { evidenceReEmitted } : {}),
          ...(metricsPath ? { metricsPath } : {}),
        },
        violations: [],
      },
      exitCode: 0,
      summary: `rfc.implement.stamp: ${targetId} stamped as implemented`,
      nextSteps: [
        {
          action: `Commit the stamp: pnpm exec forge run ecosystem.commit`,
          kind: "optional",
        },
      ],
    };
  } finally {
    await releaseRfcLock(lockPath, held);
  }
}

function stampFailResult(
  violations: RfcImplementStampViolation[],
  isDryRun: boolean,
  outputFormat: string,
  logger: { warn: (msg: string) => void; info: (msg: string) => void },
): ForgeCommandResult<RfcImplementStampResult> {
  const prefix = isDryRun ? "[dry-run] " : "";
  // RFC-1483: the printed list IS the ordered remediation checklist —
  // prerequisite-rule violations sort by PREREQUISITE_ORDER; unlisted rules
  // keep their original relative order after the listed ones.
  const ordered = [...violations].sort((a, b) => {
    const ai = PREREQUISITE_ORDER.indexOf(a.rule);
    const bi = PREREQUISITE_ORDER.indexOf(b.rule);
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
  if (outputFormat === "pretty") {
    for (const v of ordered) {
      logger.warn(
        `${prefix}${v.rule}: ${v.message}${v.fixHint ? `\n  fix: ${v.fixHint}` : ""}`,
      );
    }
  }
  return {
    data: {
      command: "rfc.implement.stamp",
      status: "fail",
      violations: ordered,
    },
    exitCode: 1,
    summary: `${prefix}rfc.implement.stamp: ${ordered.length} violation${ordered.length === 1 ? "" : "s"}`,
  };
}
