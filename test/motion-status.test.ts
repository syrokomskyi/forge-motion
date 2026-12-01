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

  it("fails closed when the spec record is absent", async () => {
    const ctx = fakeCtx({ workspace: fakeWorkspace({}) });
    const res = await command.run(ctx, {});
    expect(res.status).toBe("fail");
  });
});
