import { describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { parseFrontmatter, parseYaml } from "../../src/repository/yaml.js";
import { canonicalBytes, canonicalJson, revisionOf, sha256Hex } from "../../src/repository/hash.js";
import { createManifest, migrateDryRun, registerMigration, validateManifest } from "../../src/repository/migration.js";

const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect(e).toBeInstanceOf(MotionError);
    expect((e as MotionError).code).toBe(code);
  }
};

describe("M05-T01 safe parser", () => {
  it("positive: valid fixture parses to a stable body", () => {
    const doc = parseYaml("schema: forge-motion/shot@1\nid: shot-010\nframes: \"180\"\nnested:\n  - a\n  - b\n");
    expect(doc).toEqual({ schema: "forge-motion/shot@1", id: "shot-010", frames: "180", nested: ["a", "b"] });
    expect(parseYaml("a: 1\n")).toEqual({ a: 1 });
    expect(parseYaml("enabled: true\n")).toEqual({ enabled: true });
  });
  it("negative: duplicate keys rejected", () => {
    fail(() => parseYaml("a: 1\na: 2\n"), "INVALID_SCHEMA");
  });
  it("negative: aliases and anchors rejected", () => {
    fail(() => parseYaml("x: &a 1\ny: *a\n"), "INVALID_SCHEMA");
    fail(() => parseYaml("base: &b\n  k: 1\nderived:\n  <<: *b\n"), "INVALID_SCHEMA");
  });
  it("negative: merge key rejected", () => {
    fail(() => parseYaml("<<: {a: 1}\n"), "INVALID_SCHEMA");
  });
  it("negative: custom tags rejected", () => {
    fail(() => parseYaml("x: !ruby/object:Foo {}\n"), "INVALID_SCHEMA");
    fail(() => parseYaml("!custom/tag a\n"), "INVALID_SCHEMA");
  });
  it("negative: non-string keys rejected", () => {
    fail(() => parseYaml("[a, b]: 1\n"), "INVALID_SCHEMA");
  });
  it("negative: float literals rejected", () => {
    fail(() => parseYaml("x: 1.5\n"), "INVALID_SCHEMA");
  });
  it("dates are never coerced — plain string stays string", () => {
    expect(parseYaml("d: 2026-12-01\n")).toEqual({ d: "2026-12-01" });
  });
  it("frontmatter splits meta from body", () => {
    const { meta, body } = parseFrontmatter("---\nschema: forge-motion/knowledge@1\n---\n# Body\n");
    expect(meta).toEqual({ schema: "forge-motion/knowledge@1" });
    expect(body).toBe("# Body\n");
  });
});

describe("M05-T02 canonical hashing", () => {
  it("canonical vector: key order does not change the hash", () => {
    const a = revisionOf({ b: 2, a: { y: 1, x: [3, "s"] } });
    const b = revisionOf({ a: { x: [3, "s"], y: 1 }, b: 2 });
    expect(a).toBe(b);
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });
  it("raw byte digest of a source file uses exact bytes", () => {
    const bytes = new TextEncoder().encode("frame-data\n");
    expect(sha256Hex(bytes)).toBe(sha256Hex("frame-data\n"));
    expect(canonicalBytes({ a: 1 })).toEqual(new TextEncoder().encode('{"a":1}'));
  });
  it("negative: a changed semantic value changes the hash", () => {
    expect(revisionOf({ frames: "180" })).not.toBe(revisionOf({ frames: "181" }));
  });
});

describe("M05-T03 layout and migration", () => {
  const manifest = createManifest({
    id: "warpgogol-ad",
    scope: { kind: "project", id: "warpgogol-ad" },
    production: { id: "prod-01", revision: "a".repeat(64) },
    recordsDir: "motion/records",
  });
  it("manifest validates and stays separate from forge.yaml", () => {
    expect(manifest.schema).toBe("forge-motion/project@1");
    fail(() => validateManifest({ schema: "forge/config@1", id: "x" }), "INVALID_SCHEMA");
    fail(() => createManifest({ ...manifest, recordsDir: "../escape" }), "INVALID_SCHEMA");
  });
  it("positive: explicit registered migration applies dry-run with steps", () => {
    registerMigration({
      from: "forge-motion/shot@1",
      to: "forge-motion/shot@2",
      apply: (r) => ({ ...r, schema: "forge-motion/shot@2", newField: "v2" }),
    });
    const shot = { schema: "forge-motion/shot@1", id: "shot-010" };
    const { result, revision, steps } = migrateDryRun(shot, "forge-motion/shot@2");
    expect(result).toEqual({ schema: "forge-motion/shot@2", id: "shot-010", newField: "v2" });
    expect(steps).toEqual(["forge-motion/shot@1->forge-motion/shot@2"]);
    expect(revision).toBe(revisionOf(result));
    expect(shot.schema).toBe("forge-motion/shot@1"); // dry-run never mutates input
  });
  it("negative: unknown schema tag refuses mutation", () => {
    fail(() => migrateDryRun({ schema: "other/x@1" }, "forge-motion/shot@2"), "INVALID_SCHEMA");
    fail(() => migrateDryRun({ schema: "forge-motion/cut@1" }, "forge-motion/cut@9"), "UNSUPPORTED_PROFILE");
  });
  it("identity migration roundtrips the accepted revision", () => {
    const shot = { schema: "forge-motion/shot@1", id: "shot-010" };
    const { result, revision, steps } = migrateDryRun(shot, "forge-motion/shot@1");
    expect(steps).toEqual([]);
    expect(revision).toBe(revisionOf(shot));
    expect(result).toEqual(shot);
  });
});
