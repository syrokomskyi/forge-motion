/*
<MODULE_CONTRACT>
<purpose>Regression evidence: flow.push skips branch lines with no local
branch instead of scanning an empty range. The digest seeds a missing local
as "" — before the fix, "" passed the null check into scanVerifierTrailers
and every repository without a local main refused FLOW-PUSH-13 on its
first push (hit bootstrapping the standalone forge repository).</purpose>
<non-goals>
  <item>No remote-side ref verification — the daemon fixture only proves the push accepted.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>2026-12-01: empty-local-line regression coverage for the verifier-trailer scan</item>
</CHANGE_SUMMARY>
*/

import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { collectDigest } from "../digest.ts";
import { pushFlow } from "../handlers/flow-push.ts";
import { gitExec, initRepoWithOrigin } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
}, 20_000);

describe("flow.push verifier-trailer scan with a missing local branch line", () => {
  it("a repository without a local main pushes develop — no FLOW-PUSH-13 empty-range refusal", async () => {
    const { repo } = await initRepoWithOrigin(dirs, { prefix: "push-empty-range-" });
    await gitExec(repo, ["checkout", "develop"]);
    await gitExec(repo, ["branch", "-D", "main"]);
    await writeFile(join(repo, "work.txt"), "w\n");
    await gitExec(repo, ["add", "work.txt"]);
    await gitExec(repo, ["commit", "-m", "add work.txt"]);

    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    expect(digest.main.local).toBe("");

    const result = await pushFlow(repo, ambientIo, { digest: digest.digestId, dryRun: false });
    expect(result.diagnostics.some((d) => d.ruleId === "FLOW-PUSH-13")).toBe(false);
    expect(result.pushed).toBe(true);
  }, 120_000);
});
