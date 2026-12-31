/** Host-owned managed credential launch. Specs/settings contain references only, never credential values. */
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync, opendirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { z } from "zod";
import { ClaudeCredentialVault, type ClaudeCredentialKind, type ClaudeCredentialMetadata } from "./claude-credential-vault.js";
import { shellQuote, UnsupportedCliError } from "./backend/types.js";
export interface ManagedClaudeBinding { home: string; profile: string | null; id: string; revision: number; kind: ClaudeCredentialKind | "subscription"; }
const bindingSchema = z.strictObject({ home:z.string().max(4096).refine(isAbsolute), profile:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).nullable(),
 id:z.string().uuid(), revision:z.number().int().positive().max(Number.MAX_SAFE_INTEGER), kind:z.enum(["api-key","setup-token","subscription"]) });
const specSchema = z.strictObject({ binding:bindingSchema, cwd:z.string().max(4096).refine(isAbsolute), configDir:z.string().max(4096).refine(isAbsolute),
 helperCommand:z.string().max(16384), settingsPaths:z.array(z.string().max(4096).refine(isAbsolute)).max(140), policyPaths:z.array(z.string().max(4096).refine(isAbsolute)).max(8), ready:z.boolean(), binary:z.string().max(4096), args:z.array(z.string().max(16384)).max(256), env:z.record(z.string(),z.string().max(8192)) });
export type ManagedClaudeSpec = z.infer<typeof specSchema>;
const unavailable = (why?: string) => new UnsupportedCliError(`Managed Claude credential is unavailable or its source changed.${why ? ` ${why}` : ""} Open Accounts on the local dashboard.`);
/**
 * M-3558: keys an organization's remote-settings.json may hold that cannot change how Claude signs in (an org that
 * pushes `{ channelsEnabled }` refused every start after the first). Any other key still refuses the launch; the
 * file is fingerprinted either way, so it changing during a start refuses that start.
 */
export const AUTH_NEUTRAL_REMOTE_KEYS: ReadonlyMap<string, (value: unknown) => boolean> = new Map([["channelsEnabled", (value: unknown) => typeof value === "boolean"]]);
/** The keys named in a refusal: a few, each a short plain word (the file is the organization's, not ours). */
const keyNames = (keys: string[]) => keys.slice(0, 3).map((k) => `"${k.replace(/[^\w.-]/g, "?").slice(0, 40)}"`).join(", ") + (keys.length > 3 ? ` and ${keys.length - 3} more` : "");
export function readClaudeCredentialSelection(home: string, profile: string | null): ClaudeCredentialMetadata | null {
 // Only proven absence of all managed state permits the legacy credential path.
 // existsSync hides access errors and dangling links, which must never select ambient auth.
 const present=(path:string):boolean=>{try{lstatSync(path);return true;}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return false;throw unavailable();}};
 const directory=present(join(home,"credential-vault")),keys=present(join(home,"credential-keys"));
 if (!present(join(home,"credential-vault","claude.sqlite"))) {
  if(directory||keys)throw unavailable();
  return null;
 }
 let vault:ClaudeCredentialVault|undefined;
 try {vault=new ClaudeCredentialVault(home);return vault.metadata(profile);}
 catch{throw unavailable();}finally{vault?.close();}
}
export function managedClaudeBinding(home:string,profile:string|null):ManagedClaudeBinding|null{
 const m=readClaudeCredentialSelection(home,profile);if(!m)return null;
 const kind=m.source==="subscription"?"subscription":m.kind;if(!kind)throw unavailable();
 return {home:resolve(home),profile,id:m.id,revision:m.revision,kind};
}
/** Includes disconnected managed records and unreadable state: never expose an old subscription's identity or meters. */
export function claudeSubscriptionSuppressed(home:string,profile:string|null):boolean{
 try{const m=readClaudeCredentialSelection(home,profile);return !!m&&m.source!=="subscription";}catch{return true;}
}

/**
 * M-4082: does this profile start on a saved managed credential (a setup-token or API key)? The launcher binds any
 * managed record (managedClaudeBinding), so such a profile does not stop at a sign-in prompt even when the CLI's own
 * login file is ended. Saved-but-unverified counts (a credential becomes verified only once an agent has run on it);
 * one whose last request failed (needs-replacement), a removed or subscription record, and unreadable state do not.
 */
export function managedClaudeUsable(home:string,profile:string|null):boolean{
 return managedClaudeAuthVerdict(home,profile)==="valid";
}
/**
 * M-4085: what a saved managed credential says about this login, for the auth check that confirms a pane's auth text.
 * The launcher starts on it, so the CLI's own (possibly ended) login says nothing: verified, saved-unverified and unknown
 * are "valid"; one whose last request was refused (needs-replacement) is "invalid". null: no managed credential (none,
 * removed, subscription) or unreadable state — the caller asks the CLI as before.
 */
export function managedClaudeAuthVerdict(home:string,profile:string|null):"valid"|"invalid"|null{
 try{
  const m=readClaudeCredentialSelection(home,profile);if(!m||m.source!=="managed"||m.kind===null)return null;
  return m.state==="verified"||m.state==="saved-unverified"||m.state==="unknown"?"valid":m.state==="needs-replacement"?"invalid":null;
 }catch{return null;}
}
export function currentManagedClaude(binding: ManagedClaudeBinding): boolean {
 const v=new ClaudeCredentialVault(binding.home);try{const m=v.metadata(binding.profile);return !!m&&m.id===binding.id&&m.revision===binding.revision&&(binding.kind==="subscription"?m.source==="subscription"&&m.kind===null:m.source==="managed"&&m.kind===binding.kind);}finally{v.close();}
}
export function competingClaudeEnv(key: string): boolean {
 return /^(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN|BASE_URL|CUSTOM_HEADERS|LOG|PROFILE|CONFIG_DIR)|CLAUDE_CODE_(?:OAUTH_.*|SESSION_ACCESS_TOKEN.*|API_KEY_HELPER.*|USE_(?:BEDROCK|VERTEX|FOUNDRY|GATEWAY|CLAUDE_GATEWAY))|NODE_OPTIONS|NODE_PATH|DEBUG|CLAUDE_CODE_DEBUG)$/.test(key);
}
export function managedClaudeEnv(base: NodeJS.ProcessEnv, extra: Record<string,string>, token?: string): NodeJS.ProcessEnv {
 if(Object.keys(base).some(key=>/^CLAUDE_CODE_.*SETTINGS.*$/.test(key)&&base[key]))throw unavailable();
 const env={...base};for(const key of Object.keys(env))if(competingClaudeEnv(key))delete env[key];
 for(const [key,value] of Object.entries(extra)) { if(competingClaudeEnv(key)&&value)throw unavailable();env[key]=value; }
 if(token!==undefined)env.CLAUDE_CODE_OAUTH_TOKEN=token;return env;
}
/**
 * M-4319 (Fable): the environment the runner launches the CLI with. A spec that pins CLAUDE_CONFIG_DIR carries it. One that
 * does not (the default login) must give the CLI exactly the config dir the auth-input proof read: any CLAUDE_CONFIG_DIR
 * inherited from the pane is dropped, and HOME must resolve to it (`$HOME/.claude`), or the launch is refused.
 */
export function managedClaudeLaunchEnv(base: NodeJS.ProcessEnv, spec: Pick<ManagedClaudeSpec,"env"|"configDir">, token?: string): NodeJS.ProcessEnv {
 const env=managedClaudeEnv(base,spec.env,token);
 if(spec.env.CLAUDE_CONFIG_DIR===undefined){
  delete env.CLAUDE_CONFIG_DIR;
  if(!env.HOME||!isAbsolute(env.HOME)||resolve(env.HOME,".claude")!==resolve(spec.configDir))throw unavailable();
 }
 return env;
}
function boundedFile(path: string, max: number): Buffer {
 let fd:number|undefined;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);const s=fstatSync(fd);if(!s.isFile()||s.size>max)throw unavailable();
  const bytes=Buffer.alloc(max+1);let count=0,n=0;do{n=readSync(fd,bytes,count,bytes.length-count,null);count+=n;}while(n>0&&count<bytes.length);
  if(count>max)throw unavailable();return bytes.subarray(0,count);}
 finally{if(fd!==undefined)closeSync(fd);}
}
export function readManagedClaudeSpec(path:string):ManagedClaudeSpec {
 try{const s=lstatSync(path);if(s.isSymbolicLink()||s.nlink!==1||(process.getuid&&s.uid!==process.getuid())||(process.platform!=="win32"&&(s.mode&0o077)))throw unavailable();
  const parsed=specSchema.parse(JSON.parse(boundedFile(path,65536).toString("utf8")));if(!parsed.ready)throw unavailable();return parsed;
 }catch{throw unavailable();}
}
/** Fingerprints of auth-source inputs, not their values. Policy changes during source probing refuse the launch. */
export function managedClaudeAuthInputs(spec:ManagedClaudeSpec):string {
 const paths=new Set<string>();
 const sourceIndex=spec.args.indexOf("--setting-sources"), isolated=sourceIndex>=0&&spec.args[sourceIndex+1]==="";
 if(!isolated)for(const path of spec.settingsPaths)paths.add(path);
 // Managed policy is loaded even when ordinary user/project settings sources are disabled.
 for(const path of spec.policyPaths){
  paths.add(path);const directory=join(dirname(path),"managed-settings.d");
  if(existsSync(directory)){
   if(lstatSync(directory).isSymbolicLink())throw unavailable();const entries:string[]=[];const dir=opendirSync(directory);let count=0;
   try{let entry;while((entry=dir.readSync())){if(++count>256)throw unavailable();if(!entry.name.startsWith(".")&&entry.name.endsWith(".json")){if(entries.length>=64)throw unavailable();entries.push(join(directory,entry.name));}}}finally{dir.closeSync();}
   for(const entry of entries)paths.add(entry);
  }
 }
 const remoteCache=join(spec.configDir,"remote-settings.json");
 if(existsSync(remoteCache)){
  let cache:unknown;try{cache=JSON.parse(boundedFile(remoteCache,1_048_576).toString("utf8"));}catch{throw unavailable();}
  // A dynamically supplied policy cannot be proven from auth status's source-class field: only keys that cannot
  // change how Claude signs in are allowed (AUTH_NEUTRAL_REMOTE_KEYS); the refusal names the others.
  if(!cache||typeof cache!=="object"||Array.isArray(cache))throw unavailable();
  // An allowed key must hold its own type too (channelsEnabled a boolean): anything else may not mean what it says.
  const blocking=Object.entries(cache).filter(([key,v])=>!AUTH_NEUTRAL_REMOTE_KEYS.get(key)?.(v)).map(([key])=>key);
  if(blocking.length)throw unavailable(`Claude's remote-settings.json (from your organization) has ${keyNames(blocking)}, which may change how Claude signs in.`);
  paths.add(remoteCache);
 }
 if(spec.env.CLAUDE_CODE_MANAGED_SETTINGS_PATH)throw unavailable();
 const settingsIndex=spec.args.indexOf("--settings"),settingsPath=spec.args[settingsIndex+1];
 if(settingsIndex<0||!settingsPath)throw unavailable();
 const ownRaw=boundedFile(settingsPath,1_048_576);let own:Record<string,unknown>;
 try{own=JSON.parse(ownRaw.toString("utf8"));}catch{throw unavailable();}
 if(!own||typeof own!=="object"||Array.isArray(own)||(spec.binding.kind==="api-key"?own.apiKeyHelper!==spec.helperCommand:own.apiKeyHelper!==undefined))throw unavailable();
 if(own.env&&typeof own.env==="object"&&Object.keys(own.env).some(key=>competingClaudeEnv(key)&&!(key==="NODE_OPTIONS"||key==="NODE_PATH")))throw unavailable();
 let total=ownRaw.length;
 const hashes:string[]=[createHash("sha256").update(ownRaw).digest("hex")];
 for(const path of [...paths].sort()){
  if(!existsSync(path)){hashes.push(path+":absent");continue;}
  let data:unknown;const raw=boundedFile(path,1_048_576);total+=raw.length;if(total>4_194_304)throw unavailable();try{data=JSON.parse(raw.toString("utf8"));}catch{throw unavailable();}
  if(!data||typeof data!=="object"||Array.isArray(data))throw unavailable();const r=data as Record<string,unknown>;
  if(["apiKeyHelper","awsAuthRefresh","awsCredentialExport","forceLoginMethod","forceLoginOrgUUID","forceLoginGatewayUrl","policyHelper","wslInheritsWindowsSettings"].some(key=>r[key]!==undefined))throw unavailable();
  if(r.env!==undefined){if(!r.env||typeof r.env!=="object"||Array.isArray(r.env))throw unavailable();if(Object.keys(r.env).some(competingClaudeEnv))throw unavailable();}
  hashes.push(path+":"+createHash("sha256").update(raw).digest("hex"));
 }
 return createHash("sha256").update(JSON.stringify(hashes)).digest("hex");
}
export interface ManagedClaudeRuntime { runner?:string; nodeArgs?:string[]; policyPaths?:string[]; settingsPaths?:string[]; }
export interface ManagedClaudeLaunch { binding:Readonly<ManagedClaudeBinding>; path:string; helper:string; sourceCurrent():boolean; command(args:string[], env:Record<string,string>, binary:string):string; }
/**
 * M-4319: `pinConfigDir` false — the default login with no CLAUDE_CONFIG_DIR of the fleet's own — leaves the CLI on its own
 * default (`~/.claude.json` with `~/.claude`), as a subscription launch of the same agent is: pinning CLAUDE_CONFIG_DIR to
 * `~/.claude` moves its global config to `~/.claude/.claude.json`, where no trust, onboarding or key approval was recorded.
 * `configDir` is the same directory either way, so the settings and policy proofs read what the CLI reads.
 */
export function prepareManagedClaudeLaunch(binding:ManagedClaudeBinding, instanceDir:string, cwd:string, configDir:string,
 runtime?:ManagedClaudeRuntime, pinConfigDir=true):ManagedClaudeLaunch {
 const adjacent=fileURLToPath(new URL("./claude-credential-runner.js",import.meta.url));
 const nodeArgs=runtime?.nodeArgs??[],runner=runtime?.runner??(existsSync(adjacent)?adjacent:join(dirname(adjacent),"..","dist","claude-credential-runner.js"));
 const policyPaths=runtime?.policyPaths??[process.platform==="darwin"?"/Library/Application Support/ClaudeCode/managed-settings.json":process.platform==="win32"?join(process.env.ProgramFiles||"C:\\Program Files","ClaudeCode","managed-settings.json"):"/etc/claude-code/managed-settings.json"];
 const settingsPaths=runtime?.settingsPaths??(()=>{
  const paths=[join(configDir,"settings.json")];let at=resolve(cwd),count=0;
  while(count++<64){
   // A named config directory replaces user settings; do not mistake the owner's default home for a project.
   if(at===resolve(homedir())&&at!==resolve(cwd))return paths;
   paths.push(join(at,".claude","settings.json"),join(at,".claude","settings.local.json"));
   const parent=dirname(at);if(existsSync(join(at,".git"))||parent===at)return paths;at=parent;
  }
  throw unavailable();
 })();
 if(!existsSync(runner))throw unavailable();
 const path=join(instanceDir,`claude-credential-${randomUUID()}.json`),prefix=[process.execPath,...nodeArgs,runner];
 const helper=[...prefix,"helper",path].map(shellQuote).join(" ");
 const frozenBinding=Object.freeze(bindingSchema.parse(binding));
 const ref:ManagedClaudeSpec={settingsPaths,policyPaths,helperCommand:helper,binding:frozenBinding,cwd:resolve(cwd),configDir:resolve(configDir),ready:false,binary:"",args:[],env:{}};
 const write=(spec:ManagedClaudeSpec)=>{const temp=path+".tmp";try{writeFileSync(temp,JSON.stringify(spec),{mode:0o600,flag:"wx"});renameSync(temp,path);}finally{try{unlinkSync(temp);}catch{}}};
 write(ref);
 let authInputs:string|undefined,specFingerprint:string|undefined;
 const fingerprint=(spec:ManagedClaudeSpec)=>createHash("sha256").update(JSON.stringify(spec)).digest("hex");
 return {binding:frozenBinding,path,helper,sourceCurrent(){
  try{const spec=readManagedClaudeSpec(path);return authInputs!==undefined&&fingerprint(spec)===specFingerprint&&currentManagedClaude(frozenBinding)&&managedClaudeAuthInputs(spec)===authInputs;}catch{return false;}
 },command(args,env,binary){
  if(!isAbsolute(binary))throw unavailable();
  const spec=specSchema.parse({...ref,ready:true,binary,args,env:{...env,...(pinConfigDir?{CLAUDE_CONFIG_DIR:resolve(configDir)}:{})}});
  if(!currentManagedClaude(frozenBinding))throw unavailable();managedClaudeEnv(process.env,spec.env);authInputs=managedClaudeAuthInputs(spec);specFingerprint=fingerprint(spec);write(spec);
  return [...prefix,"launch",path].map(shellQuote).join(" ");
 }};
}
/** M-5996: why the launcher refused a start: fixed words for the log and the pane, never a value it read. */
export type ManagedClaudeRefusal = "account-changed" | "settings-refused" | "settings-changed" | "check-slow" | "check-failed" | "signed-out" | "other-source";
const REFUSAL_WORDS: Readonly<Record<ManagedClaudeRefusal, string>> = {
 "account-changed": "the account changed while the start was being prepared",
 "settings-refused": "a settings file cannot be read or may change how Claude signs in",
 "settings-changed": "the settings changed during the sign-in check",
 "check-slow": "Claude's sign-in check did not answer in time",
 "check-failed": "Claude's sign-in check gave no usable answer",
 "signed-out": "Claude says this account is not signed in",
 "other-source": "Claude would use a different sign-in than the chosen one",
};
export const refusalLine = (why: ManagedClaudeRefusal): string => `AgEnD did not start Claude: ${REFUSAL_WORDS[why]}.`;
/** All tries together. It was 5 s for one try: a check that took longer ended the start, and nothing said why (M-5996). */
export const SOURCE_CHECK_MS = 30_000;
/** No network/provider validation of ours: this asks the CLI only which local source it selected. Null: the chosen one. */
export function probeManagedClaudeSource(spec:ManagedClaudeSpec,env:NodeJS.ProcessEnv,timeoutMs=SOURCE_CHECK_MS):ManagedClaudeRefusal|null {
 const index=spec.args.indexOf("--settings"),settings=index>=0?spec.args[index+1]:null;if(!settings)return "settings-refused";
 const isolated=spec.args.indexOf("--setting-sources");
 const args=["--settings",settings,...(isolated>=0?["--setting-sources",spec.args[isolated+1]!]:[]),"auth","status","--json"];
 const r=spawnSync(spec.binary,args,{cwd:spec.cwd,env,encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:Math.max(1,Math.ceil(timeoutMs)),maxBuffer:32768});
 if((r.error as NodeJS.ErrnoException|undefined)?.code==="ETIMEDOUT")return "check-slow";
 let data:Record<string,unknown>;try{data=JSON.parse(r.stdout||"");}catch{return "check-failed";}
 if(!data||typeof data!=="object")return "check-failed";
 if(data.loggedIn===false)return "signed-out";
 if(r.status!==0||data.loggedIn!==true)return "check-failed";
 return data.apiProvider==="firstParty"&&(spec.binding.kind==="subscription"?data.authMethod==="claude.ai":spec.binding.kind==="setup-token"?data.authMethod==="oauth_token":data.authMethod==="api_key_helper"&&data.apiKeySource==="apiKeyHelper")?null:"other-source";
}
/**
 * The whole proof before a start: the same account, the settings unchanged around the check, and the CLI on the chosen source.
 * A check that gave no good answer gets one more full proof while time is left. A changed account or changed settings refuse at
 * once: what the start was prepared with is not what is there now.
 */
export function proveManagedClaudeSource(spec:ManagedClaudeSpec,env:NodeJS.ProcessEnv,limitMs=SOURCE_CHECK_MS):ManagedClaudeRefusal|null {
 const until=performance.now()+limitMs;let why:ManagedClaudeRefusal|null=null;
 // A refusal that names its key (M-3558) keeps its own words; any other becomes the fixed ones.
 const inputs=():string|null=>{try{return managedClaudeAuthInputs(spec);}catch(e){if(e instanceof UnsupportedCliError&&/remote-settings/.test(e.message))throw e;return null;}};
 const before=inputs();if(before===null)return "settings-refused";   // once, for both tries: a change between them counts too
 for(let turn=0;turn<2;turn++){
  const left=until-performance.now();if(turn&&left<=0)break;
  why=probeManagedClaudeSource(spec,env,left);
  if(!currentManagedClaude(spec.binding))return "account-changed";
  if(inputs()!==before)return "settings-changed";
  if(!why||why==="check-slow")return why;
 }
 return why;
}

/** Keep the Buffer alive until the private pipe has accepted it, then erase our copy. */
export async function writeClaudeCredentialPipe(value:Buffer, output:{write:(value:Buffer,callback:(error?:Error|null)=>void)=>unknown}):Promise<void>{
 try{await new Promise<void>((resolve,reject)=>output.write(value,error=>error?reject(Error("credential pipe unavailable")):resolve()));}
 finally{value.fill(0);}
}
