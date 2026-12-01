import type { PluginContext, WorkspaceIOPort } from "@warpgogol/forge/sdk";

/** Minimal fake workspace IO — in-memory file map for command/unit tests. */
export function fakeWorkspace(files: Record<string, string>): WorkspaceIOPort {
  const store = new Map(Object.entries(files));
  return {
    readFile: async (p) => {
      const v = store.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return v;
    },
    writeFile: async (p, c) => void store.set(p, c),
    writeFileBytes: async (p, c) => void store.set(p, Buffer.from(c).toString("latin1")),
    exists: async (p) => store.has(p),
    // mirrors the real workspace port: readdir semantics — bare entry names,
    // pattern argument accepted by the type but not applied server-side.
    list: async (dir) =>
      [...new Set(
        [...store.keys()]
          .filter((k) => k.startsWith(dir))
          .map((k) => k.slice(dir.length).replace(/^\//, "").split("/")[0]!),
      )],
    readlink: async () => {
      throw new Error("readlink unsupported in fake workspace");
    },
    symlink: async () => {
      throw new Error("symlink unsupported in fake workspace");
    },
    unlink: async (p) => void store.delete(p),
    readFileBytes: async (p) => {
      const v = store.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return new TextEncoder().encode(v);
    },
    rename: async (from, to) => {
      const v = store.get(from);
      if (v === undefined) throw new Error(`ENOENT: ${from}`);
      store.set(to, v);
      store.delete(from);
    },
    rm: async (p) => void store.delete(p),
    stat: async (p) => {
      const v = store.get(p);
      if (v === undefined) throw new Error(`ENOENT: ${p}`);
      return { size: v.length, mtimeMs: 0, isDirectory: false };
    },
    readdir: async (dir) =>
      [...store.keys()]
        .filter((k) => k.startsWith(dir))
        .map((k) => ({ name: k.slice(dir.length).replace(/^\//, "").split("/")[0]!, isFile: true, isDirectory: false })),
    mkdir: async () => undefined,
  };
}

export function fakeCtx(overrides: Partial<PluginContext> = {}): PluginContext {
  return {
    workspace: fakeWorkspace({}),
    evidence: { consult: async () => ({ hit: false }) },
    contracts: { registerNode: () => ({ ok: true }) },
    bindings: { get: () => undefined, require: () => { throw new Error("binding absent"); } },
    git: { exec: async () => "" },
    process: { spawn: async () => ({ stdout: "", stderr: "", exitCode: 127 }) },
    network: { fetch: async () => ({ status: 0, body: "" }) },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    paths: { resolve: (...p) => p.join("/"), root: () => "/" },
    env: { get: () => undefined, declared: () => false },
    forgeState: { journal: { tail: async () => [], size: async () => 0 } },
    primaryState: fakeWorkspace({}),
    cacheClone: fakeWorkspace({}),
    ...overrides,
  } as PluginContext;
}
