/*
<MODULE_CONTRACT>
<purpose>ensureGitignoreEntry idempotence and hasTrackedFiles detection of versioned generated trees.</purpose>
</MODULE_CONTRACT>
*/
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureGitignoreEntry, hasTrackedFiles } from "./gitignore-entry.ts";

const dirs: string[] = [];
afterEach(() =>
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })),
);
const repo = () => {
  const d = mkdtempSync(join(tmpdir(), "forge-gi-"));
  dirs.push(d);
  execFileSync("git", ["init", "-q"], { cwd: d });
  return d;
};

describe("gitignore-entry", () => {
  it("appends an entry once", () => {
    const d = repo();
    expect(ensureGitignoreEntry(d, ".agents/skills/")).toBe(true);
    expect(ensureGitignoreEntry(d, ".agents/skills/")).toBe(false);
    expect(readFileSync(join(d, ".gitignore"), "utf8")).toBe(
      ".agents/skills/\n",
    );
  });

  it("hasTrackedFiles sees a versioned tree and ignores an untracked one", () => {
    const d = repo();
    mkdirSync(join(d, ".agents/skills/x"), { recursive: true });
    writeFileSync(join(d, ".agents/skills/x/SKILL.md"), "# x\n");
    expect(hasTrackedFiles(d, ".agents/skills")).toBe(false);
    execFileSync("git", ["add", ".agents/skills"], { cwd: d });
    expect(hasTrackedFiles(d, ".agents/skills")).toBe(true);
  });

  it("hasTrackedFiles is false outside a git repository", () => {
    const d = mkdtempSync(join(tmpdir(), "forge-gi-nogit-"));
    dirs.push(d);
    expect(hasTrackedFiles(d, ".agents/skills")).toBe(false);
  });
});
