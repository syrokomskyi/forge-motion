/*
<MODULE_CONTRACT>
<purpose>M11-T01 — capability registry and deterministic routing within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M11-T01 — capability registry and deterministic routing.
 * The registry distinguishes declared capabilities from probed (tested) ones:
 * an adapter enters `tested` only by a real probe() of the exact executable.
 * Resolution filters hard constraints first (exact profile, probed support,
 * network/paid restrictions, fixture-only adapters barred from production),
 * scores only allowed candidates on declared estimates, and breaks ties by
 * adapter ID — so routing is reproducible for identical inputs.
 */
import { MotionError } from "../errors.js";
import type { Hash, Id, Profile } from "../domain/records.js";

export interface Capability {
  id: Id;
  profiles: ReadonlyArray<Profile>;
  network: boolean;
  paid: boolean;
  tested: boolean;
  toolHash: Hash;
}

export interface MotionAdapterLike {
  id: Id;
  version: string;
  probe(): Promise<{ ok: boolean; capabilities: Capability[]; missing?: string }>;
}

export interface AdapterEntry {
  adapter: MotionAdapterLike;
  declared: Capability[];
  probed: Capability[] | null; // null = not yet probed (declared ≠ tested)
  fixture: boolean;
  estimates: { quality?: number; time?: number; cost?: number }; // declared, normalized 0–10
}

export interface RouteConstraints {
  profile: Profile;
  allowNetwork: boolean;
  paidAuthorized: boolean;
  mode: "production" | "fixture";
  prefer?: Partial<Record<"quality" | "time" | "cost", number>>; // weights default 1
}

export class AdapterRegistry {
  private entries = new Map<Id, AdapterEntry>();

  register(adapter: MotionAdapterLike, declared: Capability[], opts?: { fixture?: boolean; estimates?: AdapterEntry["estimates"] }): void {
    if (this.entries.has(adapter.id)) throw new MotionError("INVALID_SCHEMA", `adapter ${adapter.id} already registered`);
    for (const c of declared)
      if (c.id !== adapter.id) throw new MotionError("INVALID_SCHEMA", `capability ${c.id} does not belong to adapter ${adapter.id}`);
    this.entries.set(adapter.id, {
      adapter,
      declared: declared.map((c) => ({ ...c, tested: false })),
      probed: null,
      fixture: opts?.fixture ?? false,
      estimates: opts?.estimates ?? {},
    });
  }

  /** Probe the exact executable/version. A missing binary is reported as
   *  untested, never silently treated as supported. */
  async probe(id: Id): Promise<Capability[]> {
    const e = this.entries.get(id);
    if (!e) throw new MotionError("MISSING_CAPABILITY", `adapter ${id} not registered`);
    const r = await e.adapter.probe();
    e.probed = r.ok ? r.capabilities.map((c) => ({ ...c, tested: true })) : [];
    return e.probed;
  }

  /** Candidates passing all hard constraints, deterministically ranked. */
  resolve(req: RouteConstraints): Capability[] {
    const candidates: Array<{ cap: Capability; entry: AdapterEntry }> = [];
    for (const e of this.entries.values()) {
      if (req.mode === "production" && e.fixture) continue; // fixture IDs never route in production
      const caps = e.probed ?? [];
      for (const cap of caps) {
        if (!cap.tested) continue; // declared-only never routes
        if (!cap.profiles.some((p) => profileEqual(p, req.profile))) continue;
        if (cap.network && !req.allowNetwork) continue;
        if (cap.paid && !req.paidAuthorized) continue;
        candidates.push({ cap, entry: e });
      }
    }
    if (!candidates.length)
      throw new MotionError("MISSING_CAPABILITY", `no probed adapter serves profile ${profileLabel(req.profile)} within constraints`);
    const w = { quality: 1, time: 1, cost: 1, ...req.prefer };
    const score = (e: AdapterEntry): number =>
      (e.estimates.quality ?? 0) * w.quality - (e.estimates.time ?? 0) * w.time - (e.estimates.cost ?? 0) * w.cost;
    candidates.sort((a, b) => score(b.entry) - score(a.entry) || a.cap.id.localeCompare(b.cap.id));
    return candidates.map((c) => c.cap);
  }

  entry(id: Id): AdapterEntry {
    const e = this.entries.get(id);
    if (!e) throw new MotionError("MISSING_CAPABILITY", `adapter ${id} not registered`);
    return e;
  }
}

export function profileEqual(a: Profile, b: Profile): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.sample_rate === b.sample_rate &&
    a.channels === b.channels &&
    a.color === b.color &&
    a.alpha === b.alpha &&
    a.rate.num === b.rate.num &&
    a.rate.den === b.rate.den &&
    a.pixel_aspect.num === b.pixel_aspect.num &&
    a.pixel_aspect.den === b.pixel_aspect.den
  );
}

export const profileLabel = (p: Profile): string => `${p.width}x${p.height}@${p.rate.num}/${p.rate.den} ${p.color}`;
