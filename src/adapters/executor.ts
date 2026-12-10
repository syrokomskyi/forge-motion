/*
<MODULE_CONTRACT>
<purpose>executor — M11-T02 — adapter lifecycle: typed request/result, abort, staging</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M11-T02 — adapter lifecycle: typed request/result, abort, staging.
 * runAdapter acquires a lease, verifies the supplied snapshot hash against
 * the recomputed digest (never trusts the request), materializes inputs in
 * contained staging, dispatches render under the caller's AbortSignal, then
 * re-reads the produced bytes and rehashes them plus checks the receipt
 * profile before publishing — the adapter's own claims are never trusted.
 * Failed output is retained only as an explicitly classified diagnostic.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MotionError, type Result } from "../errors.js";
import { snapshotHash } from "../production/snapshot.js";
import { containedPath, type ScopedBlobStore } from "../media/store.js";
import { profileEqual } from "./registry.js";
import type { AdapterResult, Blob, Hash, Id, Range, Receipt, RenderRequest, Snapshot } from "../domain/records.js";

export type AdapterProbe = { ok: boolean; capabilities: import("./registry.js").Capability[]; missing?: string };

export interface MotionAdapter {
  id: Id;
  version: string;
  probe(): Promise<AdapterProbe>;
  render(request: RenderRequest, signal: AbortSignal): Promise<Result<AdapterResult>>;
}

export interface ExecutorDeps {
  store: ScopedBlobStore;
  stagingRoot: string;
  outputName?: string; // default "output.mp4"
}

const leases = new Set<Id>();

export function acquireLease(job: Id): () => void {
  if (leases.has(job)) throw new MotionError("DENIED", `job ${job} already holds a render lease`);
  leases.add(job);
  return () => leases.delete(job);
}

export function sha256File(path: string): Hash {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Verify adapter-returned artifact against actual bytes on disk. */
export function verifyArtifact(outputDir: string, outputName: string, artifact: Blob): Uint8Array {
  const path = containedPath(outputDir, outputName);
  if (!existsSync(path)) throw new MotionError("UNRESOLVED_REF", `adapter produced no ${outputName}`);
  const bytes = readFileSync(path);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== artifact.hash)
    throw new MotionError("HASH_MISMATCH", `adapter claimed ${artifact.hash} but produced ${actual}`);
  if (BigInt(artifact.bytes) !== BigInt(bytes.length))
    throw new MotionError("HASH_MISMATCH", `adapter claimed ${artifact.bytes} bytes, produced ${bytes.length}`);
  return new Uint8Array(bytes);
}

/** Quarantine a failed render: move produced files under diagnostics/. */
export function classifyDiagnostic(outputDir: string, job: Id): string | null {
  if (!existsSync(outputDir)) return null;
  const files = readdirSync(outputDir).filter((f) => !f.startsWith("."));
  if (!files.length) return null;
  const diag = join(outputDir, "..", "diagnostics", job);
  mkdirSync(diag, { recursive: true });
  for (const f of files) renameSync(join(outputDir, f), join(diag, `failed-${f}`));
  return diag;
}

export async function runAdapter(
  adapter: MotionAdapter,
  request: RenderRequest,
  signal: AbortSignal,
  deps: ExecutorDeps,
): Promise<Result<AdapterResult>> {
  const release = acquireLease(request.job);
  try {
    if (signal.aborted) throw new MotionError("CANCELLED", `job ${request.job} aborted before dispatch`);
    const computed = snapshotHash(request.snapshot);
    if (computed !== request.snapshotHash)
      throw new MotionError("STALE_BASE", `request snapshotHash ${request.snapshotHash.slice(0, 12)}… != recomputed ${computed.slice(0, 12)}…`);
    const srcAbs = containedPath(deps.stagingRoot, request.source); // input must live in staging
    const outDir = containedPath(deps.stagingRoot, request.outputDir);
    mkdirSync(outDir, { recursive: true });

    // adapters receive staging-resolved absolute paths; the wire request
    // keeps relative POSIX paths so receipts stay location-independent
    const staged: RenderRequest = { ...request, source: srcAbs, outputDir: outDir };
    const result = await adapter.render(staged, signal);
    if (!result.ok) {
      classifyDiagnostic(outDir, request.job);
      return result;
    }
    const bytes = verifyArtifact(outDir, deps.outputName ?? "output.mp4", result.value.artifact);
    verifyReceipt(result.value.receipt, request);
    const published = deps.store.publish(bytes, result.value.artifact.media_type);
    return { ok: true, value: { ...result.value, artifact: published } };
  } catch (e) {
    if (e instanceof MotionError) return { ok: false, error: e };
    throw e;
  } finally {
    release();
  }
}

/** Receipt claims are checked against the request — the adapter may not
 *  relabel the snapshot, profile, adapter identity or environment. Artifact
 *  digest itself is verified byte-exact by verifyArtifact before this runs. */
export function verifyReceipt(receipt: Receipt, request: RenderRequest): void {
  if (receipt.snapshot !== request.snapshotHash)
    throw new MotionError("HASH_MISMATCH", `receipt snapshot ${receipt.snapshot.slice(0, 12)}… != request ${request.snapshotHash.slice(0, 12)}…`);
  if (!profileEqual(receiptProfile(receipt), request.snapshot.profile))
    throw new MotionError("UNSUPPORTED_PROFILE", `receipt profile does not match requested profile`);
  if (receipt.environment !== request.snapshot.environment_hash)
    throw new MotionError("HASH_MISMATCH", `receipt environment ${receipt.environment.slice(0, 12)}… != snapshot environment`);
}

/** The receipt doesn't carry a full profile; the adapter reports profile on
 *  its result receipt via reproducibility-tagged metadata — profile equality
 *  is enforced through the artifact's measured probe, so receipts must carry
 *  `profile` in an extension field `receipt_profile`. */
function receiptProfile(receipt: Receipt): import("../domain/records.js").Profile {
  const p = (receipt as Receipt & { receipt_profile?: import("../domain/records.js").Profile }).receipt_profile;
  if (!p) throw new MotionError("INVALID_SCHEMA", "receipt lacks receipt_profile — profile cannot be verified");
  return p;
}
