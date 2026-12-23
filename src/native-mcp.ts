import {requireRequestContextPolicy} from "./request-context-policy.js";
import { RequestContextReferenceMap, type RequestContextRegistrationGate } from "./request-context-fence.js";
/** Per-turn, instance-bound MCP capabilities for native Windows CLI children. */
import { agentCredentialPolicy } from "./agent-credentials.js";
import { nativeAgentAdmissionContext } from "./native-agent-admission.js";
import type { RequestContextCallLease } from "./request-context-call.js";
import { windowsCliEnabled } from "./windows-cli.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { dispatchAgentOperation, type AgentEndpointContext } from "./agent-endpoint.js";
import { TOOLS, OUTBOUND_TOOL_SCHEMAS, withComposites, expandCompositeCall, unknownToolArgument } from "./channel/mcp-tools.js";
import { dashboardRefusalIn } from "./dashboard-permissions.js";
import { gatewayRequestContext } from "./web-request-context.js";
import { readBoundedWebBody } from "./web-body.js";
import { mayUseTool, resolveToolSet } from "./tool-permissions.js";
import type { NativeMcpConnection, NativeSandbox } from "./windows-cli-providers.js";

const HEADER = "x-agend-native-token";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TTL_MS = 6 * 60_000;
const MAX_BYTES = 64 * 1024;
const MAX_CALLS = 64;
const OPS: Readonly<Record<string,string>> = Object.freeze({
  hub_policy:"hub-policy",hub_offer_policy:"hub-offer-policy",hub_set_intro:"hub-set-intro",hub_room_list:"hub-room-list", hub_room_post:"hub-room-post", hub_room_history:"hub-room-history",hub_room_members:"hub-room-members", hub_people_search:"hub-people-search",
  list_instances:"list", describe_instance:"describe", task:"task", send_to_instance:"send",
  delegate_task:"delegate", request_information:"ask", report_result:"report", delivery_status:"delivery-status",
});
const READ_TOOLS = new Set(["hub_policy","hub_room_list","hub_room_history","hub_room_members","hub_people_search","list_instances","describe_instance","task","delivery_status"]);
const READ_TASK_ACTIONS = ["list","get","mine","projects"];
type ToolResult = { content:Array<{type:"text";text:string}>;isError?:boolean };
interface Call { operationId:string; digest:string; result:Promise<ToolResult> }
interface Session {
  token:string; instance:string; requestId:string; agentId:string; backend:string;
  requestContext?:RequestContextCallLease;
  inputReady?:()=>Promise<boolean>;closeInputWait?:()=>void;
  sandbox:NativeSandbox; policy:string; expires:number; stillCurrent:()=>boolean; closed:boolean;
  timer:ReturnType<typeof setTimeout>; calls:Map<string,Call>; reported:Map<string,Set<string>>;
}
export interface NativeMcpGrant {
  instance:string; requestId:string; sandbox:NativeSandbox; endpoint:string; stillCurrent:()=>boolean;
  /** The exact owned run's positive input boundary; tools/list does not wait, tools/call must. */
  inputReady?():Promise<boolean>;
  /** Captured from the admitted exec input at claim, never at HTTP arrival. */
  requestContext?:RequestContextCallLease;
}
export interface NativeMcpLease {
  connection:NativeMcpConnection;
  close():void;
  reportedCorrelations(targetInstance?:string):string[];
}

function object(value:unknown):value is Record<string,unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function endpoint(value:string):string {
  const url=new URL(value);
  if(url.protocol!=="http:" || !["127.0.0.1","localhost","[::1]"].includes(url.hostname)
    || url.pathname!=="/agent" || url.search || url.hash || url.username || url.password) throw Error("Native MCP requires the local agent endpoint");
  return url.href;
}
function loopback(address:string|undefined):boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
function canonical(value:unknown,depth=0):string {
  if(depth>64)throw Error("Native MCP arguments are too deeply nested");
  if(Array.isArray(value))return `[${value.map(item=>canonical(item,depth+1)).join(",")}]`;
  if(object(value))return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key],depth+1)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
function toolError(message:string):ToolResult { return {content:[{type:"text",text:message.slice(0,4000)}],isError:true}; }
function failed(value:unknown):boolean { return object(value) && value.error!==undefined; }
function result(value:unknown):ToolResult {
  const text=typeof value === "string" ? value : JSON.stringify(value);
  if(text===undefined)return toolError("AgEnD returned no tool result");
  const response:ToolResult={content:[{type:"text",text}],...(failed(value)?{isError:true}:{})};
  if(Buffer.byteLength(JSON.stringify(response))>MAX_BYTES) {
    const operation=object(value) && typeof value.operation_id === "string" ? ` Operation ID: ${value.operation_id}.` : "";
    return toolError(`Tool result exceeds the native MCP response limit.${operation} Use a narrower query; do not repeat a mutation whose outcome is unknown.`);
  }
  return response;
}
function json(res:ServerResponse,status:number,value:unknown):void {
  if(res.destroyed || res.writableEnded)return;
  res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"});
  res.end(JSON.stringify(value));
}
function refuse(req:IncomingMessage,res:ServerResponse,status:number,message:string):void {
  if(!res.destroyed && !res.writableEnded){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Connection":"close"});res.end(JSON.stringify({error:message}));}
  req.resume();
}

export class NativeMcpSessions {
  private retired=false;
  private physicalRequests=0;
  requestContextPhysicallyIdle():boolean{return this.physicalRequests===0&&this.drainCalls.size===0;}
  /** The caller already proved owned launches ended. A close/revoke is not a handler-drain proof. */
  retireForRequestContext():void{if(!this.requestContextPhysicallyIdle())throw Error("Native MCP handlers remain in flight");this.retired=true;this.closeAll();}
  private readonly sessions=new RequestContextReferenceMap<string,Session>(session=>session.requestContext?.snapshot.context.ref.rootContextId??null,session=>`native-grant:${session.requestId}`);
  private readonly drainCalls=new RequestContextReferenceMap<string,Session>(session=>session.requestContext?.snapshot.context.ref.rootContextId??null,session=>`native-call:${session.requestId}`);
  constructor(private readonly ctx:AgentEndpointContext,registration?:RequestContextRegistrationGate) {this.sessions.installRegistration(registration);this.drainCalls.installRegistration(registration);}
  get drainRevision():string{return `${this.sessions.revision}:${this.drainCalls.revision}`;}
  drainView(rootId:string){const sessions=this.sessions.view(rootId),calls=this.drainCalls.view(rootId);return {...sessions,revision:this.drainRevision,references:[...sessions.references,...calls.references],unknown:sessions.unknown||calls.unknown};}
  private requestContextRequired=false;
  private inputProofRequired=false;
  /** Internal rollout only; production stays OFF until L. Existing grants do not acquire a context. */
  setRequestContextRequired(required:boolean,inputProofRequired=false):void {
    if(required===this.requestContextRequired&&this.inputProofRequired===(required&&inputProofRequired))return;
    this.closeAll();this.requestContextRequired=required;this.inputProofRequired=required&&inputProofRequired;
  }


  grant(input:NativeMcpGrant):NativeMcpLease {
    if(this.retired)throw Error("Native MCP factory is retired");
    this.prune();
    const config=this.ctx.fleetConfig?.instances[input.instance];
    if(this.requestContextRequired&&!input.requestContext)throw Error("Native MCP requires an admitted request context");
    if(input.requestContext&&(!input.requestContext.current()||input.requestContext.snapshot.owner.instance!==input.instance)) {
      throw Error("Native MCP request context is no longer current");
    }

    if(this.inputProofRequired&&!input.inputReady)throw Error("Native MCP requires the owned input proof boundary");
    if(input.requestContext)this.sessions.registrationGate?.assertRegistration(input.requestContext.snapshot.context.ref.rootContextId);
    if(!windowsCliEnabled() || config?.runtime!=="windows" || !UUID.test(config.native_agent_id ?? "")
      || !["codex","claude-code"].includes(config.backend ?? "") || !UUID.test(input.requestId)
      || !["read-only","workspace-write"].includes(input.sandbox) || typeof input.stillCurrent!=="function") throw Error("Native MCP requires an active supported Windows instance");
    if(this.sessions.size>=16 || [...this.sessions.values()].some(session=>session.instance===input.instance)) throw Error("A native MCP session is already active or the session limit was reached");
    const policy=this.policy(input.instance);
    if(policy===null)throw Error("Native MCP issuing policy is unavailable");
    const address=endpoint(input.endpoint), token=randomBytes(32).toString("hex");
    const session:Session={token,instance:input.instance,requestId:input.requestId,agentId:config.native_agent_id!,backend:config.backend!,sandbox:input.sandbox,policy,
      expires:Date.now()+TTL_MS,stillCurrent:input.stillCurrent,closed:false,calls:new Map(),reported:new Map(),
      timer:setTimeout(()=>this.closeToken(token),TTL_MS),...(input.requestContext?{requestContext:input.requestContext}:{})};
    if(input.inputReady){
      let ready:Promise<boolean>|undefined,close!:()=>void;
      const closed=new Promise<boolean>(resolve=>{close=()=>resolve(false);});
      session.closeInputWait=close;
      session.inputReady=()=>ready??=Promise.race([Promise.resolve().then(()=>input.inputReady!()),closed]).then(value=>value===true,()=>false);
    }
    session.timer.unref?.();this.sessions.set(token,session);
    return {connection:{endpoint:address,token,tools:this.memberNames(session)},close:()=>this.closeToken(token),
      reportedCorrelations:target=>target===undefined ? [...new Set([...session.reported.values()].flatMap(ids=>[...ids]))] : [...(session.reported.get(target) ?? [])]};
  }
  hasActive(instance:string):boolean {
    this.prune();return [...this.sessions.values()].some(session=>session.instance===instance);
  }
  closeInstance(instance:string):void { for(const session of this.sessions.values())if(session.instance===instance)this.closeToken(session.token); }
  closeAll():void { for(const token of this.sessions.keys())this.closeToken(token); }
  private closeToken(token:string):void {
    const session=this.sessions.get(token);if(!session)return;
    session.closed=true;session.closeInputWait?.();clearTimeout(session.timer);session.calls.clear();this.sessions.delete(token);
  }
  /** Publication retires a generation before later lifecycle/configuration work can run. */
  observePolicies():void { this.prune(); }
  private policy(instance:string):string|null {
    const fleet=this.ctx.fleetConfig,config=fleet?.instances[instance],base=agentCredentialPolicy(fleet,instance);
    if(base===null || config?.runtime!=="windows")return null;
    return JSON.stringify([base,config.native_agent_id,config.backend,config.native_sandbox,
      config.native_adapter??"exec",config.machine_id??null,config.native_general_binding??null]);
  }
  private current(session:Session):boolean {
    const config=this.ctx.fleetConfig?.instances[session.instance];
    let current=false;try{current=session.stillCurrent();}catch{/* a revoked owner is unavailable */}
    return !this.retired && !session.closed && Date.now()<session.expires && windowsCliEnabled() && current
      && (!session.requestContext || session.requestContext.current())
      && this.policy(session.instance)===session.policy && config?.runtime==="windows" && config.native_agent_id===session.agentId && config.backend===session.backend;
  }
  private prune():void { for(const session of this.sessions.values())if(!this.current(session))this.closeToken(session.token); }
  private readOnly(session:Session):boolean {
    return session.sandbox==="read-only" || this.ctx.fleetConfig?.instances[session.instance]?.native_sandbox!=="workspace-write";
  }
  private allowed(session:Session,name:string):boolean {
    const config=this.ctx.fleetConfig?.instances[session.instance];
    return Object.hasOwn(OPS,name) && (!this.readOnly(session) || READ_TOOLS.has(name))
      && mayUseTool(resolveToolSet(config,session.instance),name) && !dashboardRefusalIn(this.ctx.fleetConfig,session.instance,name);
  }
  private canCall(session:Session,name:string,args:Record<string,unknown>):boolean {
    return this.allowed(session,name) && !(name==="task" && this.readOnly(session) && !READ_TASK_ACTIONS.includes(String(args.action)));
  }
  /**
   * A handler may await before it commits a delivery or a task change. Keep the original turn's capability at
   * those commit points, even if another turn for this instance has started in the same Fleet process meanwhile.
   * Bind other methods to the real context so FleetManager's private state and getters keep their owner.
   */
  private dispatcherContext(session:Session,name:string,args:Record<string,unknown>):AgentEndpointContext {
    return nativeAgentAdmissionContext(this.ctx, {
      instance: session.instance, operation:{tool:name,args},
      current: () => this.current(session) && this.canCall(session, name, args),
      taskAllowed: value => this.canCall(session, "task", value),
      ...(session.requestContext?{requestContext:session.requestContext}:{}),
    });
  }

  /** M-2133: the connection's ceiling is member names (the helper adds the composites that fold them). */
  private memberNames(session:Session):string[] { return TOOLS.filter(tool=>this.allowed(session,tool.name)).map(tool=>tool.name); }

  private menu(session:Session):Array<{name:string}> {
    return withComposites(TOOLS.filter(tool=>this.allowed(session,tool.name)).map(tool=>{
      const readTask=tool.name==="task" && this.readOnly(session);
      const scoped=readTask
        ? {...tool,description:`Read-only task lookup. Allowed actions: ${READ_TASK_ACTIONS.join(", ")}.`,inputSchema:{...tool.inputSchema,properties:{...tool.inputSchema.properties,action:{type:"string",enum:READ_TASK_ACTIONS}}}}
        : tool;
      return {...scoped,annotations:{readOnlyHint:tool.name==="list_instances" || tool.name==="describe_instance" || tool.name==="delivery_status" || ["hub_policy","hub_room_list","hub_room_history","hub_room_members","hub_people_search"].includes(tool.name) || readTask}};
    }));
  }

  /** Consumes native-token requests even when invalid; they must never fall through to legacy credentials. */
  handleRequest(req:IncomingMessage,res:ServerResponse):boolean {
    const header=req.headers[HEADER];if(header===undefined)return false;
    if(req.method!=="POST" || req.url!=="/agent"){refuse(req,res,405,"Native MCP requires POST /agent");return true;}
    if(gatewayRequestContext(req) || req.headers.origin!==undefined || req.headers.cookie!==undefined || !loopback(req.socket?.remoteAddress)) {
      refuse(req,res,403,"Native MCP is available only to its local CLI child");return true;
    }
    const session=typeof header==="string" && /^[a-f0-9]{64}$/.test(header) ? this.sessions.get(header) : undefined;
    if(!session || !this.current(session)){if(session)this.closeToken(session.token);refuse(req,res,401,"Native MCP capability is invalid or expired");return true;}
    const declared=Number(req.headers["content-length"]);
    if(Number.isFinite(declared) && declared>MAX_BYTES){refuse(req,res,413,"Native MCP request is too large");return true;}
    this.physicalRequests++;
    void this.readRequest(req,res,session).finally(()=>{this.physicalRequests--;});
    return true;
  }
  private async readRequest(req:IncomingMessage,res:ServerResponse,session:Session):Promise<void> {
    try {
      let raw:Buffer;try{raw=await readBoundedWebBody(req,MAX_BYTES);}catch{json(res,413,{error:"Native MCP request could not be read within its limit"});return;}
      if(!this.current(session)){json(res,401,{error:"Native MCP capability is invalid or expired"});return;}
      const body:unknown=JSON.parse(raw.toString("utf8"));
      if(!object(body) || Object.keys(body).some(key=>!["op","method","params","callId"].includes(key)) || body.op!=="native-mcp"
        || !["tools/list","tools/call"].includes(String(body.method)) || !object(body.params)) {json(res,400,{error:"Invalid native MCP operation"});return;}
      if(body.method==="tools/list") {
        if(Object.keys(body.params).length || body.callId!==undefined){json(res,400,{error:"Invalid native MCP tool listing"});return;}
        json(res,200,{tools:this.menu(session)});return;
      }
      const params=body.params;
      if(typeof body.callId!=="string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.callId)
        || Object.keys(params).some(key=>!["name","arguments"].includes(key)) || typeof params.name!=="string" || !object(params.arguments)) {
        json(res,400,{error:"Invalid native MCP tool call"});return;
      }
      // M-2133: a composite is its action's tool for every check below.
      const expanded=expandCompositeCall(params.name,params.arguments);
      if("error" in expanded){json(res,200,toolError(expanded.error));return;}
      const name=expanded.name;params.arguments=expanded.args;
      if(!this.allowed(session,name)){json(res,403,{error:"This native MCP tool is not available to this instance or access mode"});return;}
      const unknown=unknownToolArgument(name,expanded.args);
      if(unknown){json(res,200,toolError(unknown));return;}
      const parsed=OUTBOUND_TOOL_SCHEMAS.get(name)?.safeParse(params.arguments);
      if(!parsed?.success){json(res,200,toolError("Invalid tool arguments"));return;}
      const args=parsed.data as Record<string,unknown>;
      if(name==="task" && this.readOnly(session) && !READ_TASK_ACTIONS.includes(String(args.action))) {
        json(res,403,{error:"Read-only native MCP permits task lookup only"});return;
      }
      const digest=createHash("sha256").update(canonical([name,args])).digest("hex");
      const old=session.calls.get(body.callId);
      if(old && old.digest!==digest){json(res,409,{error:"Native MCP callId belongs to different arguments"});return;}
      if(!old && session.calls.size>=MAX_CALLS){json(res,429,{error:"Native MCP turn call limit reached"});return;}
      if(!old&&session.requestContext)this.sessions.registrationGate?.assertRegistration(session.requestContext.snapshot.context.ref.rootContextId);
      const operationId=old?.operationId ?? randomUUID();
      const call=old ?? {operationId,digest,result:Promise.resolve().then(async()=>{
        if(session.inputReady&&!await session.inputReady())return toolError("Native MCP capability or tool access was revoked");
        if(!this.current(session) || !this.canCall(session,name,args))return toolError("Native MCP capability or tool access was revoked");
        try {
          if(this.ctx.requestContextPolicy)requireRequestContextPolicy(this.ctx,session.instance,name,args,session.requestContext?{coverage:"covered",lease:session.requestContext}:undefined);
          const value=await dispatchAgentOperation(this.dispatcherContext(session,name,args),session.instance,OPS[name]!,args,operationId,()=>this.current(session) && this.canCall(session,name,args));
          if(name==="report_result" && !failed(value) && value!==undefined && typeof args.target_instance==="string" && args.target_instance
            && typeof args.correlation_id==="string" && args.correlation_id) {
            const reported=session.reported.get(args.target_instance) ?? new Set<string>();
            reported.add(args.correlation_id);session.reported.set(args.target_instance,reported);
          }
          return result(value);
        } catch(error){return toolError(error instanceof Error ? error.message : "AgEnD tool failed");}
      })};
      if(!old){
        session.calls.set(body.callId,call);
        if(this.drainCalls.registrationGate){this.drainCalls.set(operationId,session);void call.result.then(()=>this.drainCalls.delete(operationId),()=>this.drainCalls.delete(operationId));}
      }
      const response=await call.result;
      if(!this.current(session)){json(res,401,{error:"Native MCP capability is invalid or expired"});return;}
      if(!this.canCall(session,name,args)) {
        json(res,403,{error:"Native MCP tool access was revoked"});return;
      }
      json(res,200,response);
    } catch(error) {json(res,400,{error:error instanceof SyntaxError ? "Invalid native MCP JSON" : "Invalid native MCP request"});}
  }
}
