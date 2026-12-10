/*
<MODULE_CONTRACT>
<purpose>contract — M11-T03 — adapter conformance harness within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M11-T03 — adapter conformance harness.
 * The same core assertions run against the fixture adapter and at least one
 * real adapter: probe reports the exact binary/version, render returns a
 * verifiable artifact + receipt, error mapping uses the typed vocabulary,
 * and cancellation aborts cleanly. Passing here is what certifies a real
 * capability — a mock-only run certifies nothing.
 */
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { err, ok, type Result } from "../../src/errors.js";
import { snapshotHash } from "../../src/production/snapshot.js";
import { runAdapter, type MotionAdapter } from "../../src/adapters/executor.js";
import type { Capability } from "../../src/adapters/registry.js";
import type { ScopedBlobStore } from "../../src/media/store.js";
import type { AdapterResult, Profile, RenderRequest, Scope, Snapshot } from "../../src/domain/records.js";

export interface ConformanceHarness {
  name: string;
  adapter: MotionAdapter;
  profile: Profile;
}

export function makeRequest(job: string, scope: Scope, profile: Profile, stagingRel: { source: string; outputDir: string }): RenderRequest {
  const snapshot: Snapshot = {
    scope,
    inputs: [{ id: "shot-conformance", revision: "a".repeat(64) }],
    source_hashes: ["b".repeat(64)],
    adapter: "pending",
    adapter_version: "0",
    tool_hash: "c".repeat(64),
    environment_hash: "d".repeat(64),
    options_hash: "e".repeat(64),
    profile,
    dependencies: [],
  };
  const snapshotHash_ = snapshotHash(snapshot);
  return {
    job, snapshot, snapshotHash: snapshotHash_, source: stagingRel.source,
    outputDir: stagingRel.outputDir, frameRange: { start: "0", end: "12" }, authorization: "f".repeat(64),
  };
}

/** Core contract assertions — the harness returns findings, the caller's
 *  test framework asserts on them. */
export async function runContract(h: ConformanceHarness, deps: { store: ScopedBlobStore; stagingRoot: string }): Promise<string[]> {
  const failures: string[] = [];
  const check = (cond: boolean, msg: string) => {
    if (!cond) failures.push(`${h.name}: ${msg}`);
  };

  // probe: exact binary reported, tested capability returned
  const probe = await h.adapter.probe();
  check(probe.ok, "probe failed — capability not certified");
  check(probe.capabilities.some((c) => c.tested), "probe returned no tested capability");
  check(h.adapter.version !== "unknown" && h.adapter.version.length > 0, "probe did not identify version");

  // render: returns artifact + receipt that verify byte-exact
  mkdirSync(`${deps.stagingRoot}/in`, { recursive: true });
  writeFileSync(`${deps.stagingRoot}/in/shot.src`, `conformance-source-${h.name}`);
  const scope: Scope = { kind: "project", id: "warpgogol-ad" };
  const req = makeRequest(`job-${h.name}-1`, scope, h.profile, {
    source: "in/shot.src", outputDir: `out-${h.name}-1`,
  });
  const res = await runAdapter(h.adapter, req, new AbortController().signal, deps);
  check(res.ok, `render failed: ${res.ok ? "" : res.error.code} ${res.ok ? "" : res.error.message}`);
  if (res.ok) {
    check(res.value.artifact.hash.length === 64, "artifact hash is not a sha256 hex digest");
    check(res.value.receipt.snapshot === req.snapshotHash, "receipt snapshot does not bind request snapshot");
    check(res.value.receipt.environment === req.snapshot.environment_hash, "receipt environment does not bind snapshot environment");
    check(deps.store.has(res.value.artifact.hash), "published artifact absent from scoped store");
    const reread = deps.store.read(res.value.artifact); // rehash inside read
    check(reread.length === Number(res.value.artifact.bytes), "published bytes do not round-trip");
  }

  // error mapping: unsupported profile is a typed UNSUPPORTED_PROFILE, not a crash
  const badProfile: Profile = { ...h.profile, width: 8192, height: 8192 };
  const badReq = makeRequest(`job-${h.name}-2`, req.snapshot.scope, badProfile, { source: "in/shot.src", outputDir: `out-${h.name}-2` });
  const bad = await runAdapter(h.adapter, badReq, new AbortController().signal, deps);
  check(!bad.ok, "unsupported profile did not fail");
  if (!bad.ok) check(bad.error.code === "UNSUPPORTED_PROFILE" || bad.error.code === "IO_FAILED", `unsupported profile mapped to ${bad.error.code}`);

  // cancellation: aborted signal cannot dispatch
  const ctl = new AbortController();
  ctl.abort();
  const cancelled = await runAdapter(h.adapter, makeRequest(`job-${h.name}-3`, req.snapshot.scope, h.profile, { source: "in/shot.src", outputDir: `out-${h.name}-3` }), ctl.signal, deps);
  check(!cancelled.ok && cancelled.error.code === "CANCELLED", "aborted signal did not map to CANCELLED");

  return failures;
}

/** Deterministic fixture adapter — certifies the harness itself; flagged
 *  fixture so the registry refuses it in production routing. */
export class FixtureAdapter implements MotionAdapter {
  readonly id = "fixture-synth";
  version = "0.0.0-fixture";
  async probe() {
    return {
      ok: true,
      capabilities: [{ id: this.id, profiles: [], network: false, paid: false, tested: true, toolHash: "f".repeat(64) } as Capability],
    };
  }
  async render(request: RenderRequest, signal: AbortSignal): Promise<Result<AdapterResult>> {
    if (signal.aborted) return err("CANCELLED", "aborted");
    const profile = request.snapshot.profile;
    if (profile.width > 4096) return err("UNSUPPORTED_PROFILE", `fixture refuses ${profile.width}x${profile.height}`);
    const payload = createHash("sha256")
      .update(`fixture:${request.job}:${request.snapshotHash}`)
      .digest();
    const out = `${request.outputDir}/output.mp4`;
    mkdirSync(request.outputDir, { recursive: true });
    writeFileSync(out, payload);
    const hash = createHash("sha256").update(payload).digest("hex");
    return ok({
      artifact: { hash, bytes: String(payload.length), media_type: "video/mp4" },
      receipt: {
        schema: "forge-motion/receipt@1", id: `rcpt-${request.job}`, scope: request.snapshot.scope,
        snapshot: request.snapshotHash,
        artifact: { hash, bytes: String(payload.length), media_type: "video/mp4" },
        adapter: this.id, adapter_version: this.version,
        environment: request.snapshot.environment_hash,
        elapsed_ms: "1", cost_minor: null, reproducibility: "R4",
        receipt_profile: profile,
      } as AdapterResult["receipt"],
      logHash: createHash("sha256").update("fixture-log").digest("hex"),
    });
  }
}
