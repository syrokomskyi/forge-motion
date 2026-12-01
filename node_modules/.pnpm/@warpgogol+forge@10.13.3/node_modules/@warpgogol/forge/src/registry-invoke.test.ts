/*
<MODULE_CONTRACT>
<purpose>RFC-1306: the CLI-registry invoke port — name resolution, result shaping, error containment.</purpose>
</MODULE_CONTRACT>
*/
import { describe, expect, it } from "vitest";
import { createRegistryInvoke } from "./registry-invoke.ts";
import type { ForgeCommandDefinition, ForgeRuntimeContext } from "./types.ts";

const def = (name: string, execute: ForgeCommandDefinition["execute"]) =>
  ({
    name,
    description: name,
    scope: "workspace",
    mutatesState: false,
    flags: {},
    execute,
  }) as unknown as ForgeCommandDefinition;

const registry = (defs: ForgeCommandDefinition[]) => {
  const m = new Map(defs.map((d) => [d.name, d]));
  return { getCommand: (n: string) => m.get(n) };
};
const ctx = { workspaceRoot: "/ws" } as unknown as ForgeRuntimeContext;

describe("createRegistryInvoke", () => {
  it("runs the named command with the given flags and the caller context", async () => {
    let seen: unknown;
    const invoke = createRegistryInvoke(
      registry([
        def("rfc.validate", async (input, c) => {
          seen = { flags: input.flags, root: c.workspaceRoot };
          return {
            exitCode: 0,
            summary: "ok",
            data: { n: 1 },
            filesModified: ["out.txt"],
          };
        }),
      ]),
      () => ctx,
    );
    expect(await invoke("rfc.validate", { id: "RFC-1" })).toEqual({
      exitCode: 0,
      ok: true,
      summary: "ok",
      data: { n: 1 },
      filesModified: ["out.txt"],
    });
    expect(seen).toEqual({ flags: { id: "RFC-1" }, root: "/ws" });
  });

  it("resolves bare names to forge.-prefixed core commands", async () => {
    const invoke = createRegistryInvoke(
      registry([def("forge.doctor", async () => ({ exitCode: 2 }))]),
      () => ctx,
    );
    expect(await invoke("doctor")).toEqual({ exitCode: 2, ok: false });
  });

  it("times out a child after the explicit invocation budget", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("slow", async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return { exitCode: 0 };
        }),
      ]),
      () => ctx,
    );
    const result = await invoke("slow", {}, { timeoutMs: 5 });
    expect(result).toMatchObject({ exitCode: 1, ok: false, timedOut: true });
    expect(result.summary).toContain("timed out after 5ms");
  });

  it("uses command timeout metadata as the default invocation budget", async () => {
    const slow = def("slow.default", async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { exitCode: 0 };
    });
    slow.timeoutMs = 5;
    const invoke = createRegistryInvoke(registry([slow]), () => ctx);
    const result = await invoke("slow.default");
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
  });

  it("lets fast children return normally when a budget is present", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("fast", async () => ({ exitCode: 0, summary: "fast ok" })),
      ]),
      () => ctx,
    );
    await expect(invoke("fast", {}, { timeoutMs: 100 })).resolves.toEqual({
      exitCode: 0,
      ok: true,
      summary: "fast ok",
    });
  });

  it("reports unknown commands and contains thrown errors", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("boom", async () => {
          throw new Error("kaput");
        }),
      ]),
      () => ctx,
    );
    expect((await invoke("nope")).summary).toContain("unknown command nope");
    const r = await invoke("boom");
    expect(r.ok).toBe(false);
    expect(r.summary).toContain("kaput");
  });
});
