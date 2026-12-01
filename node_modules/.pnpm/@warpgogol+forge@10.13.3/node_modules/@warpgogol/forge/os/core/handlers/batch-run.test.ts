/*
<MODULE_CONTRACT>
<purpose>forge.batch.run — manifest parsing, sequential execution, aggregation, stop-on-fail.</purpose>
</MODULE_CONTRACT>
*/
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseBatchManifest, runBatch, tokenizeRun } from "./batch-run.ts";
import type {
  ForgeCommandDefinition,
  ForgeRuntimeContext,
} from "../../../src/types.ts";

const dirs: string[] = [];
afterEach(() =>
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })),
);

function workspace(manifest: string): string {
  const d = mkdtempSync(join(tmpdir(), "forge-batch-"));
  dirs.push(d);
  writeFileSync(join(d, "batch.yaml"), manifest);
  return d;
}

const calls: Array<{ name: string; flags: Record<string, unknown> }> = [];
function cmd(name: string, exitCode: number): ForgeCommandDefinition {
  return {
    name,
    description: name,
    scope: "workspace",
    mutatesState: false,
    flags: { mode: { kind: "string", description: "mode" } },
    execute: async (input: { flags: Record<string, unknown> }) => {
      calls.push({ name, flags: input.flags });
      return { exitCode, summary: `[${name}] done` };
    },
  } as unknown as ForgeCommandDefinition;
}

function context(root: string): ForgeRuntimeContext {
  const registry = new Map([
    ["alpha.check", cmd("alpha.check", 0)],
    ["beta.check", cmd("beta.check", 1)],
    ["forge.doctor", cmd("forge.doctor", 0)],
  ]);
  return {
    workspaceRoot: root,
    logger: { info() {}, warn() {}, error() {}, success() {}, debug() {} },
    dryRun: false,
    outputFormat: "json",
    commandRegistry: { getCommand: (n: string) => registry.get(n) },
  } as unknown as ForgeRuntimeContext;
}

describe("tokenizeRun / parseBatchManifest", () => {
  it("splits on whitespace and honors quotes", () => {
    expect(tokenizeRun(`alpha.check --mode "a b" --x='c'`)).toEqual([
      "alpha.check",
      "--mode",
      "a b",
      "--x=c",
    ]);
  });

  it("accepts a top-level list, a commands: key, run strings and argv lists", () => {
    expect(
      parseBatchManifest([
        "alpha.check",
        { run: "beta.check --mode m" },
        { argv: ["gamma"] },
      ]),
    ).toEqual([["alpha.check"], ["beta.check", "--mode", "m"], ["gamma"]]);
    expect(parseBatchManifest({ commands: [{ run: "alpha.check" }] })).toEqual([
      ["alpha.check"],
    ]);
  });

  it("rejects malformed manifests and entries", () => {
    expect(() => parseBatchManifest({ nope: 1 })).toThrow(/list of entries/);
    expect(() => parseBatchManifest([{ argv: [1] }])).toThrow(/entry #1/);
    expect(() => tokenizeRun(`alpha "open`)).toThrow(/unterminated/);
  });
});

describe("runBatch", () => {
  it("runs every entry in order and aggregates the verdict", async () => {
    calls.length = 0;
    const root = workspace(
      "- run: pnpm exec forge alpha.check --mode fast\n- run: beta.check\n- run: doctor\n",
    );
    const r = await runBatch(
      { argv: [], flags: { manifest: "batch.yaml" } },
      context(root),
    );
    expect(calls.map((c) => c.name)).toEqual([
      "alpha.check",
      "beta.check",
      "forge.doctor",
    ]);
    expect(calls[0]!.flags["mode"]).toBe("fast");
    expect(r.exitCode).toBe(1);
    expect(r.data?.passed).toBe(2);
    expect(r.data?.failed).toBe(1);
    expect(r.data?.results.map((x) => x.status)).toEqual([
      "pass",
      "fail",
      "pass",
    ]);
  });

  it("--stop-on-fail stops at the first non-passing entry", async () => {
    calls.length = 0;
    const root = workspace("- beta.check\n- alpha.check\n");
    const r = await runBatch(
      { argv: [], flags: { manifest: "batch.yaml", "stop-on-fail": true } },
      context(root),
    );
    expect(calls.map((c) => c.name)).toEqual(["beta.check"]);
    expect(r.data?.stoppedEarly).toBe(true);
  });

  it("reports unknown commands, nested batches and flag errors as entry errors", async () => {
    const root = workspace(
      "- nope.cmd\n- batch.run --manifest x\n- alpha.check --bogus\n",
    );
    const ctx = context(root);
    const reg = ctx.commandRegistry as unknown as {
      getCommand: (n: string) => unknown;
    };
    const base = reg.getCommand;
    reg.getCommand = (n: string) =>
      n === "forge.batch.run"
        ? { ...cmd("forge.batch.run", 0), name: "forge.batch.run" }
        : base(n);
    const r = await runBatch(
      { argv: [], flags: { manifest: "batch.yaml" } },
      ctx,
    );
    expect(r.data?.results.map((x) => x.status)).toEqual([
      "error",
      "error",
      "error",
    ]);
    expect(r.data?.results[1]!.summary).toContain("nest");
  });

  it("refuses without --manifest or without a registry", async () => {
    expect(
      (await runBatch({ argv: [], flags: {} }, context("/tmp"))).exitCode,
    ).toBe(1);
    const root = workspace("- alpha.check\n");
    const noReg = {
      ...context(root),
      commandRegistry: undefined,
    } as ForgeRuntimeContext;
    expect(
      (await runBatch({ argv: [], flags: { manifest: "batch.yaml" } }, noReg))
        .exitCode,
    ).toBe(1);
  });
});
