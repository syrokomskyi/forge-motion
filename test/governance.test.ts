import { describe, expect, it } from "vitest";

import { createGovernancePort, type MotionGrant } from "../src/integration/governance.ts";
import { fakeCtx } from "./helpers.ts";

const grant = (over: Partial<MotionGrant> = {}): MotionGrant => ({
  principal: "human:syrokomskyi",
  scope: { kind: "project", id: "warpgogol-ad" },
  actions: ["read", "render"],
  expiresAt: "2099-01-01T00:00:00Z",
  authorityReceipt: "sha256:receipt",
  ...over,
});

describe("GovernancePort.authorize", () => {
  const port = createGovernancePort(fakeCtx());
  const now = new Date("2026-12-01T00:00:00Z");

  it("denies absent grant (fail-closed)", () => {
    const r = port.authorize({ grant: undefined, action: "render", now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("DENIED");
  });

  it("denies expired grant", () => {
    const r = port.authorize({ grant: grant({ expiresAt: "2020-01-01T00:00:00Z" }), action: "read", now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("DENIED");
  });

  it("denies action outside grant", () => {
    const r = port.authorize({ grant: grant(), action: "release", now });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("DENIED");
  });

  it("returns authority receipt for a covered action", () => {
    const r = port.authorize({ grant: grant(), action: "render", now });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.authorityReceipt).toBe("sha256:receipt");
  });
});

describe("GovernancePort.principal", () => {
  it("derives trusted actor from host git identity, not payload", async () => {
    const ctx = fakeCtx({ git: { exec: async () => "syrokomskyi\n" } });
    const r = await createGovernancePort(ctx).principal();
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual({ id: "human:syrokomskyi", kind: "human" });
  });

  it("fails closed on empty host identity", async () => {
    const r = await createGovernancePort(fakeCtx()).principal();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("DENIED");
  });
});
