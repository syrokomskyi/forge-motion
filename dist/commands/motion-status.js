import { parse as parseYaml } from "yaml";
/**
 * motion.status — read-only program state report. First real plugin command
 * (blueprint M01-T02 extension proof): surfaces the vendored spec status, the
 * local→native RFC map, and the audited core-binding port matrix. Writes
 * nothing; fails closed when a present record is corrupt. A workspace with no
 * vendored spec is a consumer project — the plugin reports active in consumer mode
 * (absence is not corruption); only corrupt-but-present governed records fail.
 */
const SPEC_PATH = "docs/specs/forge-motion/forge-spec.yaml";
const BINDING_PATH = "docs/audits/forge-motion-core-binding.yaml";
const SESSIONS_DIR = "docs/sessions/";
async function readYamlAt(ctx, path) {
    if (!(await ctx.workspace.exists(path)))
        return null;
    try {
        return parseYaml(await ctx.workspace.readFile(path));
    }
    catch {
        return null;
    }
}
/** Raw read split: absent file vs present-but-unparseable — consumer mode vs fail-closed. */
async function readYamlAtSplit(ctx, path) {
    if (!(await ctx.workspace.exists(path)))
        return { kind: "absent" };
    try {
        return { kind: "ok", value: parseYaml(await ctx.workspace.readFile(path)) };
    }
    catch {
        return { kind: "corrupt" };
    }
}
const command = {
    id: "motion.status",
    scope: "workspace",
    description: "Report Forge Motion program state — spec status, native RFC map, core-binding ports",
    reads: [`${SPEC_PATH}`, `${BINDING_PATH}`, `${SESSIONS_DIR}`],
    mutatesState: false,
    coverage: "operator",
    async run(ctx) {
        const specRead = await readYamlAtSplit(ctx, SPEC_PATH);
        if (specRead.kind === "corrupt") {
            return {
                status: "fail",
                message: `motion.status: spec record present but unparseable at ${SPEC_PATH}`,
            };
        }
        if (specRead.kind === "absent") {
            // Consumer mode: the vendored program spec exists only in the authoring
            // repository. Its absence here means this workspace consumes the plugin —
            // report active rather than failing the operator's activation check.
            return {
                status: "pass",
                message: "forge-motion plugin active — no forge-motion program state in this workspace (consumer mode)",
                data: {
                    consumerMode: true,
                    spec: null,
                    nativeIdMap: {},
                    waves: [],
                    binding: { status: "absent", forgeCommit: null, ports: {} },
                    checkpoint: null,
                },
            };
        }
        const spec = specRead.value;
        const nodes = spec.rfcs ?? [];
        const materialized = nodes.filter((n) => typeof n.materializedAs === "string" && n.materializedAs.length > 0);
        const map = Object.fromEntries(materialized.map((n) => [n.id, n.materializedAs]));
        const binding = await readYamlAt(ctx, BINDING_PATH);
        const ports = Object.fromEntries(Object.entries(binding?.ports ?? {}).map(([k, v]) => [k, v?.status ?? "unverified"]));
        // Session checkpoints carry task-level verification truth (I11 — a fresh
        // agent resumes from the repository, so the gate state must surface here).
        // Newest checkpoint wins; names are date-slugged so lexicographic sort orders them.
        let checkpoint = null;
        try {
            // real workspace list() is readdir semantics: bare names, pattern ignored —
            // filter client-side and rejoin the directory prefix for reads.
            const names = await ctx.workspace.list(SESSIONS_DIR);
            const candidates = names
                .map((n) => n.split("/").pop() ?? n)
                .filter((n) => n.startsWith("forge-motion") && n.endsWith(".checkpoint.yaml"))
                .sort();
            const newest = candidates[candidates.length - 1];
            if (newest) {
                const parsed = (await readYamlAt(ctx, `${SESSIONS_DIR}${newest}`)) ?? {};
                const blockedRaw = Array.isArray(parsed.blocked_tasks) ? parsed.blocked_tasks : [];
                checkpoint = {
                    file: newest,
                    status: parsed.status ?? null,
                    verified: Array.isArray(parsed.verified_tasks) ? parsed.verified_tasks.length : 0,
                    blocked: blockedRaw.map((t) => String(t).split(/\s+#/)[0].trim()),
                    nextSafeAction: parsed.next_safe_action ?? null,
                };
            }
        }
        catch {
            checkpoint = null; // absent sessions dir degrades, never breaks the report
        }
        return {
            status: "pass",
            message: `forge-motion ${spec.version ?? "?"} — spec ${spec.status ?? "unknown"}, ${materialized.length}/${nodes.length} nodes materialized${checkpoint ? `, ${checkpoint.verified} tasks verified, ${checkpoint.blocked.length} blocked (${checkpoint.status ?? "?"})` : ""}`,
            data: {
                spec: {
                    id: spec.id ?? null,
                    status: spec.status ?? null,
                    version: spec.version ?? null,
                    reviewers: spec.reviewers ?? [],
                },
                nativeIdMap: map,
                waves: [...new Set(nodes.map((n) => n.wave).filter((w) => typeof w === "number"))].sort(),
                binding: {
                    status: binding?.status ?? "absent",
                    forgeCommit: binding?.forge_commit ?? null,
                    ports,
                },
                checkpoint,
            },
        };
    },
};
export default command;
