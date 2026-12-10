/*
<MODULE_CONTRACT>
<purpose>server — M22-T02/T03 — local workbench within the forge-motion package of the forge monorepo.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/** M22-T02/T03 — local workbench.
 * Loopback-only UI over the SAME canonical application the CLI uses —
 * inspect reads the accepted head at request time, commands go through
 * MotionApplication under the native lock (no optimistic acceptance).
 * Bootstrap: a random 256-bit token handed to the operator once exchanges
 * for an HttpOnly SameSite=Strict session cookie + CSRF bearer. Identity
 * comes from the injected trusted principal — request bodies never carry
 * it. Artifact bytes stream only by 64-hex hash through the scoped blob
 * store's rehash-verified read; missing bytes are an explicit 404.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { MotionError } from "../errors.js";
import {
  BODY_LIMIT_BYTES, checkBodySize, checkCsrf, checkHost, checkLoopbackBind, checkOrigin, issueSession,
} from "../security/http.js";
import type { Actor } from "../authority/authorize.js";
import { MotionApplication } from "../application/commands.js";
import { inspect } from "../application/queries.js";
import type { ApplicationPorts } from "../application/commands.js";
import type { ScopedBlobStore } from "../media/store.js";
import type { Blob, Command, Scope } from "../domain/records.js";

const STATUS: Record<string, number> = {
  INVALID_SCHEMA: 400, DENIED: 403, UNRESOLVED_REF: 404, STALE_BASE: 409,
  BUDGET_EXCEEDED: 422, GATE_FAILED: 422, CORE_GAP: 503, HASH_MISMATCH: 422,
  CANCELLED: 409, IO_FAILED: 500, TIMEOUT: 504, RIGHTS_UNKNOWN: 403,
};

const PAGE = `<!doctype html><meta charset=utf-8><title>Forge Motion Workbench</title>
<style>body{font:14px/1.5 system-ui;margin:2rem;max-width:72rem}code{background:#eee;padding:0 .3em}section{border:1px solid #ccc;border-radius:8px;padding:1rem;margin:1rem 0}button{padding:.4rem .8rem}video{max-width:100%;background:#000}</style>
<h1>Forge Motion — Workbench</h1>
<section id=board><h2>Production board</h2><div id=head></div><pre id=jobs></pre><pre id=records></pre></section>
<section><h2>Screening room</h2><input id=hash placeholder="artifact sha256" size=70> <button onclick="load()">load</button><div id=vstatus></div><video id=v controls width=640></video></section>
<section><h2>Review</h2><input id=note placeholder="review note"> <button onclick="send('accept')">accept</button><button onclick="send('reject')">reject</button><button onclick="send('request-change')">request-change</button><pre id=out></pre></section>
<script>
let csrf="",head="";
async function api(m,p,b){const r=await fetch(p,{method:m,headers:{"content-type":"application/json","x-fm-csrf":csrf},body:b?JSON.stringify(b):undefined});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j={raw:t}}if(!r.ok)throw{status:r.status,...j};return j}
async function boot(){csrf=document.getElementById("boot-csrf").dataset.v;const p=await api("GET","/api/production/"+location.pathname.split("/")[2]);head=p.head;document.getElementById("head").innerHTML="head: <code>"+head+"</code>";document.getElementById("jobs").textContent=JSON.stringify(p.jobs,null,1);document.getElementById("records").textContent=JSON.stringify(p.records,null,1)}
function load(){const h=document.getElementById("hash").value.trim();const v=document.getElementById("v");v.src="/api/artifact/"+h;document.getElementById("vstatus").textContent="hash: "+h+" (decoding actual artifact)"}
async function send(d){try{const r=await api("POST","/api/command",{command:{kind:"review",expectedHead:head,review:{schema:"forge-motion/review@1",id:"rv-"+Date.now(),scope:{kind:"project",id:location.pathname.split("/")[2]},subject:head,snapshot:head,policy:head,principal:"__server__",kind:"creative",decision:d,time_range:{start:"0",end:"60"},note:document.getElementById("note").value,authority_receipt:"__server__"}}});document.getElementById("out").textContent="new head: "+r.head;boot()}catch(e){document.getElementById("out").textContent=JSON.stringify(e)}}
boot().catch(e=>document.getElementById("jobs").textContent=JSON.stringify(e));
</script><span id=boot-csrf data-v="" hidden></span>`;

export interface WorkbenchDeps {
  app: MotionApplication;
  port: ApplicationPorts;
  store: ScopedBlobStore;
  actor: Actor; // trusted host principal — never taken from request bodies
  scope: Scope;
  /** Resolve an artifact hash to its declared Blob record; unknown → null. */
  artifactFor(hash: string): Blob | null;
  /** Bounded event page for GET /api/events. */
  events?(after: number): { next: number; events: ReadonlyArray<unknown> };
  bodyLimit?: number;
}

export interface Workbench {
  server: Server;
  bootstrapToken: string; // handed to the operator once — never logged
  url(): string;
  authority(): string;
  listen(): Promise<void>;
  close(): Promise<void>;
}

const readBody = (req: IncomingMessage, limit: number): Promise<string> =>
  new Promise((resolve, reject) => {
    checkBodySize(Number(req.headers["content-length"] || 0) || undefined, limit);
    let buf = "";
    let n = 0;
    req.on("data", (c) => {
      n += c.length;
      if (n > limit) reject(new MotionError("DENIED", "body exceeded limit mid-stream"));
      else buf += c;
    });
    req.on("end", () => resolve(buf));
    req.on("error", reject);
  });

export function createWorkbench(deps: WorkbenchDeps): Workbench {
  const bootstrap = issueSession();
  const sessions = new Map<string, string>(); // sessionId -> csrf
  const authorityRef = { value: "127.0.0.1" };

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const fail = (res: ServerResponse, e: unknown) => {
    const code = e instanceof MotionError ? e.code : "IO_FAILED";
    send(res, STATUS[code] ?? 500, { error: code, message: e instanceof Error ? e.message : String(e) });
  };
  const sessionOf = (req: IncomingMessage): string | null => {
    const m = /(?:^|;\s*)fm_session=([0-9a-f]{64})/.exec(req.headers.cookie ?? "");
    return m && sessions.has(m[1]) ? m[1] : null;
  };
  const needSession = (req: IncomingMessage): string => {
    const s = sessionOf(req);
    if (!s) throw new MotionError("DENIED", "no workbench session — POST /api/session with the bootstrap token");
    return s;
  };

  const server = createServer(async (req, res) => {
    try {
      checkHost(req.headers.host, authorityRef.value);
      const url = new URL(req.url ?? "/", `http://${authorityRef.value}`);
      if (req.method === "POST") checkOrigin(req.headers.origin, authorityRef.value);

      // --- bootstrap: one-time token → session cookie + csrf ---------------
      if (req.method === "POST" && url.pathname === "/api/session") {
        const body = JSON.parse(await readBody(req, 4096)) as { token?: string };
        checkCsrf(body.token, bootstrap.token);
        const sid = randomBytes(32).toString("hex");
        const csrf = randomBytes(32).toString("hex");
        sessions.set(sid, csrf);
        send(res, 200, { csrf, principal: deps.actor.id }, {
          "set-cookie": `fm_session=${sid}; HttpOnly; SameSite=Strict; Path=/`,
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/session/logout") {
        const s = needSession(req);
        sessions.delete(s);
        send(res, 200, { ok: true });
        return;
      }

      // --- UI: same-origin shell page, no third-party assets --------------
      if (req.method === "GET" && (url.pathname === "/" || url.pathname.startsWith("/p/"))) {
        const s = needSession(req);
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": "default-src 'self'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
          "x-frame-options": "DENY",
        });
        res.end(PAGE.replace('data-v=""', `data-v="${sessions.get(s)}"`));
        return;
      }

      // --- authenticated API ----------------------------------------------
      const sid = needSession(req);

      if (req.method === "GET" && url.pathname.startsWith("/api/production/")) {
        const id = url.pathname.split("/").pop()!;
        send(res, 200, inspect(deps.port, deps.actor, { ...deps.scope, id }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        const after = Number(url.searchParams.get("after") ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) throw new MotionError("INVALID_SCHEMA", "after must be a non-negative integer");
        send(res, 200, deps.events ? deps.events(after) : { next: after, events: [] });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/artifact/")) {
        const hash = url.pathname.split("/").pop()!;
        if (!/^[0-9a-f]{64}$/.test(hash)) throw new MotionError("INVALID_SCHEMA", "artifact id must be a 64-hex hash");
        const blob = deps.artifactFor(hash);
        if (!blob) throw new MotionError("UNRESOLVED_REF", "artifact unavailable");
        const bytes = deps.store.read(blob); // rehash-verified
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
        if (range) {
          const start = Number(range[1]);
          const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
          if (start >= bytes.length || end < start)
            return send(res, 416, { error: "UNRESOLVED_REF", message: "range exceeds artifact size" }, { "content-range": `bytes */${bytes.length}` });
          res.writeHead(206, {
            "content-type": "application/octet-stream", "cache-control": "no-store",
            "content-range": `bytes ${start}-${end}/${bytes.length}`, "content-length": end - start + 1,
          });
          res.end(Buffer.from(bytes.subarray(start, end + 1)));
          return;
        }
        res.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "no-store", "content-length": bytes.length });
        res.end(Buffer.from(bytes));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/command") {
        checkCsrf(req.headers["x-fm-csrf"] as string | undefined, sessions.get(sid)!);
        const body = JSON.parse(await readBody(req, deps.bodyLimit ?? BODY_LIMIT_BYTES)) as { command?: Command };
        if (!body.command?.kind) throw new MotionError("INVALID_SCHEMA", "command.kind required");
        const head = deps.app.execute(deps.actor, deps.scope, body.command);
        send(res, 200, { head });
        return;
      }
      throw new MotionError("UNRESOLVED_REF", `no route ${req.method} ${url.pathname}`);
    } catch (e) {
      fail(res, e);
    }
  });

  return {
    server,
    bootstrapToken: bootstrap.token,
    url: () => `http://${authorityRef.value}`,
    authority: () => authorityRef.value,
    listen: () =>
      new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const addr = server.address() as { port: number };
          authorityRef.value = `127.0.0.1:${addr.port}`;
          resolve();
        });
      }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
