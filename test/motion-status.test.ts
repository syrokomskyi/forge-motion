import { describe, expect, it } from "vitest";

import command from "../src/commands/motion-status.ts";
import { fakeCtx, fakeWorkspace } from "./helpers.ts";

const SPEC = `
schema: forge/spec@1
id: forge-motion
status: accepted
version: "2.0.0"
reviewers: [human:syrokomskyi]
rfcs:
  - {id: M00, materializedAs: RFC-0001, wave: 1}
  - {id: M01, materializedAs: RFC-0002, wave: 1}
  - {id: M24, wave: 5}
`;

const BINDING = `
status: audited
forge_commit: deadbeef
ports:
  package: {status: supported}
  authority: {status: gap-motion}
`;


const CHECKPOINT = `
schema: forge-motion/session@1
status: awaiting-owner-gate
verified_tasks:
  - M00-T01  # comment form
  - M00-T02
blocked_tasks:
  - M15-T04  # OWNER GATE comment should be stripped
  - M23-T04
next_safe_action: "test action"
`;

describe("motion.status", () => {
  it("passes with spec + binding present and reports the native map", async () => {
    const ctx = fakeCtx({
      workspace: fakeWorkspace({
        "docs/specs/forge-motion/forge-spec.yaml": SPEC,
        "docs/audits/forge-motion-core-binding.yaml": BINDING,
      }),
    });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("pass");
    const data = res.data as { spec: { status: string }; nativeIdMap: Record<string, string>; binding: { ports: Record<string, string> } };
    expect(data.spec.status).toBe("accepted");
    expect(data.nativeIdMap).toEqual({ M00: "RFC-0001", M01: "RFC-0002" });
    expect(data.binding.ports.authority).toBe("gap-motion");
  });

  it("surfaces checkpoint verification truth + blocked gate for resuming agents", async () => {
    const ctx = fakeCtx({
      workspace: fakeWorkspace({
        "docs/specs/forge-motion/forge-spec.yaml": SPEC,
        "docs/audits/forge-motion-core-binding.yaml": BINDING,
        "docs/sessions/forge-motion-2026-12-01-b0.checkpoint.yaml": CHECKPOINT,
      }),
    });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("pass");
    const data = res.data as { checkpoint: { status: string; verified: number; blocked: string[]; nextSafeAction: string } };
    expect(data.checkpoint.status).toBe("awaiting-owner-gate");
    expect(data.checkpoint.verified).toBe(2);
    expect(data.checkpoint.blocked).toEqual(["M15-T04", "M23-T04"]); // comments stripped
    expect(res.message).toContain("2 blocked");
  });

  it("degrades cleanly when no checkpoint exists", async () => {
    const ctx = fakeCtx({
      workspace: fakeWorkspace({
        "docs/specs/forge-motion/forge-spec.yaml": SPEC,
        "docs/audits/forge-motion-core-binding.yaml": BINDING,
      }),
    });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("pass");
    expect((res.data as { checkpoint: unknown }).checkpoint).toBeNull();
  });

  it("reports consumer mode when the spec record is absent", async () => {
    const ctx = fakeCtx({ workspace: fakeWorkspace({}) });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("pass");
    expect((res.data as { consumerMode: boolean }).consumerMode).toBe(true);
  });

  it("fails closed when a present spec record is corrupt", async () => {
    const ctx = fakeCtx({
      workspace: fakeWorkspace({ "docs/specs/forge-motion/forge-spec.yaml": "\tnot: [valid" }),
    });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("fail");
  });
});
