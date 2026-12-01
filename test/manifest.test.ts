import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";
import { loadPlugin, PluginLoadError, verifyManifest } from "@warpgogol/forge/sdk/loader";

const PLUGIN_DIR = new URL("..", import.meta.url).pathname;

describe("forge.plugin.yaml manifest", () => {
  it("passes the real SDK manifest verification", () => {
    const raw = parseYaml(readFileSync(join(PLUGIN_DIR, "forge.plugin.yaml"), "utf8"));
    const manifest = verifyManifest(raw, PLUGIN_DIR);
    expect(manifest.id).toBe("forge-motion");
    expect(manifest.forgeRange).toBe(">=10.13.0");
    expect(manifest.capabilities.gitMutation).toBe(false);
  });

  it("loads the built plugin through the real loader and registers motion.status", async () => {
    const loaded = await loadPlugin(PLUGIN_DIR, PLUGIN_DIR, { workspaceRoot: PLUGIN_DIR });
    expect(loaded.manifest.id).toBe("forge-motion");
    expect(loaded.commands.map((c) => c.id)).toContain("motion.status");
    expect(loaded.ctx.workspace).toBeDefined();
  });

  it("fails closed on unsupported forgeRange", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "fm-badrange-"));
    cpSync(PLUGIN_DIR, tmp, { recursive: true });
    const manifestPath = join(tmp, "forge.plugin.yaml");
    writeFileSync(
      manifestPath,
      readFileSync(manifestPath, "utf8").replace('>=10.13.0', '>=99.0.0'),
    );
    await expect(loadPlugin(tmp, tmp, { workspaceRoot: tmp })).rejects.toMatchObject({
      name: "PluginLoadError",
      kind: "forgerange-violation",
    } satisfies Partial<PluginLoadError>);
  });
});
