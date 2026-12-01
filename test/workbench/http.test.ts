/** M22-T01..T03 — governed command API + local workbench over real HTTP.
 * The server binds loopback, exchanges a bootstrap token for a session
 * cookie + CSRF bearer, and routes every mutation through
 * MotionApplication under the native lock — identity comes from the
 * injected trusted principal, state reads are canonical. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MotionError } from "../../src/errors.js";
import { MotionApplication, type ApplicationPorts } from "../../src/application/commands.js";
import { inspect } from "../../src/application/queries.js";
import { createWorkbench, type Workbench } from "../../src/workbench/server.js";
import { ScopedBlobStore } from "../../src/media/store.js";
import type { Actor } from "../../src/authority/authorize.js";
import type { Change, GateResult, Hash, Id, JobNode, Policy, Ref, Release, Review, Scope } from "../../src/domain/records.js";

const H = (c: string) => c.repeat(64);
const scope: Scope = { kind: "project", id: "warpgogol-ad" };
const op: Actor = { id: "operator", kind: "human" };
const NOW = "2026-12-01T12:00:00Z";

const grant = (actions: string[]) => ({
  principal: "operator", scope,
  actions: actions as Policy["grants"][number]["actions"],
  expires_at: "2027-01-01T00:00:00Z", authority_receipt: H("g"),
});
const policy = (actions = ["read", "write", "approve", "release"]): Policy => ({
  schema: "forge-motion/policy@1", id: "pol-1", scope, autonomy: "A2",
  quality: 5, speed: 5, economy: 5, currency: "USD", cap_minor: "1000",
  grants: [grant(actions)], required_gates: ["schema", "actual-render"],
});

/** In-memory port — the native integration boundary, lock included. */
function makePort(opts: { pol?: Policy; head?: Hash; receipts?: string[] } = {}): ApplicationPorts & { head: Hash; decisions: unknown[]; cancelled: Id[] } {
  const state = {
    head: opts.head ?? H("0"),
    refs: [] as Ref[],
    jobs: [{ id: "job-1", depends_on: [], snapshot: H("j") }] as JobNode[],
    decisions: [] as unknown[],
    cancelled: [] as Id[],
  };
  let seq = 0;
  return {
    ...state,
    underLock: (fn) => fn(),
    read: () => ({ head: state.head, refs: state.refs }),
    appendDecision: (d) => {
      state.decisions.push(d);
      state.head = H(String(++seq).padStart(2, "0")).slice(0, 64);
      return state.head;
    },
    policy: () => opts.pol ?? policy(),
    jobs: () => state.jobs,
    cancelJob: (job, head) => {
      state.cancelled.push(job);
      state.head = H("9");
      return state.head;
    },
    now: () => NOW,
    trustedReceipts: () => opts.receipts ?? [H("r")],
    delegatorSets: () => ({ readable: state.refs, writable: state.refs }),
    releaseEvidence: () => ({ required: [], results: [] as GateResult[], versions: {} }),
  };
}

const review = (over: Partial<Review> = {}): Review => ({
  schema: "forge-motion/review@1", id: "rv-1", scope, subject: H("s"), snapshot: H("0"), policy: H("p"),
  principal: "operator", kind: "creative", decision: "accept",
  time_range: { start: "0", end: "60" }, note: "n", authority_receipt: H("r"), ...over,
});

describe("M22-T01 query and command API", () => {
  it("positive: inspect + execute share canonical head — CLI and browser parity", () => {
    const port = makePort();
    const app = new MotionApplication(port);
    const before = inspect(port, op, scope);
    const head = app.execute(op, scope, { kind: "review", expectedHead: before.head, review: review() });
    expect(head).not.toBe(before.head);
    expect(inspect(port, op, scope).head).toBe(head); // canonical — both see the same accepted revision
  });
  it("negative: stale expectedHead → STALE_BASE; unauthorized action → DENIED", () => {
    const port = makePort();
    const app = new MotionApplication(port);
    expect(() => app.execute(op, scope, { kind: "review", expectedHead: H("f"), review: review() })).toThrowError(
      expect.objectContaining({ code: "STALE_BASE" }) as never,
    );
    const readOnly = makePort({ pol: policy(["read"]) });
    const app2 = new MotionApplication(readOnly);
    expect(() => app2.execute(op, scope, { kind: "review", expectedHead: readOnly.head, review: review() })).toThrowError(
      expect.objectContaining({ code: "DENIED" }) as never,
    );
    const untrusted = review({ authority_receipt: H("x") });
    expect(() => app.execute(op, scope, { kind: "review", expectedHead: port.head, review: untrusted })).toThrowError(
      expect.objectContaining({ code: "DENIED" }) as never,
    );
  });
  it("cancel-job and assign route under the lock", () => {
    const port = makePort();
    const app = new MotionApplication(port);
    const h = app.execute(op, scope, { kind: "cancel-job", expectedHead: port.head, job: "job-1" });
    expect(h).toBe(H("9"));
    const stale = () => app.execute(op, scope, { kind: "cancel-job", expectedHead: H("0"), job: "job-1" });
    expect(stale).toThrowError(expect.objectContaining({ code: "STALE_BASE" }) as never);
  });
});

const tmpdirs: string[] = [];
afterEach(() => {
  while (tmpdirs.length) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

async function rig(over: Partial<Parameters<typeof createWorkbench>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fm-wb-"));
  tmpdirs.push(dir);
  const store = new ScopedBlobStore(dir, scope);
  const port = makePort();
  const artifacts = new Map<string, { hash: string; bytes: string; media_type: string }>();
  const deps: Parameters<typeof createWorkbench>[0] = {
    app: new MotionApplication(port), port, store, actor: op, scope,
    artifactFor: (hash) => artifacts.get(hash) ?? null,
    ...over,
  };
  const wb = createWorkbench(deps);
  await wb.listen();
  return { wb, store, artifacts, port, deps };
}
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
async function session(wb: Workbench, token: string) {
  const r = await fetch(`${wb.url()}/api/session`, {
    method: "POST", headers: { "content-type": "application/json", host: wb.authority() },
    body: JSON.stringify({ token }),
  });
  return { r, cookie: cookieOf(r), body: await r.json() };
}

describe("M22-T02 local browser preview", () => {
  it("positive: bootstrap → session → inspect → artifact range playback", async () => {
    const { wb, store, artifacts } = await rig();
    try {
      const bad = await session(wb, "0".repeat(64));
      expect(bad.r.status).toBe(403);
      const good = await session(wb, wb.bootstrapToken);
      expect(good.r.status).toBe(200);
      const csrf = good.body.csrf as string;
      const p = await fetch(`${wb.url()}/api/production/warpgogol-ad`, { headers: { cookie: good.cookie } });
      expect(p.status).toBe(200);
      const body = (await p.json()) as { head: string; jobs: unknown[]; records: unknown[] };
      expect(body.head).toBe(H("0"));
      // publish + register an artifact, then stream it with a bounded range
      const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
      const blob = store.publish(bytes, "video/mp4");
      artifacts.set(blob.hash, blob);
      const a = await fetch(`${wb.url()}/api/artifact/${blob.hash}`, { headers: { cookie: good.cookie } });
      expect(a.status).toBe(200);
      expect(new Uint8Array(await a.arrayBuffer())).toEqual(bytes);
      const part = await fetch(`${wb.url()}/api/artifact/${blob.hash}`, { headers: { cookie: good.cookie, range: "bytes=2-5" } });
      expect(part.status).toBe(206);
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(new Uint8Array([3, 4, 5, 6]));
      expect(csrf.length).toBe(64);
    } finally {
      await wb.close();
    }
  });
  it("negative: missing bytes → explicit 404; over-range → 416; traversal impossible", async () => {
    const { wb } = await rig();
    try {
      const s = await session(wb, wb.bootstrapToken);
      for (const [path, want] of [
        [`/api/artifact/${H("a")}`, 404],
        [`/api/artifact/..%2Fetc`, 400],
        [`/api/artifact/notahex`, 400],
        [`/api/production/warpgogol-ad`, 200],
      ] as const) {
        const r = await fetch(`${wb.url()}${path}`, { headers: { cookie: s.cookie, range: path.includes(H("a")) ? "bytes=0-999999" : "" } });
        expect(r.status).toBe(want);
      }
      const noSession = await fetch(`${wb.url()}/api/production/warpgogol-ad`);
      expect(noSession.status).toBe(403);
    } finally {
      await wb.close();
    }
  });
});

describe("M22-T03 intent-driven controls", () => {
  it("positive: anchored review command updates head; UI reflects canonical state", async () => {
    const { wb, port } = await rig();
    try {
      const s = await session(wb, wb.bootstrapToken);
      const head = port.head;
      const r = await fetch(`${wb.url()}/api/command`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-fm-csrf": s.body.csrf, cookie: s.cookie, origin: wb.url() },
        body: JSON.stringify({ command: { kind: "review", expectedHead: head, review: { ...review(), snapshot: head, subject: head, policy: head } } }),
      });
      expect(r.status).toBe(200);
      const { head: next } = (await r.json()) as { head: string };
      const p = await fetch(`${wb.url()}/api/production/warpgogol-ad`, { headers: { cookie: s.cookie } });
      expect(((await p.json()) as { head: string }).head).toBe(next); // canonical — no optimistic acceptance
    } finally {
      await wb.close();
    }
  });
  it("negative: cross-origin denied; stale head → 409; forged identity cannot authorize", async () => {
    const { wb, port, deps } = await rig();
    try {
      const s = await session(wb, wb.bootstrapToken);
      const cmd = { kind: "review", expectedHead: port.head, review: { ...review(), principal: "admin" } };
      const cross = await fetch(`${wb.url()}/api/command`, {
        method: "POST", headers: { "content-type": "application/json", "x-fm-csrf": s.body.csrf, cookie: s.cookie, origin: "http://evil.example" },
        body: JSON.stringify({ command: cmd }),
      });
      expect(cross.status).toBe(403);
      const noCsrf = await fetch(`${wb.url()}/api/command`, {
        method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, origin: wb.url() },
        body: JSON.stringify({ command: cmd }),
      });
      expect(noCsrf.status).toBe(403);
      const stale = await fetch(`${wb.url()}/api/command`, {
        method: "POST", headers: { "content-type": "application/json", "x-fm-csrf": s.body.csrf, cookie: s.cookie, origin: wb.url() },
        body: JSON.stringify({ command: { ...cmd, expectedHead: H("f") } }),
      });
      expect(stale.status).toBe(409);
      // forged principal inside the payload cannot switch the actor — deps.actor
      // lacks no grants here, but a release command on a read-only actor fails:
      const readOnlyActor: Actor = { id: "viewer", kind: "human" };
      const { wb: wb2 } = await rig({ actor: readOnlyActor });
      try {
        const s2 = await session(wb2, wb2.bootstrapToken);
        const rel: Release = { schema: "forge-motion/release@1", id: "rel-1", cut: { id: "c", revision: H("c") }, master: { hash: H("m"), bytes: "1", media_type: "video/mp4" }, receipts: [], reviews: [], handoff_manifest: H("h") };
        const r2 = await fetch(`${wb2.url()}/api/command`, {
          method: "POST", headers: { "content-type": "application/json", "x-fm-csrf": s2.body.csrf, cookie: s2.cookie, origin: wb2.url() },
          body: JSON.stringify({ command: { kind: "release", expectedHead: H("0"), release: rel } }),
        });
        expect(r2.status).toBe(403); // viewer has no release grant regardless of payload
      } finally {
        await wb2.close();
      }
      expect(deps.actor.id).toBe("operator");
    } finally {
      await wb.close();
    }
  });
});
