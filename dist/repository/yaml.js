/** M05-T01 — safe YAML/frontmatter reader.
 * YAML 1.2 core subset only: no anchors/aliases/merge keys/custom tags,
 * no duplicate or non-string keys, no float literals, no date coercion.
 * Rejects unsupported syntax BEFORE object construction (guard limits below).
 */
import { parseDocument, isNode, isScalar, isMap, isSeq, isPair, isAlias } from "yaml";
import { MotionError } from "../errors.js";
export const YAML_LIMITS = { maxBytes: 2 * 1024 * 1024, maxDepth: 32, maxNodes: 100_000 };
export function parseYaml(text) {
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > YAML_LIMITS.maxBytes)
        throw new MotionError("INVALID_SCHEMA", `YAML exceeds ${YAML_LIMITS.maxBytes} bytes`);
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
        throw new MotionError("INVALID_SCHEMA", "BOM is not allowed");
    let doc;
    try {
        doc = parseDocument(text, {
            schema: "core",
            strict: true,
            uniqueKeys: true,
            logLevel: "error",
        });
    }
    catch (e) {
        throw new MotionError("INVALID_SCHEMA", `YAML parse error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, { cause: e });
    }
    for (const err of doc.errors)
        throw new MotionError("INVALID_SCHEMA", `YAML parse error: ${err.message.split("\n")[0]}`);
    const checkTag = (node) => {
        const tag = node.tag;
        if (tag && tag !== "tag:yaml.org,2002:str")
            throw new MotionError("INVALID_SCHEMA", `custom tag ${tag} is not allowed`);
    };
    let nodes = 0;
    const visit = (node, depth) => {
        if (!isNode(node))
            return;
        if (depth > YAML_LIMITS.maxDepth)
            throw new MotionError("INVALID_SCHEMA", `YAML depth exceeds ${YAML_LIMITS.maxDepth}`);
        if (++nodes > YAML_LIMITS.maxNodes)
            throw new MotionError("INVALID_SCHEMA", `YAML node count exceeds ${YAML_LIMITS.maxNodes}`);
        if (isAlias(node))
            throw new MotionError("INVALID_SCHEMA", "aliases are not allowed");
        checkTag(node);
        if (isSeq(node)) {
            for (const item of node.items)
                visit(item, depth + 1);
            return;
        }
        if (isMap(node)) {
            for (const pair of node.items) {
                if (!isPair(pair))
                    throw new MotionError("INVALID_SCHEMA", "unsupported map entry");
                if (!isScalar(pair.key) || typeof pair.key.value !== "string")
                    throw new MotionError("INVALID_SCHEMA", "non-string key is not allowed");
                if (pair.key.value === "<<")
                    throw new MotionError("INVALID_SCHEMA", "merge keys are not allowed");
                const tag = pair.key.tag;
                if (tag)
                    throw new MotionError("INVALID_SCHEMA", `custom tag ${tag} is not allowed`);
                visit(pair.value, depth + 1);
            }
            return;
        }
        if (isScalar(node) && typeof node.value === "number" && !Number.isInteger(node.value))
            throw new MotionError("INVALID_SCHEMA", `float literal ${node.value} is not allowed — use decimal strings`);
    };
    const root = doc.contents;
    visit(root, 1);
    let value;
    try {
        value = doc.toJS({ maxAliasCount: 0 });
    }
    catch (e) {
        throw new MotionError("INVALID_SCHEMA", `YAML resolution error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, { cause: e });
    }
    return value;
}
/** Markdown frontmatter: `---\n<yaml>\n---\n<body>` — the body is opaque,
 *  its own sha256 is bound separately (Knowledge.body_sha256 etc.). */
export function parseFrontmatter(md) {
    if (!md.startsWith("---\n") && !md.startsWith("---\r\n"))
        throw new MotionError("INVALID_SCHEMA", "frontmatter must start with ---");
    const end = md.indexOf("\n---", 4);
    if (end < 0)
        throw new MotionError("INVALID_SCHEMA", "frontmatter closing --- not found");
    const meta = parseYaml(md.slice(4, end));
    const body = md.slice(end + 4).replace(/^\r?\n/, "");
    return { meta, body };
}
