import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repoShaped } from "./verifier-git.ts";

describe("repoShaped — evidence-lock contamination discrimination", () => {
  it("a .git husk carrying only the forge/ lock fragment is not repo-shaped", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "reposhaped-test-"));
    try {
      // Contamination shape: `<dir>/.git` containing only the evidence-lock
      // machinery's own `forge/` fragment — created when a consult lock
      // materializes in a non-repo surface.
      await mkdir(path.join(root, ".git", "forge"), { recursive: true });
      expect(repoShaped(path.join(root, "fixture", "nested"))).toBe(false);
      expect(repoShaped(root)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a real gitdir (.git with HEAD) stays fail-closed repo-shaped", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "reposhaped-test-"));
    try {
      await mkdir(path.join(root, ".git"), { recursive: true });
      await writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
      expect(repoShaped(root)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a .git dir with forge/ plus any real git node stays repo-shaped", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "reposhaped-test-"));
    try {
      await mkdir(path.join(root, ".git", "forge"), { recursive: true });
      await writeFile(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
      expect(repoShaped(root)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a bare-repo signature is still repo-shaped", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "reposhaped-test-"));
    try {
      await mkdir(path.join(root, "objects"), { recursive: true });
      await mkdir(path.join(root, "refs"), { recursive: true });
      await writeFile(path.join(root, "HEAD"), "ref: refs/heads/main\n");
      expect(repoShaped(root)).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a plain non-repo surface is not repo-shaped", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "reposhaped-test-"));
    try {
      expect(repoShaped(root)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
