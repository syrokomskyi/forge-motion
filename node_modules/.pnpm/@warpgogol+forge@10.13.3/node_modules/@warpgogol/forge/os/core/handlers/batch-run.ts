/*
<MODULE_CONTRACT>
<purpose>
forge.batch.run — execute a manifest of forge commands sequentially in one
process boot (the registry, plugins and module graph load once), aggregating
per-entry results. Successor of the werkstatt kernel's `run --batch`: entries
are `{ run: "<command> [args…]" }` or `{ argv: ["<command>", …] }`, either as
a top-level YAML/JSON list or under `commands:`.
</purpose>
<non-goals>
  <item>No parallelism — entries run strictly in order, one context each.</item>
  <item>No nesting — a batch entry cannot itself be forge.batch.run.</item>
</non-goals>
</MODULE_CONTRACT>
*/
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse as yamlParse } from "yaml";
import { resolveCliFlags } from "../../../src/cli-flags.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";

export interface BatchEntryResult {
  run: string;
  status: "pass" | "fail" | "error";
  exitCode: number;
  summary?: string;
}

export interface BatchRunData {
  manifest: string;
  results: BatchEntryResult[];
  passed: number;
  failed: number;
  stoppedEarly: boolean;
}

/** Split a `run:` string into argv tokens, honoring single/double quotes. */
export function tokenizeRun(run: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of run) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has || current.length > 0) tokens.push(current);
      current = "";
      has = false;
      continue;
    }
    current += ch;
    has = true;
  }
  if (quote)
    throw new Error(`unterminated ${quote} quote in batch entry: ${run}`);
  if (has || current.length > 0) tokens.push(current);
  return tokens;
}

/** Normalize a manifest document into per-entry argv lists. */
export function parseBatchManifest(doc: unknown): string[][] {
  const list = Array.isArray(doc)
    ? doc
    : doc !== null &&
        typeof doc === "object" &&
        Array.isArray((doc as { commands?: unknown }).commands)
      ? (doc as { commands: unknown[] }).commands
      : null;
  if (list === null) {
    throw new Error(
      "batch manifest must be a list of entries (or an object with `commands:`)",
    );
  }
  return list.map((entry, index) => {
    if (typeof entry === "string") return tokenizeRun(entry);
    const e = (entry ?? {}) as { run?: unknown; argv?: unknown };
    if (typeof e.run === "string") return tokenizeRun(e.run);
    if (Array.isArray(e.argv) && e.argv.every((a) => typeof a === "string")) {
      return [...(e.argv as string[])];
    }
    throw new Error(
      `batch entry #${index + 1} needs \`run: "<command> …"\` or \`argv: [...]\``,
    );
  });
}

function stripForge(tokens: string[]): string[] {
  // Tolerate entries written as shell lines: `pnpm exec forge x`, `forge x`.
  let t = tokens;
  if (t[0] === "pnpm" && t[1] === "exec") t = t.slice(2);
  if (t[0] === "forge") t = t.slice(1);
  return t;
}

export async function runBatch(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BatchRunData>> {
  const manifestFlag = input.flags["manifest"];
  if (typeof manifestFlag !== "string" || manifestFlag.length === 0) {
    return {
      exitCode: 1,
      summary: "[forge.batch.run] --manifest <path> is required",
      nextSteps: [
        {
          action: "Pass --manifest <path to a YAML/JSON list of commands>",
          kind: "required",
        },
      ],
    };
  }
  const registry = context.commandRegistry;
  if (!registry) {
    return {
      exitCode: 1,
      summary:
        "[forge.batch.run] no command registry in this host — run it through the forge CLI",
      nextSteps: [
        { action: "Run `forge batch.run --manifest <path>`", kind: "required" },
      ],
    };
  }
  const manifestPath = resolve(context.workspaceRoot, manifestFlag);
  let entries: string[][];
  try {
    entries = parseBatchManifest(
      yamlParse(await readFile(manifestPath, "utf8")),
    );
  } catch (error) {
    return {
      exitCode: 1,
      summary: `[forge.batch.run] ${manifestFlag}: ${(error as Error).message}`,
      nextSteps: [
        { action: "Fix the batch manifest and re-run", kind: "required" },
      ],
    };
  }
  const stopOnFail = input.flags["stop-on-fail"] === true;
  const results: BatchEntryResult[] = [];
  let stoppedEarly = false;
  for (const raw of entries) {
    const tokens = stripForge(raw);
    const [name, ...rest] = tokens;
    const run = tokens.join(" ");
    const command =
      name === undefined
        ? undefined
        : (registry.getCommand(name) ?? registry.getCommand(`forge.${name}`));
    if (!command || command.name === "forge.batch.run") {
      results.push({
        run,
        status: "error",
        exitCode: 1,
        summary: command
          ? "batch entries cannot nest forge.batch.run"
          : `unknown command: ${name ?? "<empty>"}`,
      });
    } else {
      const { flags, diagnostics } = resolveCliFlags(rest, command);
      const errors = diagnostics.filter((d) => d.severity === "error");
      if (errors.length > 0) {
        results.push({
          run,
          status: "error",
          exitCode: 1,
          summary: errors.map((d) => `${d.ruleId} · ${d.message}`).join("; "),
        });
      } else {
        try {
          const result = (await command.execute(
            { argv: rest, flags },
            { ...context, dryRun: context.dryRun || flags["dry-run"] === true },
          )) as ForgeCommandResult | void;
          const exitCode = result?.exitCode ?? 0;
          results.push({
            run,
            status: exitCode === 0 ? "pass" : "fail",
            exitCode,
            ...(result?.summary ? { summary: result.summary } : {}),
          });
        } catch (error) {
          results.push({
            run,
            status: "error",
            exitCode: 1,
            summary: (error as Error).message,
          });
        }
      }
    }
    const last = results[results.length - 1]!;
    if (context.outputFormat !== "json") {
      context.logger.info(
        `[${results.length}/${entries.length}] ${last.status} — ${run}`,
      );
    }
    if (stopOnFail && last.status !== "pass") {
      stoppedEarly = results.length < entries.length;
      break;
    }
  }
  const failed = results.filter((r) => r.status !== "pass").length;
  const passed = results.length - failed;
  return {
    exitCode: failed > 0 ? 1 : 0,
    summary: `[forge.batch.run] ${passed}/${entries.length} passed${stoppedEarly ? " (stopped on first failure)" : ""}`,
    data: { manifest: manifestFlag, results, passed, failed, stoppedEarly },
    ...(failed > 0
      ? {
          nextSteps: [
            {
              action:
                "Fix the failing entries listed in data.results and re-run the batch",
              kind: "required" as const,
            },
          ],
        }
      : {}),
  };
}
