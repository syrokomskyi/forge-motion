import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MotionError } from "../src/errors.js";
import { buildBackupManifest, checkRights, containedPath, openScope, ScopedBlobStore, verifyRestore } from "../src/media/store.js";
import { buildEnv, checkArgv, runApproved } from "../src/security/exec.js";
import { checkBodySize, checkCsrf, checkHost, checkLoopbackBind, checkOrigin, issueSession, resolveStreamPath } from "../src/security/http.js";
import type { Scope } from "../src/domain/records.js";

const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const dir = mkdtempSync(join(tmpdir(), "fm-store-"));
const fail = (fn: () => unknown, code: string) => {
  try {
    fn();
    expect.unreachable("expected MotionError");
  } catch (e) {
    expect((e as MotionError).code).toBe(code);
  }
};

describe("M08-T01 scoped blob store", () => {
  const store = new ScopedBlobStore(dir, scope);
  const bytes = new TextEncoder().encode("frame-blob-bytes");
  const blob = store.publish(bytes, "application/octet-stream");
  it("positive: published bytes rehash-verified on read", () => {
    expect(blob.bytes).toBe(String(bytes.length));
    expect(store.read(blob)).toEqual(bytes);
    expect(store.has(blob.hash)).toBe(true);
  });
  it("negative: tampered object errors on read", () => {
    const target = join(dir, "objects", "project", "warpgogol-ad", blob.hash);
    writeFileSync(target, "tampered!");
    fail(() => store.read(blob), "HASH_MISMATCH");
    writeFileSync(target, bytes); // restore
  });
  it("contract ScopedStore.verify — boolean probe, never throws across the query", () => {
    expect(store.verify(blob)).toBe(true); // intact object verifies
    const absent = { hash: "0".repeat(64), bytes: "4", media_type: "application/octet-stream" };
    expect(store.verify(absent)).toBe(false); // absent answers false, not a throw
    const target = join(dir, "objects", "project", "warpgogol-ad", blob.hash);
    writeFileSync(target, "tampered!");
    expect(store.verify(blob)).toBe(false); // tampered answers false
    writeFileSync(target, bytes); // restore
    expect(store.verify(blob)).toBe(true);
  });
  it("negative: path traversal and cross-scope denied", () => {
    fail(() => containedPath(dir, "../escape"), "INVALID_SCHEMA");
    fail(() => containedPath(dir, "/abs/path"), "INVALID_SCHEMA");
    fail(() => containedPath(dir, "a//b"), "INVALID_SCHEMA");
    fail(() => openScope(dir, { kind: "client", id: "other" }, scope), "DENIED");
    expect(() => openScope(dir, scope, scope)).not.toThrow();
    fail(() => openScope(dir, scope, { kind: "public", id: "lib" }), "DENIED"); // no public grant
    expect(() => openScope(dir, scope, { kind: "public", id: "lib" }, true)).not.toThrow();
  });
});

describe("M08-T02 rights", () => {
  const cleared = { status: "cleared", basis: "own", transfer_allowed: true, release_allowed: true } as const;
  const unknown = { status: "unknown", basis: "", transfer_allowed: false, release_allowed: false } as const;
  const restricted = { status: "restricted", basis: "cc-nd", transfer_allowed: false, release_allowed: true } as const;
  it("cleared fixture passes all actions; unknown blocks release/transfer", () => {
    checkRights(cleared, "read"); checkRights(cleared, "transfer"); checkRights(cleared, "release");
    checkRights(unknown, "read");
    fail(() => checkRights(unknown, "release"), "RIGHTS_UNKNOWN");
    fail(() => checkRights(unknown, "transfer"), "RIGHTS_UNKNOWN");
    fail(() => checkRights(restricted, "transfer"), "DENIED");
  });
});

describe("M08-T03 backup and restore", () => {
  it("positive: restored scope verifies every manifest hash", () => {
    const src = new ScopedBlobStore(dir, scope);
    const b1 = src.publish(new TextEncoder().encode("a"), "x");
    const b2 = src.publish(new TextEncoder().encode("b"), "x");
    const manifest = buildBackupManifest(scope, [b1, b2, b1]);
    expect(manifest.entries).toHaveLength(2);
    const dir2 = mkdtempSync(join(tmpdir(), "fm-restore-"));
    const dst = new ScopedBlobStore(dir2, scope);
    dst.publish(new TextEncoder().encode("a"), "x");
    dst.publish(new TextEncoder().encode("b"), "x");
    expect(verifyRestore(manifest, dst)).toEqual({ verified: 2 });
    rmSync(dir2, { recursive: true, force: true });
  });
  it("negative: missing unique original blocks recovery", () => {
    const manifest = buildBackupManifest(scope, [{ hash: "f".repeat(64), bytes: "3", media_type: "x" }]);
    const dir3 = mkdtempSync(join(tmpdir(), "fm-empty-"));
    fail(() => verifyRestore(manifest, new ScopedBlobStore(dir3, scope)), "UNRESOLVED_REF");
    rmSync(dir3, { recursive: true, force: true });
  });
});

describe("M09-T02 process boundary", () => {
  it("positive: approved argv executes (echo)", async () => {
    const r = await runApproved({ binary: "echo", argvPrefix: ["hello"] }, ["hello", "world"]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("hello world");
  });
  it("negative: shell metachars and off-prefix argv denied", async () => {
    fail(() => checkArgv(["a;rm -rf /"]), "DENIED");
    fail(() => checkArgv(["$(id)"]), "DENIED");
    fail(() => checkArgv(["/etc/passwd"], { workDir: "/work" }), "DENIED");
    fail(() => void runApproved({ binary: "echo", argvPrefix: ["hello"] }, ["bye"]), "DENIED");
  });
  it("env redaction: only allowlisted keys pass", () => {
    const env = buildEnv(["PATH"]);
    expect(Object.keys(env)).toEqual(process.env.PATH ? ["PATH"] : []);
    expect(env).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
  });
  it("missing binary reports MISSING_CAPABILITY", async () => {
    await expect(runApproved({ binary: "definitely-not-a-binary-xyz" }, [])).rejects.toMatchObject({ code: "MISSING_CAPABILITY" });
  });
});

describe("M09-T03 local browser security", () => {
  const { token } = issueSession();
  it("loopback bind + host/origin/csrf validators", () => {
    checkLoopbackBind("127.0.0.1");
    fail(() => checkLoopbackBind("0.0.0.0"), "DENIED");
    checkHost("127.0.0.1:8787", "127.0.0.1:8787");
    fail(() => checkHost("evil.example", "127.0.0.1:8787"), "DENIED");
    checkOrigin(undefined, "127.0.0.1:8787");
    checkOrigin("http://127.0.0.1:8787", "127.0.0.1:8787");
    fail(() => checkOrigin("https://evil.example", "127.0.0.1:8787"), "DENIED");
    checkCsrf(token, token);
    fail(() => checkCsrf("wrong", token), "DENIED");
    fail(() => checkCsrf(undefined, token), "DENIED");
    checkBodySize(1024);
    fail(() => checkBodySize(16 * 1024 * 1024), "DENIED");
  });
  it("artifact streaming stays under the media root", () => {
    const ok = resolveStreamPath(dir, "objects/project/x/file.mp4");
    expect(ok.startsWith(dir)).toBe(true);
    fail(() => resolveStreamPath(dir, "../../etc/passwd"), "INVALID_SCHEMA"); // pkg-health-10: traversal attack fixture, never resolved as a package path
  });
});
