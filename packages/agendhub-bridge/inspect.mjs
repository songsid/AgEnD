import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {isBuiltin} from 'node:module';
import {posix} from 'node:path';

const pkg=JSON.parse(readFileSync('package.json'));
const lock=JSON.parse(readFileSync('package-lock.json'));
assert.equal(pkg.name,'@songsid/agendhub-bridge');
assert.equal(pkg.license,'MIT');
assert.deepEqual(pkg.files,['dist','LICENSE','README.md','package.json']);
assert.deepEqual(Object.keys(pkg.scripts).sort(),['build','inspect','test']);
assert.deepEqual(pkg.dependencies,{ws:'8.22.0'});
for(const field of ['optionalDependencies','devDependencies','peerDependencies','bundledDependencies','publishConfig'])assert.equal(pkg[field],undefined);
assert.deepEqual(Object.keys(lock.packages).sort(),['','node_modules/ws']);
const dep=lock.packages['node_modules/ws'];
assert.equal(dep.resolved,'https://registry.npmjs.org/ws/-/ws-'+pkg.dependencies.ws+'.tgz');
assert.match(dep.integrity,/^sha512-/);
if(process.env.GITHUB_REF_TYPE==='tag')assert.equal(process.env.GITHUB_REF_NAME,'bridge-v'+pkg.version);

const allowed=['LICENSE','README.md','package.json','dist/cli.js','dist/journal.js','dist/link.js','dist/oauth.js','dist/platform.js','dist/reply-socket.js','dist/vault-windows.js','dist/drivers/orca.js','dist/drivers/orca-rpc.js','dist/drivers/herdr.js','dist/drivers/mail.js','dist/drivers/command.js'];
// npm is npm.cmd on Windows, which only a shell can start; the arguments are fixed.
const [packed]=JSON.parse(execFileSync(process.platform==='win32'?'npm.cmd':'npm',['pack','--json','--ignore-scripts','--offline'],{shell:process.platform==='win32'}));
const tar=(...args)=>execFileSync('tar',[...args],{encoding:'utf8'});
// Windows tar lists with CRLF line ends.
assert.deepEqual(tar('-tzf',packed.filename).trim().split(/\r?\n/).sort(),allowed.map(f=>'package/'+f).sort());
for(const file of allowed){
  const body=tar('-xOzf',packed.filename,'package/'+file);
  assert.equal(body,readFileSync(file,'utf8'));
  if(!file.endsWith('.js'))continue;
  assert.doesNotMatch(body,/sourceMappingURL|\b(?:require|import)\s*\(/);
  // Parse static imports without executing package code. A CLI argument
  // such as --from is ordinary string data, not a module specifier.
  const imports=JSON.parse(execFileSync(process.execPath,['--experimental-vm-modules','--no-warnings','-e',
    "const m=new (require('node:vm').SourceTextModule)(require('node:fs').readFileSync(0,'utf8'));console.log(JSON.stringify(m.dependencySpecifiers))"
  ],{input:body,encoding:'utf8'}));
  for(const name of imports){
    if(isBuiltin(name)||name==='ws')continue;
    assert(name.startsWith('.')&&allowed.includes(posix.join(posix.dirname(file),name)),name);
  }
}
console.log(packed.filename);
