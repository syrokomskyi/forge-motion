/*
<MODULE_CONTRACT>
<purpose>M05-T01 — safe YAML/frontmatter reader within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M05-T01 — safe YAML/frontmatter reader.
 * YAML 1.2 core subset only: no anchors/aliases/merge keys/custom tags,
 * no duplicate or non-string keys, no float literals, no date coercion.
 * Rejects unsupported syntax BEFORE object construction (guard limits below).
 */
import { parseDocument, isNode, isScalar, isMap, isSeq, isPair, isAlias } from "yaml";
import { MotionError } from "../errors.js";

export const YAML_LIMITS = { maxBytes: 2 * 1024 * 1024, maxDepth: 32, maxNodes: 100_000 } as const;

export function parseYaml(text: string): unknown {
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
  } catch (e) {
    throw new MotionError("INVALID_SCHEMA", `YAML parse error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, { cause: e });
  }
  for (const err of doc.errors)
    throw new MotionError("INVALID_SCHEMA", `YAML parse error: ${err.message.split("\n")[0]}`);

  const checkTag = (node: unknown): void => {
    const tag = (node as { tag?: string }).tag;
    if (tag && tag !== "tag:yaml.org,2002:str")
      throw new MotionError("INVALID_SCHEMA", `custom tag ${tag} is not allowed`);
  };

  let nodes = 0;
  const visit = (node: unknown, depth: number): void => {
    if (!isNode(node)) return;
    if (depth > YAML_LIMITS.maxDepth) throw new MotionError("INVALID_SCHEMA", `YAML depth exceeds ${YAML_LIMITS.maxDepth}`);
    if (++nodes > YAML_LIMITS.maxNodes) throw new MotionError("INVALID_SCHEMA", `YAML node count exceeds ${YAML_LIMITS.maxNodes}`);
    if (isAlias(node)) throw new MotionError("INVALID_SCHEMA", "aliases are not allowed");
    checkTag(node);
    if (isSeq(node)) {
      for (const item of node.items) visit(item, depth + 1);
      return;
    }
    if (isMap(node)) {
      for (const pair of node.items) {
        if (!isPair(pair)) throw new MotionError("INVALID_SCHEMA", "unsupported map entry");
        if (!isScalar(pair.key) || typeof pair.key.value !== "string")
          throw new MotionError("INVALID_SCHEMA", "non-string key is not allowed");
        if (pair.key.value === "<<") throw new MotionError("INVALID_SCHEMA", "merge keys are not allowed");
        const tag = (pair.key as { tag?: string }).tag;
        if (tag) throw new MotionError("INVALID_SCHEMA", `custom tag ${tag} is not allowed`);
        visit(pair.value, depth + 1);
      }
      return;
    }
    if (isScalar(node) && typeof node.value === "number" && !Number.isInteger(node.value))
      throw new MotionError("INVALID_SCHEMA", `float literal ${node.value} is not allowed — use decimal strings`);
  };
  const root = doc.contents;
  visit(root, 1);
  let value: unknown;
  try {
    value = doc.toJS({ maxAliasCount: 0 });
  } catch (e) {
    throw new MotionError("INVALID_SCHEMA", `YAML resolution error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`, { cause: e });
  }
  return value;
}

/** Markdown frontmatter: `---\n<yaml>\n---\n<body>` — the body is opaque,
 *  its own sha256 is bound separately (Knowledge.body_sha256 etc.). */
export function parseFrontmatter(md: string): { meta: unknown; body: string } {
  if (!md.startsWith("---\n") && !md.startsWith("---\r\n"))
    throw new MotionError("INVALID_SCHEMA", "frontmatter must start with ---");
  const end = md.indexOf("\n---", 4);
  if (end < 0) throw new MotionError("INVALID_SCHEMA", "frontmatter closing --- not found");
  const meta = parseYaml(md.slice(4, end));
  const body = md.slice(end + 4).replace(/^\r?\n/, "");
  return { meta, body };
}
