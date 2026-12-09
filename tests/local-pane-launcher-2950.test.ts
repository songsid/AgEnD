import {afterEach,expect,it,vi} from 'vitest';import {mkdtempSync,readdirSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
const f=vi.hoisted(()=>({exec:vi.fn(),spawn:vi.fn(),bundle:vi.fn()}));
vi.mock('../src/child-process.js',()=>({execFile:f.exec,spawn:f.spawn}));vi.mock('../src/runtime-bundle.js',()=>({createRuntimeBundle:f.bundle}));
import {raiseLocalPaneLayoutFloor} from "../src/local-pane-layout-floor.js";
import {launchLocalPaneRelay,localPaneScope} from '../src/local-pane-launcher.js';
const homes:string[]=[];afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});vi.resetAllMocks();});
function fixture(){const home=mkdtempSync(join(tmpdir(),'agend-local-pane-stage-'));homes.push(home);let allowed=true;const admit=()=>{if(!allowed)throw Error('revoked');};f.bundle.mockReturnValue({bytes:Buffer.from('fixed-code'),sha256:'a'.repeat(64)});f.exec.mockImplementation((file:string,args:string[],_opts:any,callback:any)=>{if(file==='wslpath')callback(null,{stdout:args[0]==='-u'?'/mnt/c/node.exe':'C:\\scratch\\'+(args[1].endsWith('.ps1')?'local-pane-stage.ps1':'runtime.zip'),stderr:''});else callback(null,{stdout:JSON.stringify({generation:null,node:'C:\\node.exe',relay:'C:\\scratch\\runtime-pane-stdio.js'}),stderr:''});return{};});f.spawn.mockReturnValue({stdio:'owned'});return{home,admit,revoke:()=>{allowed=false;}};}
it('stages only the fixed code bundle, rechecks admission and removes the transient ZIP',async()=>{const t=fixture();expect(await launchLocalPaneRelay(t.home,t.admit)).toEqual({stdio:'owned'});expect(f.bundle).toHaveBeenCalledOnce();expect(f.spawn).toHaveBeenCalledExactlyOnceWith('/mnt/c/node.exe',['C:\\scratch\\runtime-pane-stdio.js','legacy'],expect.objectContaining({shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']}));expect(readdirSync(t.home)).toEqual([]);const stage=f.exec.mock.calls.find(row=>row[0]!=='wslpath')!;expect(stage[1]).toEqual(expect.arrayContaining(['-Sha256','a'.repeat(64),'-Scope',localPaneScope(t.home)]));expect(stage[1]).not.toContain('-LayoutFloor');expect(JSON.stringify(stage)).not.toContain('credential');});
it('revocation while staging launches no relay and leaves no temporary ZIP',async()=>{const t=fixture(),old=f.exec.getMockImplementation()!;f.exec.mockImplementation((...args:any[])=>{if(args[0]!=='wslpath')t.revoke();return old(...args);});await expect(launchLocalPaneRelay(t.home,t.admit)).rejects.toThrow('revoked');expect(f.spawn).not.toHaveBeenCalled();expect(readdirSync(t.home)).toEqual([]);});
it('a malformed staging response cannot select another program',async()=>{const t=fixture(),old=f.exec.getMockImplementation()!;f.exec.mockImplementation((...args:any[])=>{if(args[0]!=='wslpath'){args[3](null,{stdout:JSON.stringify({generation:null,node:'C:\\cmd.exe',relay:'C:\\scratch\\other.js'}),stderr:''});return{};}return old(...args);});await expect(launchLocalPaneRelay(t.home,t.admit)).rejects.toThrow('verified');expect(f.spawn).not.toHaveBeenCalled();expect(readdirSync(t.home)).toEqual([]);});

it("requires a verifying read of the selector once the Fleet has a layout floor", async () => {
 const t = fixture();
 raiseLocalPaneLayoutFloor(t.home);
 await launchLocalPaneRelay(t.home, t.admit);
 const stage = f.exec.mock.calls.find(row => row[0] !== "wslpath")!;
 expect(stage[1]).toContain("-LayoutFloor");
 expect(f.spawn.mock.calls[0][1]).toEqual(["C:\\scratch\\runtime-pane-stdio.js", "legacy-guarded"]);
});
