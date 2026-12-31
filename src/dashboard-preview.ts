// The installed dashboard owns authentication and the parent document. Branch code
// is never a route, a script on this origin, or a server-side import.
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { get, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { evaluateWebRequest, type WebGateRequest } from "./web-auth.js";
import { webPersonKey } from "./web-profile.js";
import type { WebApiContext } from "./web-api.js";

interface Preview {
  port: number;
  generation: string;
  digest: string;
  commit: string;
  ref: string;
}

function current(dir: string): Preview | null {
  try {
    const p = JSON.parse(readFileSync(join(dir, "dashboard-preview.json"), "utf8"));
    if (Number.isInteger(p.port) && p.port >= 1024 && p.port <= 65535 &&
        typeof p.generation === "string" && /^[a-f0-9]{64}$/.test(p.generation) &&
        typeof p.digest === "string" && /^[a-f0-9]{64}$/.test(p.digest) &&
        typeof p.commit === "string" && /^[a-f0-9]{40}$/.test(p.commit) &&
        typeof p.ref === "string" && /^[\w./-]{1,200}$/.test(p.ref)) return p;
  } catch { /* no local preview */ }
  return null;
}

const strings = (a: unknown) => Array.isArray(a) ? a.filter(v => typeof v === "string").slice(0, 100) : [];
export function previewList(status: unknown) {
  const rows = (status as { instances?: unknown } | null)?.instances;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(r => {
    if (typeof r?.name !== "string") return [];
    return [{
      name: r.name as string,
      display_name: typeof r.display_name === "string" ? r.display_name : "",
      status: ["running", "paused", "stopped", "crashed"].includes(r.status) ? String(r.status) : "unknown",
      execution_state: ["working", "stuck", "idle"].includes(r.execution_state) ? String(r.execution_state) : undefined,
      state: r.state === "awaiting_input" ? "awaiting_input" : undefined,
      startup_phase: ["queued", "starting"].includes(r.startup_phase) ? String(r.startup_phase) : undefined,
      ...(r.sub_topic && typeof r.parent === "string" ? {
        parent: r.parent as string, sub_topic: { state: r.sub_topic.state === "archived" ? "archived" : "open" },
      } : {}),
      general: r.general === true, tags: strings(r.tags), teams: strings(r.teams),
      last_reply: typeof r.last_reply === "string" && Number.isFinite(Date.parse(r.last_reply))
        ? new Date(r.last_reply).toISOString() : undefined,
    }];
  });
}

// Fixed loopback target, no redirects, no incoming headers or cookies. Verify
// the bytes against the private local pin, even if the port has been reused.
function readSnapshot(p: Preview, bundle: boolean, limitMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = get({
      hostname: "127.0.0.1", port: p.port, path: bundle ? "/bundle" : "/alive",
      agent: false, headers: { "X-Preview-Generation": p.generation },
    }, response => {
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("error", reject);
      if (response.statusCode !== 200) { response.destroy(); reject(new Error("offline")); return; }
      response.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > (bundle ? 4_194_304 : 64)) response.destroy(new Error("size"));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        const bytes = Buffer.concat(chunks);
        if ((bundle ? createHash("sha256").update(bytes).digest("hex") : bytes.toString()) !== p.digest)
          reject(new Error("pin"));
        else resolve(bytes.toString());
      });
    });
    const timer = setTimeout(() => request.destroy(new Error("timeout")), limitMs);
    request.on("close", () => clearTimeout(timer));
    request.on("error", reject);
  });
}

/** Whether a preview program runs on this computer now (Settings says so beside the switch): no at once if none is registered; a registration can outlast a crash, so the program is asked. */
export function previewRunning(dir: string): false | Promise<boolean> {
  const p = current(dir);
  return p ? readSnapshot(p, false, 1000).then(() => true, () => false) : false;
}

export async function dashboardPreview(req: IncomingMessage, res: ServerResponse, url: URL,
  ctx: WebApiContext, status: () => unknown): Promise<void> {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  const refuse = () => { res.writeHead(404); res.end(); };
  const admin = () => {
    if (ctx.fleetConfig?.web?.dashboard_preview !== true) return null;
    const gate = evaluateWebRequest(req as unknown as WebGateRequest, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    return gate.kind === "allow" && gate.via === "session" && gate.session.tier === "admin" ? gate.session : null;
  };
  try {
    if (req.method !== "GET" || url.search || !ctx.webToken) return refuse();
    const first = admin();
    if (!first) return refuse();
    const p = current(ctx.dataDir);
    if (!p) return refuse();
    const bundle = url.pathname === "/preview/bundle";
    const data = await readSnapshot(p, bundle);
    if (res.destroyed) return;
    const viewer = admin();
    if (!viewer || viewer.handle !== first.handle || current(ctx.dataDir)?.generation !== p.generation) return refuse();
    if (url.pathname === "/preview") {
      const nonce = randomBytes(24).toString("base64");
      const html = readFileSync(new URL("./ui/dashboard-preview.html", import.meta.url), "utf8");
      res.setHeader("Content-Security-Policy", [
        "default-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
        "connect-src 'self'", "frame-src 'self'", "script-src 'nonce-" + nonce + "'", "style-src 'nonce-" + nonce + "'",
      ].join("; "));
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html.replaceAll("__NONCE__", nonce));
      return;
    }
    const scope = (key: string) => createHmac("sha256", ctx.webToken!).update("dashboard-preview-v1:" + key).digest("hex");
    const viewerKey = scope(JSON.stringify([p.ref, viewer.owner ? webPersonKey(viewer.owner) : viewer.handle]));
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({
      generation: scope(p.generation + viewer.handle), viewerKey,
      ...(bundle ? { commit: p.commit, bundle: JSON.parse(data) } : { items: previewList(status()) }),
    }));
  } catch { if (!res.destroyed && !res.headersSent) refuse(); }
}
