/*
<MODULE_CONTRACT>
<purpose>Ensure a .gitignore entry exists — idempotent, line-exact, append-only.
Generated-artifact writers (skills tree, forge state) use this so generated
output never counts as worktree dirt. Never reorders or rewrites existing lines.</purpose>
<CHANGE_SUMMARY><item>RFC-1648 WP-5-depth: initial — skills-tree untracking support.</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { join } from "node:path";

/** Ensure `entry` appears as a line in `<workspaceRoot>/.gitignore`; returns true when added. */
export function ensureGitignoreEntry(
  workspaceRoot: string,
  entry: string,
): boolean {
  const gitignorePath = join(workspaceRoot, ".gitignore");
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, `${entry}\n`, "utf8");
    return true;
  }
  const existing = readFileSync(gitignorePath, "utf8");
  if (existing.split("\n").some((line) => line.trim() === entry)) return false;
  const sep = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
  appendFileSync(gitignorePath, `${sep}${entry}\n`, "utf8");
  return true;
}

/**
 * Whether `relDir` holds git-tracked files — a repository that versions a
 * generated tree (e.g. `.agents/skills/`) has opted out of the untracked
 * default, and an ignore entry would only hide its new files.
 */
export function hasTrackedFiles(
  workspaceRoot: string,
  relDir: string,
): boolean {
  try {
    const out = execFileSync("git", ["ls-files", "--", relDir], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim().length > 0;
  } catch {
    return false;
  }
}
