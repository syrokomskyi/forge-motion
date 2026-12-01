/** M04-T01 — wire record types + schema-level validation.
 * Types mirror contracts/records.schema.json (docs/specs/forge-motion).
 * Validation is fail-closed: unknown schema tag or shape => INVALID_SCHEMA.
 */
import { MotionError } from "../errors.js";
import { isHash as isHashScalar, isId as isIdScalar, isUInt as isUIntScalar } from "../repository/scalars.js";
export const SCHEMA_TAGS = [
    "forge-motion/production@1", "forge-motion/intent@1", "forge-motion/shot@1",
    "forge-motion/take@1", "forge-motion/asset@1", "forge-motion/cut@1",
    "forge-motion/policy@1", "forge-motion/receipt@1", "forge-motion/review@1",
    "forge-motion/knowledge@1", "forge-motion/change@1", "forge-motion/release@1",
    "forge-motion/operation@1", "forge-motion/reference@1", "forge-motion/assignment@1",
];
export const kindOf = (tag) => tag.slice("forge-motion/".length, -2);
export const isId = isIdScalar;
export const isHash = isHashScalar;
export const isUInt = isUIntScalar;
export const isRef = (v) => typeof v === "object" && v !== null && Object.keys(v).length === 2 &&
    isId(v.id) && isHash(v.revision);
/** Minimal JSON-Schema-subset validator covering records.schema.json's
 * vocabulary: type/const/pattern/required/additionalProperties/items/$ref/properties.
 * Every other key => INVALID_SCHEMA (fail-closed, never silently skipped). */
export function validateRecord(value, schema, defs) {
    const findings = [];
    const visit = (v, s, path) => {
        for (const key of Object.keys(s)) {
            if (!["type", "const", "pattern", "required", "additionalProperties", "items", "properties", "$ref", "enum"].includes(key))
                findings.push({ code: "INVALID_SCHEMA", path, message: `unsupported schema keyword ${key}` });
        }
        if (typeof s.$ref === "string") {
            const name = s.$ref.replace(/^#\/\$defs\//, "");
            const target = defs[name];
            if (!target || typeof target !== "object") {
                findings.push({ code: "INVALID_SCHEMA", path, message: `unresolvable $ref ${s.$ref}` });
                return;
            }
            visit(v, target, path);
            return;
        }
        if (s.const !== undefined && v !== s.const) {
            findings.push({ code: "INVALID_SCHEMA", path, message: `expected const ${JSON.stringify(s.const)}` });
            return;
        }
        const t = s.type;
        if (t === "string" && typeof v !== "string")
            findings.push({ code: "INVALID_SCHEMA", path, message: "expected string" });
        else if (t === "number" && typeof v !== "number")
            findings.push({ code: "INVALID_SCHEMA", path, message: "expected number" });
        else if (t === "boolean" && typeof v !== "boolean")
            findings.push({ code: "INVALID_SCHEMA", path, message: "expected boolean" });
        else if (t === "array") {
            if (!Array.isArray(v))
                findings.push({ code: "INVALID_SCHEMA", path, message: "expected array" });
            else if (s.items && typeof s.items === "object")
                v.forEach((el, i) => visit(el, s.items, `${path}[${i}]`));
        }
        else if (t === "object") {
            if (typeof v !== "object" || v === null || Array.isArray(v)) {
                findings.push({ code: "INVALID_SCHEMA", path, message: "expected object" });
                return;
            }
            const obj = v;
            for (const req of s.required ?? [])
                if (!(req in obj))
                    findings.push({ code: "INVALID_SCHEMA", path, message: `missing required ${req}` });
            const props = s.properties ?? {};
            if (s.additionalProperties === false)
                for (const key of Object.keys(obj))
                    if (!(key in props))
                        findings.push({ code: "INVALID_SCHEMA", path, message: `unexpected key ${key}` });
            for (const [key, sub] of Object.entries(props))
                if (key in obj)
                    visit(obj[key], sub, path ? `${path}.${key}` : key);
        }
        else if (t === "null" && v !== null)
            findings.push({ code: "INVALID_SCHEMA", path, message: "expected null" });
        if (Array.isArray(s.enum) && !s.enum.includes(v))
            findings.push({ code: "INVALID_SCHEMA", path, message: `expected one of ${JSON.stringify(s.enum)}` });
        if (typeof s.pattern === "string" && typeof v === "string" && !new RegExp(s.pattern).test(v))
            findings.push({ code: "INVALID_SCHEMA", path, message: `pattern ${s.pattern} mismatch` });
    };
    visit(value, schema, "");
    return findings;
}
export function assertValidRecord(value, schema, defs) {
    const findings = validateRecord(value, schema, defs);
    if (findings.length)
        throw new MotionError("INVALID_SCHEMA", `record fails schema: ${findings[0].path} ${findings[0].message}`, { details: { findings } });
}
