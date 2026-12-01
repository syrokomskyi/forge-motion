/*
<MODULE_CONTRACT>
<purpose>
Validate the declarative metadata a plugin CommandModule carries (flags, IO
globs, env inputs, rules, coverage). The loader runs this fail-closed: a
malformed declaration refuses the whole plugin, exactly like a missing module.
</purpose>
<non-goals><item>No semantic cross-checks (glob reachability, rule emission) — those belong to consumer lints.</item></non-goals>
</MODULE_CONTRACT>
*/

import type { CommandModule } from "./types.ts";

const FLAG_KINDS = new Set(["boolean", "string", "string[]"]);
const RULE_SEVERITIES = new Set(["error", "warning"]);
const COVERAGE = new Set(["operator", "ci", "delegated"]);
const FLAG_NAME = /^[a-z][a-z0-9-]*$/;
const RULE_ID = /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*$/;
const PHASES = new Set(["build.prepare", "build.post", "on-demand"]);
const MARKER_POLICIES = new Set(["embedded", "registry-only"]);

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0);

/** Every problem with a command's metadata, as human-readable lines (empty = valid). */
export function commandMetadataProblems(cmd: CommandModule): string[] {
  const problems: string[] = [];
  const field = (name: string, msg: string) =>
    problems.push(`${cmd.id}: ${name} ${msg}`);

  if (cmd.flags !== undefined) {
    if (
      typeof cmd.flags !== "object" ||
      cmd.flags === null ||
      Array.isArray(cmd.flags)
    ) {
      field("flags", "must be an object of flag specs");
    } else {
      for (const [name, spec] of Object.entries(cmd.flags)) {
        if (!FLAG_NAME.test(name))
          field(`flags.${name}`, "is not a kebab-case flag name");
        if (!spec || typeof spec !== "object") {
          field(`flags.${name}`, "must be a flag spec object");
          continue;
        }
        if (!FLAG_KINDS.has(spec.kind))
          field(
            `flags.${name}.kind`,
            `must be one of ${[...FLAG_KINDS].join("|")}`,
          );
        if (
          typeof spec.description !== "string" ||
          spec.description.length === 0
        ) {
          field(`flags.${name}.description`, "is required");
        }
        if (spec.required !== undefined && typeof spec.required !== "boolean") {
          field(`flags.${name}.required`, "must be a boolean");
        }
      }
    }
  }
  for (const key of ["reads", "writes"] as const) {
    if (cmd[key] !== undefined && !isStringArray(cmd[key]))
      field(key, "must be an array of non-empty globs");
  }
  if (cmd.generates !== undefined) {
    if (!Array.isArray(cmd.generates)) {
      field("generates", "must be an array of { path, phase }");
    } else {
      for (const g of cmd.generates) {
        if (!g || typeof g.path !== "string" || g.path.length === 0) {
          field("generates", "entry needs a non-empty path");
          continue;
        }
        if (!PHASES.has(g.phase))
          field(
            `generates.${g.path}.phase`,
            `must be one of ${[...PHASES].join("|")}`,
          );
        if (
          g.markerPolicy !== undefined &&
          !MARKER_POLICIES.has(g.markerPolicy)
        ) {
          field(
            `generates.${g.path}.markerPolicy`,
            "must be embedded|registry-only",
          );
        }
      }
    }
  }
  for (const key of [
    "mutatesState",
    "requiresNetwork",
    "longRunning",
  ] as const) {
    if (cmd[key] !== undefined && typeof cmd[key] !== "boolean")
      field(key, "must be a boolean");
  }
  if (cmd.envInputs !== undefined) {
    if (
      !Array.isArray(cmd.envInputs) ||
      !cmd.envInputs.every(
        (e) =>
          e &&
          typeof e.name === "string" &&
          e.name.length > 0 &&
          typeof e.required === "boolean",
      )
    ) {
      field("envInputs", "must be an array of { name, required }");
    }
  }
  if (cmd.rules !== undefined) {
    if (!Array.isArray(cmd.rules)) {
      field("rules", "must be an array of { id, severity }");
    } else {
      for (const rule of cmd.rules) {
        if (!rule || typeof rule.id !== "string" || !RULE_ID.test(rule.id)) {
          field(
            "rules",
            `entry ${JSON.stringify(rule?.id)} is not a rule id (e.g. FLEET-CLAIMS-01)`,
          );
        } else if (!RULE_SEVERITIES.has(rule.severity)) {
          field(`rules.${rule.id}.severity`, "must be error|warning");
        }
      }
      if (
        cmd.rules.length > 0 &&
        (typeof cmd.contract !== "string" || cmd.contract.length === 0)
      ) {
        field("contract", "is required when rules are declared");
      }
    }
  }
  if (cmd.contract !== undefined && typeof cmd.contract !== "string")
    field("contract", "must be a string");
  if (cmd.coverage !== undefined && !COVERAGE.has(cmd.coverage)) {
    field("coverage", `must be one of ${[...COVERAGE].join("|")}`);
  }
  if (cmd.coverageNote !== undefined && typeof cmd.coverageNote !== "string")
    field("coverageNote", "must be a string");
  if (
    cmd.timeoutMs !== undefined &&
    (typeof cmd.timeoutMs !== "number" || !(cmd.timeoutMs > 0))
  ) {
    field("timeoutMs", "must be a positive number");
  }
  return problems;
}
