/*
<MODULE_CONTRACT>
<purpose>
forge.command.registry.export — print (or write) every command the CLI host
registered, core and consumer-plugin alike, with its declarative metadata:
flags, reads/writes, envInputs, contract + rules, coverage, the registering
plugin. The one machine-readable view of the whole command surface, so
manifest generators, rule inventories and agent tooling never have to guess
what a plugin command declares.
</purpose>
<non-goals><item>No validation of the declarations — lints consume this view.</item></non-goals>
</MODULE_CONTRACT>
*/
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRegisteredCommandInfo,
  ForgeRuntimeContext,
} from "../../../src/types.ts";

export const COMMAND_REGISTRY_SCHEMA = "forge/command-registry@1";

export interface CommandRegistryExport {
  schema: typeof COMMAND_REGISTRY_SCHEMA;
  commands: ForgeRegisteredCommandInfo[];
}

/** Drop undefined fields so the export is stable and diff-friendly. */
function compact(info: ForgeRegisteredCommandInfo): ForgeRegisteredCommandInfo {
  return Object.fromEntries(
    Object.entries(info).filter(([, v]) => v !== undefined),
  ) as unknown as ForgeRegisteredCommandInfo;
}

export function buildRegistryExport(
  commands: ForgeRegisteredCommandInfo[],
  opts: { plugin?: string } = {},
): CommandRegistryExport {
  const selected = commands
    .filter((c) => !c.hidden)
    .filter((c) => opts.plugin === undefined || c.plugin === opts.plugin)
    .map(compact)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { schema: COMMAND_REGISTRY_SCHEMA, commands: selected };
}

export async function runCommandRegistryExport(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CommandRegistryExport & { out?: string }>> {
  const registry = context.commandRegistry;
  if (!registry) {
    return {
      exitCode: 1,
      summary:
        "[forge.command.registry.export] no command registry in this host",
    };
  }
  const plugin =
    typeof input.flags.plugin === "string" ? input.flags.plugin : undefined;
  const exported = buildRegistryExport(registry.listCommands(), { plugin });
  const outFlag =
    typeof input.flags.out === "string" ? input.flags.out : undefined;
  if (outFlag) {
    const out = resolve(context.workspaceRoot, outFlag);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(exported, null, 2) + "\n");
    return {
      exitCode: 0,
      summary: `[forge.command.registry.export] ${exported.commands.length} command(s) → ${outFlag}`,
      data: { ...exported, out: outFlag },
    };
  }
  return {
    exitCode: 0,
    summary: `[forge.command.registry.export] ${exported.commands.length} command(s)`,
    data: exported,
  };
}
