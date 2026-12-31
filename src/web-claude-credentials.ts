import type { SetupTokenOwner, SetupTokenRequest, SetupTokenView } from "./claude-setup-token.js";
/** Secret-bearing routes are deliberately separate from the ordinary public-admin Accounts routes. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { evaluateWebRequest } from "./web-auth.js";
import type { WebApiContext } from "./web-api.js";
import { classifyWebPeer, hostSessionHere } from "./authority/web-authority.js";
import { gatewayRequestContext } from "./web-request-context.js";
import { noticeName, type LinkChatAdmin } from "./link-chat-admin.js";
import { t } from "./locale.js";
import { readBoundedWebBody } from "./web-body.js";
import { ClaudeCredentialError, type ClaudeCredentialKind, type ClaudeCredentialMetadata, type CredentialActor } from "./claude-credential-vault.js";
export interface ClaudeCredentialApi {
  /** #6243: a verified admin's browser over the fixed link with its own chat account, which is told of the change. */
  linkChatAdmin?(req: IncomingMessage): LinkChatAdmin | null;
  claudeSetupTokenNotifier?(actor: CredentialActor, browser: string): SetupTokenOwner["notify"];
  claudeSetupTokenOperation?(owner:SetupTokenOwner,request:SetupTokenRequest):Promise<SetupTokenView>;
  claudeEnvToken?(profile: string | null): boolean;
  claudeCredentialMetadata?(profile: string | null): ClaudeCredentialMetadata | null;
  writeClaudeCredential?(profile: string | null, revision: number, change: { kind: ClaudeCredentialKind; value: string } | "subscription" | null, actor: CredentialActor): ClaudeCredentialMetadata;
  claudeCredentialConsumers?(profile:string|null):{users:string[];revision:string};
  changeClaudeCredential?(profile:string|null,revision:number,change:{kind:ClaudeCredentialKind;value:string}|"subscription"|null,actor:CredentialActor,confirmation:{restart?:boolean;consumersRevision?:string},authorized:()=>boolean):Promise<{credential:ClaudeCredentialMetadata;restarted:string[];pending:string[];stopped:string[]}>;
  auditClaudeCredential?(actor: CredentialActor | null, action: string, outcome: string): void;
}
const profileSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).nullable();
const base = { restart:z.boolean().optional(),consumersRevision:z.string().regex(/^[a-f0-9]{64}$/).optional(),profile: profileSchema, revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) };
const putSchema = z.strictObject({ ...base, kind: z.enum(["api-key", "setup-token"]), value: z.string().min(16).max(16_384) });
const subscriptionSchema = z.strictObject({ ...base, source: z.literal("subscription"), confirm: z.literal(true) });
const removeSchema = z.strictObject({ ...base, confirm: z.literal(true) });
const tokenRequest = z.discriminatedUnion("operation",[
  z.strictObject({...base,operation:z.literal("start")}),
  z.strictObject({operation:z.enum(["read","cancel"]),id:z.string().regex(/^[a-f0-9]{32}$/)}),
  z.strictObject({operation:z.literal("input"),id:z.string().regex(/^[a-f0-9]{32}$/),revision:z.number().int().nonnegative(),action:z.strictObject({kind:z.literal("code"),value:z.string().min(1).max(4096)})}),
]);
const status = { invalid: 400, conflict: 409, unavailable: 503, "in-use": 409, "profile-unknown": 404, "session-changed":403 };
const json = (res: ServerResponse, code: number, value: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
export function handleClaudeCredentials(req: IncomingMessage, res: ServerResponse, url: URL, ctx: WebApiContext & ClaudeCredentialApi): boolean {
  const setupToken=url.pathname==="/ui/claude-credentials/setup-token";
  if (url.pathname !== "/ui/claude-credentials"&&!setupToken) return false;
  res.setHeader("Cache-Control", "private, no-store"); res.setHeader("X-Content-Type-Options", "nosniff");
  const method = req.method ?? "GET", action = setupToken?"setup-token":method === "PUT" ? "set-or-replace" : method === "DELETE" ? "remove" : method === "POST" ? "select-subscription" : "read";
  const audit = (actor: CredentialActor | null, outcome: string) => { try { ctx.auditClaudeCredential?.(actor, action, outcome); } catch { /* refusal stays refused even if storage is unavailable */ } };
  const link = gatewayRequestContext(req);
  const who = (): { handle: string; actor: CredentialActor; setupTokenOnly?: true; notify?: SetupTokenOwner["notify"]; admin?: LinkChatAdmin } | null => {
    // #6243: a saved credential itself, over the fixed link: the rule of the helper below, and the account is told (tell).
    if (link && !setupToken) { const admin = ctx.linkChatAdmin?.(req); return admin ? { handle: admin.handle, actor: admin.actor, admin } : null; }
    if (link ? !link.named || !link.isCurrent() : classifyWebPeer(req) !== "loopback") return null;
    const v = evaluateWebRequest(req, url, ctx.webToken ?? null, ctx.webSessions, { touch: false });
    if (v.kind !== "allow" || v.via !== "session" || v.session.tier !== "admin") return null;
    // contactActor uses the existing current web-authority + adapter-admin proof (host operator included).
    const person = ctx.contactActor?.(req, url);
    if (link) {
      // contactActor resolves current web authority and adapter admin status.
      // Only the browser's own chat identity can receive the notices.
      const owner = v.session.owner;
      if (!owner || !person || (person.platform !== "discord" && person.platform !== "telegram")
          || person.adapterId !== owner.adapterId || person.userId !== owner.userId) return null;
      const actor = { adapterId: person.adapterId, userId: person.userId };
      const notify = ctx.claudeSetupTokenNotifier?.(actor, v.session.label);
      return notify ? { handle: v.session.handle, actor, setupTokenOnly: true, notify } : null;
    }
    if (!person) {
      // A host-code session on a chat Fleet is not a verified chat actor.
      // Recheck its direct local proof here and on every owner.current() call.
      if ((setupToken ? method === "POST" : method === "GET") && hostSessionHere(v.session, req)) {
        return { handle: v.session.handle, actor: { adapterId: "host", userId: "operator" }, setupTokenOnly: true };
      }
      return null;
    }
    return { handle: v.session.handle, actor: { adapterId: person.adapterId, userId: person.userId } };
  };
  const first = who();
  if (!first) {
    if (method !== "GET") audit(null, "local-verified-admin-required");
    const local = !gatewayRequestContext(req) && classifyWebPeer(req) === "loopback";
    json(res, 403, { error: "credential_local_verified_required", ...(method === "GET" && (local || link?.named && !ctx.verifiedLinkAdmin?.(req)) ? { verificationRequired: true } : {}) });
    return true;
  }
  if (!ctx.claudeCredentialMetadata || !ctx.writeClaudeCredential) { json(res, 503, { error: "credential_unavailable" }); return true; }
  if (method === "GET" && (!setupToken || link)) {
    try {
      if ([...url.searchParams.keys()].some(k => k !== "profile") || url.searchParams.getAll("profile").length > 1) throw new ClaudeCredentialError("invalid");
      const parsed = profileSchema.safeParse(url.searchParams.get("profile")); if (!parsed.success) throw new ClaudeCredentialError("invalid");
      if (link && setupToken) {
        const revision = ctx.claudeCredentialMetadata(parsed.data)?.revision ?? 0;
        json(res, 200, { setupTokenOnly: true, credential: { revision }, consumers: ctx.claudeCredentialConsumers?.(parsed.data) });
        return true;
      }
      json(res, 200, { ...(first.setupTokenOnly ? { setupTokenOnly: true } : {}), credential: ctx.claudeCredentialMetadata(parsed.data), ...(ctx.claudeEnvToken?.(parsed.data) ? { envSetupToken: true } : {}),...(ctx.claudeCredentialConsumers?{consumers:ctx.claudeCredentialConsumers(parsed.data)}:{}) });
    } catch (e) { const code = e instanceof ClaudeCredentialError ? e.code : "unavailable"; json(res, status[code], { error: "credential_" + code }); }
    return true;
  }
  if ((setupToken&&method!=="POST")||(method !== "PUT" && method !== "DELETE" && method !== "POST")) { json(res, 405, { error: "credential_method" }); return true; }
  const length = req.headers["content-length"];
  if (typeof length === "string" && (!/^\d+$/.test(length) || Number(length) > 18_000)) {
    audit(first.actor, "body-bound"); req.resume(); json(res, 413, { error: "credential_body_bound" }); return true;
  }
  void (async () => {
    let bytes: Buffer;
    try { bytes = await readBoundedWebBody(req, 18_000); }
    catch { audit(first.actor, "body-bound"); json(res, 413, { error: "credential_body_bound" }); return; }
    try {
      const now = who();
      if (!now || now.handle !== first.handle || JSON.stringify(now.actor) !== JSON.stringify(first.actor)) { audit(first.actor, "session-changed"); json(res, 403, { error: "credential_session_changed" }); return; }
      let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new ClaudeCredentialError("invalid"); }
      if(setupToken){
        const parsed=tokenRequest.safeParse(body);if(!parsed.success)throw new ClaudeCredentialError("invalid");
        if(!ctx.claudeSetupTokenOperation)throw new ClaudeCredentialError("unavailable");
        const current=()=>{const value=who();return !!value&&value.handle===first.handle&&JSON.stringify(value.actor)===JSON.stringify(first.actor);};
        json(res,200,await ctx.claudeSetupTokenOperation({handle:first.handle,actor:first.actor,current,...(first.notify ? {notify:first.notify} : {})},parsed.data));return;
      }
      const parsed = (method === "PUT" ? putSchema : method === "POST" ? subscriptionSchema : removeSchema).safeParse(body); if (!parsed.success) throw new ClaudeCredentialError("invalid");
      const p = parsed.data;
      const change="kind" in p ? {kind:p.kind,value:p.value}:"source" in p?"subscription" as const:null;
      const authorized=()=>{const current=who();return !!current&&current.handle===first.handle&&JSON.stringify(current.actor)===JSON.stringify(first.actor);};
      // Over the fixed link the account hears of it before anything changes (not told: nothing does), and again once it has.
      const tell=(key:string)=>now.admin!.tell(t(key,p.profile===null?t("web.claude_token_default"):noticeName(p.profile),now.admin!.browser,new Date().toISOString()));
      const told=()=>{if(now.admin){const key=change===null?"web.claude_saved_removed":change==="subscription"?"web.claude_saved_subscription":"web.claude_saved_replaced";void tell(key).catch(()=>tell(key)).catch(()=>{audit(first.actor,"notice-unavailable");});}};
      if(now.admin){
        try{await tell("web.claude_saved_started");}catch{audit(first.actor,"notice-failed");json(res,503,{error:"credential_notice_failed"});return;}
        if(!authorized()){audit(first.actor,"session-changed");json(res,403,{error:"credential_session_changed"});return;}
      }
      const result=ctx.changeClaudeCredential?await ctx.changeClaudeCredential(p.profile,p.revision,change,now.actor,p,authorized):{credential:ctx.writeClaudeCredential!(p.profile,p.revision,change,now.actor)};
      told();json(res,200,result);
    } catch (e) {
      const code = e instanceof ClaudeCredentialError ? e.code : "unavailable"; audit(first.actor, code);
      json(res, status[code], { error: "credential_" + code });
    } finally { bytes.fill(0); }
  })();
  return true;
}
