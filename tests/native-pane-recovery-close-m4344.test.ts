/** M-4344: the recovery dialog asks a stopped-process attestation only when AgEnD cannot close the pane itself. */
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p:AppPage, Recovery:any;
const launchId="12345678-1234-4321-abcd-123456789099";
beforeAll(async()=>{p=page({url:"http://localhost/ui",storage:{agend_lang:"en"}});const {setLang}=await import("/assets/app-i18n.js");setLang("en",{store:false});Recovery=(await import("/ui/js/native-pane-recovery.js")).NativePaneRecovery;});
afterEach(async()=>{await p.unmount();});
afterAll(()=>p.restore());
const buttons=()=>Array.from(p.document.querySelectorAll("button")) as any[];
const boxes=()=>Array.from(p.document.querySelectorAll("input[type=checkbox]")) as any[];
const mount=async(recovery:any)=>{const fetch=vi.fn(async(_path:string,_options:any)=>({ok:true,json:async()=>({})}));await p.mount(h(Recovery,{name:"native",inst:{native_adapter:"pane",native_recovery:recovery},lease:{current:()=>true,fetch}}));return fetch;};

it("a pane AgEnD can close: the banner says so, the dialog asks no attestation and sends leave to close",async()=>{
 const fetch=await mount({kind:"exit-unconfirmed",launchId,closes:true});
 expect(p.root.textContent).toContain("closes the pane if Windows still runs it");
 fire(buttons().find(b=>b.textContent==="Recover saved session"),"click");await settle(3);
 expect(boxes()).toHaveLength(0);
 expect(p.root.textContent).toContain("AgEnD asks Windows to close this agent's pane");
 expect(p.root.textContent).not.toContain("I have stopped all Windows processes");
 fire(buttons().find(b=>b.textContent==="Close the pane and recover"),"click");await settle(4);
 expect(fetch).toHaveBeenCalledOnce();expect(fetch.mock.calls[0][0]).toBe("/ui/instances/native/recover-pane");
 expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toEqual({closePane:true,launchId});
});

it("a pane AgEnD cannot close (no binding here): the banner asks for a stop, and the attestation is still required",async()=>{
 const fetch=await mount({kind:"exit-unconfirmed",launchId});
 expect(p.root.textContent).toContain("An administrator can recover it after stopping its Windows processes");
 expect(p.root.textContent).not.toContain("closes the pane");
 fire(buttons().find(b=>b.textContent==="Recover saved session"),"click");await settle(3);
 const confirm=buttons().find(b=>b.textContent==="Processes stopped — recover session");
 expect(confirm.disabled).toBe(true);
 fire(confirm,"click");await settle(2);expect(fetch).not.toHaveBeenCalled();
 const box=boxes()[0];box.checked=true;fire(box,"change");await settle(3);
 fire(buttons().find(b=>b.textContent==="Processes stopped — recover session"),"click");await settle(4);
 expect(fetch).toHaveBeenCalledOnce();expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toEqual({confirmedStopped:true,launchId});
});

it("a dialog opened while the pane was closable closes when that changes, so it never sends leave to close for it",async()=>{
 const fetch=await mount({kind:"exit-unconfirmed",launchId,closes:true});
 fire(buttons().find(b=>b.textContent==="Recover saved session"),"click");await settle(3);
 const stale=buttons().find(b=>b.textContent==="Close the pane and recover");
 await p.mount(h(Recovery,{name:"native",inst:{native_adapter:"pane",native_recovery:{kind:"exit-unconfirmed",launchId}},lease:{current:()=>true,fetch}}));await settle(3);
 expect(buttons().find(b=>b.textContent==="Close the pane and recover")).toBeUndefined();
 fire(stale,"click");await settle(3);expect(fetch).not.toHaveBeenCalled();
});
