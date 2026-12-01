/*
<MODULE_CONTRACT>
<purpose>
RFC-1306 for the standalone CLI: a ForgeRuntimeContext.invoke port backed by
the forge CLI's own command registry (core modules + consumer plugins). The
CLI is the command host, so sibling-command invocation is in-process: the
child resolves by name (`x.y` or `forge.x.y`), runs with the caller's
context, and reports the minimal ForgeInvokeResult shape.
</purpose>
<non-goals>
  <item>No flag parsing — flags arrive already typed from the caller.</item>
</non-goals>
<CHANGE_SUMMARY>
  <item>RFC-1656: timeout-aware invocation — callers may pass an explicit budget and command metadata supplies the default, matching the kernel executor's fail-report semantics without pretending in-process async work can be force-killed.</item>
  <item>RFC-1656: carry child filesModified through the invoke result when the command host reports it.</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/
import type {
  CommandRegistry,
  ForgeCommandResult,
  ForgeFlagValue,
  ForgeInvokeCommand,
  ForgeRuntimeContext,
} from "./types.ts";

class InvokeTimeoutError extends Error {
  constructor(commandName: string, timeoutMs: number) {
    super(`invoke ${commandName} timed out after ${timeoutMs}ms`);
    this.name = "InvokeTimeoutError";
  }
}

export function createRegistryInvoke(
  registry: Pick<CommandRegistry, "getCommand">,
  context: () => ForgeRuntimeContext,
): ForgeInvokeCommand {
  return async (
    commandName: string,
    flags: Record<string, ForgeFlagValue> = {},
    options = {},
  ) => {
    const command =
      registry.getCommand(commandName) ??
      registry.getCommand(`forge.${commandName}`);
    if (!command) {
      return {
        exitCode: 1,
        ok: false,
        summary: `invoke: unknown command ${commandName}`,
      };
    }
    const timeoutMs = options.timeoutMs ?? command.timeoutMs;
    const execute = () =>
      Promise.resolve(
        command.execute(
          { argv: [], flags },
          context(),
        ) as ForgeCommandResult | void,
      );
    try {
      let result: ForgeCommandResult | void;
      if (timeoutMs !== undefined && timeoutMs > 0) {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new InvokeTimeoutError(command.name, timeoutMs)),
            timeoutMs,
          );
        });
        try {
          result = await Promise.race([execute(), timeout]);
        } catch (error) {
          if (error instanceof InvokeTimeoutError) {
            return {
              exitCode: 1,
              ok: false,
              summary: error.message,
              timedOut: true,
            };
          }
          throw error;
        } finally {
          if (timer) clearTimeout(timer);
        }
      } else {
        result = await execute();
      }
      const exitCode = result?.exitCode ?? 0;
      return {
        exitCode,
        ok: exitCode === 0,
        ...(result?.data !== undefined ? { data: result.data } : {}),
        ...(result?.summary ? { summary: result.summary } : {}),
        ...(result?.filesModified !== undefined
          ? { filesModified: result.filesModified }
          : {}),
      };
    } catch (error) {
      return {
        exitCode: 1,
        ok: false,
        summary: `invoke ${commandName} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
}
