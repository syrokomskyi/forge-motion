import type { CommandModule, CommandResult, PluginContext } from "@warpgogol/forge/sdk";
import { parse as parseYaml } from "yaml";

/**
 * motion.status — read-only program state report. First real plugin command
 * (blueprint M01-T02 extension proof): surfaces the vendored spec status, the
 * local→native RFC map, and the audited core-binding port matrix. Writes
 * nothing; fails closed when the governed records are absent.
 */

const SPEC_PATH = "docs/specs/forge-motion/forge-spec.yaml";
const BINDING_PATH = "docs/audits/forge-motion-core-binding.yaml";

interface SpecProjection {
  id?: string;
  status?: string;
  version?: string;
  reviewers?: string[];
  rfcs?: Array<{ id: string; materializedAs?: string; wave?: number }>;
}

interface CoreBinding {
  status?: string;
  forge_commit?: string;
  ports?: Record<string, { status?: string }>;
}

async function readYamlAt<T>(ctx: PluginContext, path: string): Promise<T | null> {
  if (!(await ctx.workspace.exists(path))) return null;
  try {
    return parseYaml(await ctx.workspace.readFile(path)) as T;
  } catch {
    return null;
  }
}

const command: CommandModule = {
  id: "motion.status",
  scope: "workspace",
  description: "Report Forge Motion program state — spec status, native RFC map, core-binding ports",
  reads: [`${SPEC_PATH}`, `${BINDING_PATH}`],
  mutatesState: false,
  coverage: "operator",
  async run(ctx): Promise<CommandResult> {
    const spec = await readYamlAt<SpecProjection>(ctx, SPEC_PATH);
    if (!spec) {
      return {
        status: "fail",
        message: `motion.status: spec record absent or unparseable at ${SPEC_PATH}`,
      };
    }
    const nodes = spec.rfcs ?? [];
    const materialized = nodes.filter((n) => typeof n.materializedAs === "string" && n.materializedAs.length > 0);
    const map = Object.fromEntries(materialized.map((n) => [n.id, n.materializedAs]));

    const binding = await readYamlAt<CoreBinding>(ctx, BINDING_PATH);
    const ports = Object.fromEntries(
      Object.entries(binding?.ports ?? {}).map(([k, v]) => [k, v?.status ?? "unverified"]),
    );

    return {
      status: "pass",
      message: `forge-motion ${spec.version ?? "?"} — spec ${spec.status ?? "unknown"}, ${materialized.length}/${nodes.length} nodes materialized`,
      data: {
        spec: {
          id: spec.id ?? null,
          status: spec.status ?? null,
          version: spec.version ?? null,
          reviewers: spec.reviewers ?? [],
        },
        nativeIdMap: map,
        waves: [...new Set(nodes.map((n) => n.wave).filter((w): w is number => typeof w === "number"))].sort(),
        binding: {
          status: binding?.status ?? "absent",
          forgeCommit: binding?.forge_commit ?? null,
          ports,
        },
      },
    };
  },
};

export default command;
