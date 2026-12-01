/*
<MODULE_CONTRACT>
<purpose>Maintains packages/os/site-kernel/src/rfc/handlers/index-graph.ts as an authored site-kernel authored module so agents can evolve it without rediscovering local boundaries.</purpose>
<non-goals>
  <item>Do not introduce app-specific runtime composition or deployment behavior into this reusable package source file.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0303: extracted index and graph handlers from handlers.ts into handlers/index-graph.ts.</item>
  <item>RFC-1097: step 6 — compass.migrate codemod run

Mechanical v1 to v2 header migration across the workspace: 942 files rewritten — CHANGE_SUMMARY windows collapsed into history, forbidden v1 blocks stripped, KEY_DECISIONS seeded from @ai-invariant comments (5 files) or TODO placeholders (103 files), blocks reordered to canonical order.</item>
  <item>RFC-1097: sweep — werkstatt-engine clean

Sweep batch 4: 73 Compass headers on headerless engine files (certification, component-runtime, isolation, evolution, testing), real KEY_DECISIONS on 75 files (kernel, cache, dht, swim, gitmesh, runtime), ~80 purpose expansions (CONTRACT-02/PURPOSE-02), non-goals on 13 CONTRACT-03 files, CS-07 history literal fix repo-wide (253 files). Policy: .template.ts/.template.astro excludedPaths. werkstatt-engine now 0 diagnostics.</item>
  <item>RFC-1364: robust rfc index generation — bounded retry, RFC-IDX-04, atomic writes</item>
  <item>RFC-1596: V-56 moves declaration on workshop-tooling RFCs

loopMetrics vocabulary in forge.yaml (7 site-loop metrics), V-56 validator rule (subject = loopMetrics declared + createdAt >= adoption + tooling kind + no app/outcome-surface impact; missing moves / undeclared id / none-without-reason / missing baseline+target all error; terminal-status immunity for removed ids), moves.metric copied into rfc.index.generate entries, commented moves block in the RFC template, moves on RFC-1596 itself, and skill guidance in fo-idea-create-rfc (baseline read from the metric's source) + fo-idea-audit (flag a target restating the deliverable).</item>
</CHANGE_SUMMARY>
*/

import { ambientIo as fs } from "../../../src/utils/io.ts";
import path from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";

import { listRfcFiles, readAndParseRfc, rfcFileMatchesId } from "../frontmatter-io.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { writeFileAtomic } from "../../../src/utils/fs-atomic.ts";
import type {
  RfcStatus,
  RfcKind,
  RfcIndexEntry,
  RfcIndexResult,
  RfcIndexFailure,
  RfcGraphResult,
} from "../types.ts";
import { RFC_DIR } from "../types.ts";
import { toIsoDate } from "./shared.ts";

// RFC-1364: injected reader seam — tests simulate a partial file that parses
// only on a later read; no real concurrency in tests.
let parseRfcImpl: typeof readAndParseRfc = readAndParseRfc;
export function __setParseRfcImplForTests(impl: typeof readAndParseRfc | undefined): void {
  parseRfcImpl = impl ?? readAndParseRfc;
}

const INDEX_PARSE_READS = 3;
const INDEX_RETRY_DELAY_MS = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runRfcIndexGenerate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcIndexResult | RfcIndexFailure>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const files = await listRfcFiles(rfcDirPath);
  const entries: RfcIndexEntry[] = [];
  const parseFailures: RfcIndexFailure["violations"] = [];
  for (const fileName of files) {
    // RFC-1364: retry a file that fails to parse — a concurrent writer may
    // still be mid-rename. Up to 3 reads, 100 ms apart.
    let result = await parseRfcImpl(rfcDirPath, fileName);
    for (let attempt = 1; attempt < INDEX_PARSE_READS && result && "error" in result; attempt++) {
      await sleep(INDEX_RETRY_DELAY_MS);
      result = await parseRfcImpl(rfcDirPath, fileName);
    }
    if (!result) {
      parseFailures.push({
        rule: "RFC-IDX-04",
        // Reported paths are repo-relative — forward slashes on all platforms.
        file: `${RFC_DIR}/${fileName}`,
        message: "file not readable",
      });
      continue;
    }
    if ("error" in result) {
      parseFailures.push({
        rule: "RFC-IDX-04",
        file: `${RFC_DIR}/${fileName}`,
        message: result.error,
      });
      continue;
    }
    const fm = result.parsed.frontmatter;
    const arr = (k: string): string[] =>
      Array.isArray(fm[k]) ? (fm[k] as unknown[]).map(String) : [];
    // RFC-1596: surface the declared loop metric so the index can count
    // tooling RFCs per metric and the share of `none`.
    const moves = fm["moves"];
    const movesMetric =
      moves !== null &&
      typeof moves === "object" &&
      !Array.isArray(moves) &&
      typeof (moves as Record<string, unknown>)["metric"] === "string"
        ? String((moves as Record<string, unknown>)["metric"])
        : undefined;
    entries.push({
      id: String(fm["id"] ?? ""),
      title: String(fm["title"] ?? ""),
      status: String(fm["status"] ?? "") as RfcStatus,
      kind: String(fm["kind"] ?? "") as RfcKind,
      createdAt: String(fm["createdAt"] ?? ""),
      implementedAt: String(fm["implementedAt"] ?? ""),
      closedAt: String(fm["closedAt"] ?? ""),
      supersedes: arr("supersedes"),
      supersededBy: String(fm["supersededBy"] ?? ""),
      amends: arr("amends"),
      amendedBy: arr("amendedBy"),
      related: arr("related"),
      ...(movesMetric !== undefined ? { movesMetric } : {}),
      file: `${RFC_DIR}/${fileName}`,
    });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));

  // RFC-1364: a persistent parse failure fails the run without writing —
  // a partial index built over unreadable sources is worse than a stale one.
  if (parseFailures.length > 0) {
    const failure: RfcIndexFailure = {
      command: "rfc.index.generate",
      status: "fail",
      violations: parseFailures,
    };
    if (outputFormat === "pretty") {
      for (const v of parseFailures) {
        logger.error(`RFC-IDX-04: ${v.file}: ${v.message}`);
      }
      logger.error(
        `${parseFailures.length} RFC file(s) unparseable after ${INDEX_PARSE_READS} reads — index not written.`,
      );
    }
    return {
      data: failure,
      exitCode: 1,
      summary: `${parseFailures.length} unparseable RFC file(s) after ${INDEX_PARSE_READS} reads — index not written`,
    };
  }

  let written: string | undefined;
  if (input.flags["write"] === true) {
    const outRel = `${RFC_DIR}/index.yaml`;
    const payload = {
      command: "rfc.index.generate",
      generatedAt: toIsoDate(new Date()),
      count: entries.length,
      entries,
    };
    await writeFileAtomic(path.join(workspaceRoot, outRel), `${yamlStringify(payload)}`);
    written = outRel;
  }

  if (outputFormat === "pretty") {
    logger.section(`RFC index (${entries.length} RFC(s))`);
    if (written) logger.success(`Wrote ${written}`);
    else logger.info("Use --json for the index, or --write to persist docs/rfcs/index.yaml.");
  }

  return {
    data: { command: "rfc.index.generate", status: "ok", count: entries.length, entries, written },
    summary: written
      ? `Wrote ${written} (${entries.length} RFCs)`
      : `Indexed ${entries.length} RFC(s)`,
  };
}

export async function runRfcGraph(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcGraphResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const targetId = input.flags["id"] as string | undefined;
  if (!targetId) {
    throw new Error("rfc.graph requires an RFC id, e.g. site-kernel run rfc.graph --id RFC-0152");
  }

  const files = await listRfcFiles(rfcDirPath);
  const fileName = files.find((f) => rfcFileMatchesId(f, targetId));
  if (!fileName) {
    throw new Error(`No RFC file found for id ${targetId} in ${RFC_DIR}/`);
  }
  const result = await readAndParseRfc(rfcDirPath, fileName);
  if (!result || "error" in result) {
    throw new Error(`Could not parse RFC ${targetId}: ${result?.error ?? "file not found"}`);
  }
  const fm = result.parsed.frontmatter;
  const arr = (k: string): string[] =>
    Array.isArray(fm[k]) ? (fm[k] as unknown[]).map(String) : [];

  const data: RfcGraphResult = {
    command: "rfc.graph",
    status: "ok",
    id: targetId,
    supersedes: arr("supersedes"),
    supersededBy: String(fm["supersededBy"] ?? ""),
    amends: arr("amends"),
    amendedBy: arr("amendedBy"),
    related: arr("related"),
  };

  if (outputFormat === "pretty") {
    logger.section(`${targetId} relationships`);
    logger.info(`supersedes:   ${data.supersedes.join(", ") || "—"}`);
    logger.info(`supersededBy: ${data.supersededBy || "—"}`);
    logger.info(`amends:       ${data.amends.join(", ") || "—"}`);
    logger.info(`amendedBy:    ${data.amendedBy.join(", ") || "—"}`);
    logger.info(`related:      ${data.related.join(", ") || "—"}`);
  }

  return {
    data,
    summary: `${targetId}: ${data.supersedes.length} supersedes, ${data.amends.length} amends, ${data.related.length} related`,
  };
}

export async function runRfcIndexValidate(
  _input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<
  ForgeCommandResult<{
    command: string;
    status: string;
    violations: { rule: string; message: string }[];
  }>
> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);
  const indexPath = path.join(rfcDirPath, "index.yaml");

  const violations: { rule: string; message: string }[] = [];

  // RFC-IDX-01: missing index file
  let indexContent: string;
  try {
    indexContent = await fs.readFile(indexPath);
  } catch {
    violations.push({
      rule: "RFC-IDX-01",
      message:
        "docs/rfcs/index.yaml not found. Run `pnpm exec forge rfc.index.generate --write` to generate it.",
    });
    const result = { command: "rfc.index.validate", status: "fail", violations };
    if (outputFormat === "pretty") {
      logger.error("RFC-IDX-01: docs/rfcs/index.yaml not found.");
    }
    return {
      data: result,
      exitCode: 1,
      summary: "1 error found",
    };
  }

  // RFC-IDX-02: unparseable YAML
  let parsed: { entries?: unknown[] } | null;
  try {
    parsed = yamlParse(indexContent) as { entries?: unknown[] } | null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    violations.push({
      rule: "RFC-IDX-02",
      message: `Failed to parse docs/rfcs/index.yaml: ${msg}`,
    });
    const result = { command: "rfc.index.validate", status: "fail", violations };
    if (outputFormat === "pretty") {
      logger.error(`RFC-IDX-02: Failed to parse index.yaml: ${msg}`);
    }
    return {
      data: result,
      exitCode: 1,
      summary: "1 error found",
    };
  }

  // RFC-IDX-03: count mismatch
  const indexCount = Array.isArray(parsed?.entries) ? parsed!.entries!.length : 0;
  const allFiles = await listRfcFiles(rfcDirPath);
  const fileCount = allFiles.length;

  if (indexCount !== fileCount) {
    violations.push({
      rule: "RFC-IDX-03",
      message: `Index entry count (${indexCount}) does not match RFC file count (${fileCount}). Run \`pnpm exec forge rfc.index.generate --write\` to refresh.`,
    });
  }

  const hasErrors = violations.length > 0;
  const resultStatus = hasErrors ? "fail" : "pass";
  const result = { command: "rfc.index.validate", status: resultStatus, violations };

  if (outputFormat === "pretty") {
    if (hasErrors) {
      for (const v of violations) {
        logger.error(`[${v.rule}] ${v.message}`);
      }
      logger.error(`${violations.length} error${violations.length === 1 ? "" : "s"} found`);
    } else {
      logger.success(`Index valid — ${indexCount} entries match ${fileCount} RFC files.`);
    }
  }

  return {
    data: result,
    exitCode: hasErrors ? 1 : 0,
    summary: hasErrors
      ? `${violations.length} error${violations.length === 1 ? "" : "s"} found`
      : `Index valid — ${indexCount} entries match ${fileCount} RFC files`,
  };
}
