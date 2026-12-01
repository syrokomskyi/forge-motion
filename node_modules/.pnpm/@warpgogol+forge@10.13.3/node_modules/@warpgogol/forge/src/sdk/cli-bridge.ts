/*
<MODULE_CONTRACT>
<purpose>
Plugin-CLI bridge (Werkstatt RFC-1648) — consumer plugins discovered from the
workspace forge.yaml `plugins:` entries load through the standard SDK loader and
their commands adapt into the CLI registry as first-class commands. One species:
npm-published and project-local plugins take the identical path. A plugin failing
any load phase is entirely absent — partial activation impossible — and the load
failure surfaces as a loud CLI diagnostic, never silent absence.
</purpose>
<non-goals><item>No compile cache — plugins ship compiled dist per RFC-1648.</item></non-goals>
<CHANGE_SUMMARY><item>WP-5/WP-6: initial bridge.</item><item>Plugin commands carry their declarative metadata (flags, reads/writes, envInputs, rules, coverage) into the registry.</item><item>RFC-1656: invocation-local write tracking surfaces filesModified for kernel pipeline parity.</item></CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { parse as parseYaml } from "yaml";

import type {
  ForgeCommandDefinition,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../types.ts";
import { loadPlugin, type LoadedPlugin } from "./loader.ts";
import { resolveGitCommonDir, type ContextHostServices } from "./context.ts";
import type { CommandModule, PluginContext, WorkspaceIOPort } from "./types.ts";

/** Read consumer plugin entries from forge.yaml — absent section means no plugins. */
export function discoverPluginEntries(workspaceRoot: string): string[] {
  const configPath = join(workspaceRoot, "forge.yaml");
  if (!existsSync(configPath)) return [];
  try {
    const config = parseYaml(readFileSync(configPath, "utf8")) as {
      plugins?: unknown;
    };
    if (!config.plugins) return [];
    if (Array.isArray(config.plugins))
      return config.plugins.filter((p): p is string => typeof p === "string");
    if (typeof config.plugins === "object") return Object.keys(config.plugins);
    return [];
  } catch {
    return [];
  }
}

/**
 * The declarative metadata a plugin command carries, in the registry's shape.
 * Only declared fields are copied — an undeclared `flags` keeps the lenient
 * legacy parse, a declared one makes the CLI refuse unknown flags.
 */
export function pluginMetadata(
  cmd: CommandModule,
): Partial<ForgeCommandDefinition> {
  const out: Partial<ForgeCommandDefinition> = {};
  if (cmd.flags) out.flags = cmd.flags;
  if (cmd.reads) out.reads = cmd.reads;
  if (cmd.writes) out.writes = cmd.writes;
  if (cmd.generates) out.generates = cmd.generates;
  if (cmd.mutatesState !== undefined) out.mutatesState = cmd.mutatesState;
  if (cmd.requiresNetwork !== undefined)
    out.requiresNetwork = cmd.requiresNetwork;
  if (cmd.envInputs) out.envInputs = cmd.envInputs;
  if (cmd.contract) out.contract = cmd.contract;
  if (cmd.rules) out.rules = cmd.rules;
  if (cmd.coverage) out.coverage = cmd.coverage;
  if (cmd.coverageNote) out.coverageNote = cmd.coverageNote;
  if (cmd.timeoutMs !== undefined) out.timeoutMs = cmd.timeoutMs;
  if (cmd.longRunning !== undefined) out.longRunning = cmd.longRunning;
  return out;
}

type FileSpacePort = WorkspaceIOPort;

function trackFileSpaceWrites(
  port: FileSpacePort,
  root: string,
  record: (absolutePath: string) => void,
): FileSpacePort {
  const absolute = (p: string) => resolve(root, p);
  return {
    ...port,
    async writeFile(p, content) {
      await port.writeFile(p, content);
      record(absolute(p));
    },
    async writeFileBytes(p, content) {
      await port.writeFileBytes(p, content);
      record(absolute(p));
    },
    async symlink(target, linkPath) {
      await port.symlink(target, linkPath);
      record(absolute(linkPath));
    },
    async unlink(p) {
      await port.unlink(p);
      record(absolute(p));
    },
    async rename(from, to) {
      await port.rename(from, to);
      record(absolute(to));
    },
    async rm(p, opts) {
      await port.rm(p, opts);
      record(absolute(p));
    },
    async mkdir(p) {
      await port.mkdir(p);
      record(absolute(p));
    },
  };
}

/* RFC-0326 parity for plugin execution: the command receives an invocation-local
   context whose filesystem ports journal successful mutations. Concurrent
   sibling invocations therefore keep separate filesModified sets even though
   plugin activation itself happens once per CLI process. */
async function createWriteTrackedContext(
  ctx: PluginContext,
  writes: Set<string>,
): Promise<PluginContext> {
  const workspaceRoot = ctx.paths.root();
  const common = await resolveGitCommonDir(workspaceRoot);
  const primaryRoot = common === null ? workspaceRoot : dirname(common);
  const cacheRoot = resolve(workspaceRoot, "..", "systems-cache");
  const record = (absolutePath: string) => writes.add(absolutePath);
  return {
    ...ctx,
    workspace: trackFileSpaceWrites(ctx.workspace, workspaceRoot, record),
    primaryState: trackFileSpaceWrites(ctx.primaryState, primaryRoot, record),
    cacheClone: trackFileSpaceWrites(ctx.cacheClone, cacheRoot, record),
  };
}

function filesModifiedReport(
  writes: Set<string>,
  workspaceRoot: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const absolutePath of writes) {
    const rel = relative(workspaceRoot, absolutePath).replace(/\\/g, "/");
    if (!seen.has(rel)) {
      seen.add(rel);
      out.push(rel);
    }
  }
  return out;
}

/** Adapt one SDK command into the CLI registry shape. */
export function adaptCommand(
  cmd: CommandModule,
  ctx: PluginContext,
  pluginId: string,
): ForgeCommandDefinition {
  return {
    name: cmd.id,
    description: `[${pluginId}] ${cmd.description}`,
    scope: "workspace",
    plugin: pluginId,
    ...pluginMetadata(cmd),
    async execute(
      input: ForgeCommandInput,
      _runtime: ForgeRuntimeContext,
    ): Promise<ForgeCommandResult> {
      const args = (input.flags ?? {}) as Record<string, unknown>;
      const writes = new Set<string>();
      const workspaceRoot = ctx.paths.root();
      try {
        const invocationCtx = await createWriteTrackedContext(ctx, writes);
        const result = await cmd.run(invocationCtx, args);
        const diagnostics = (result.violations ?? []).map((v) => ({
          ruleId: v.ruleId,
          severity:
            v.severity === "blocking"
              ? ("error" as const)
              : ("warning" as const),
          message: v.message,
          file: v.file,
        }));
        return {
          data: {
            status: result.status,
            violations: result.violations,
            ...result.data,
          },
          summary: result.message ?? `${cmd.id}: ${result.status}`,
          exitCode: result.status === "pass" ? 0 : 1,
          diagnostics,
          filesModified: filesModifiedReport(writes, workspaceRoot),
        } as ForgeCommandResult;
      } catch (err) {
        return {
          summary: `${cmd.id}: executor error — ${err instanceof Error ? err.message : String(err)}`,
          exitCode: 1,
          filesModified: filesModifiedReport(writes, workspaceRoot),
        };
      }
    },
  };
}

export interface PluginLoadReport {
  loaded: Array<{ pluginId: string; commands: string[] }>;
  failed: Array<{ entry: string; error: string }>;
}

/**
 * Discover and load all consumer plugins — fail-closed per plugin, but one
 * plugin's failure never blocks the others (each failure is reported loudly).
 */
export async function loadConsumerPlugins(
  workspaceRoot: string,
  host?: Omit<ContextHostServices, "workspaceRoot">,
): Promise<{ plugins: LoadedPlugin[]; report: PluginLoadReport }> {
  const entries = discoverPluginEntries(workspaceRoot);
  const plugins: LoadedPlugin[] = [];
  const report: PluginLoadReport = { loaded: [], failed: [] };
  for (const entry of entries) {
    try {
      const loaded = await loadPlugin(entry, workspaceRoot, {
        ...host,
        workspaceRoot,
      });
      plugins.push(loaded);
      report.loaded.push({
        pluginId: loaded.manifest.id,
        commands: loaded.commands.map((c) => c.id),
      });
    } catch (err) {
      report.failed.push({
        entry,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { plugins, report };
}
