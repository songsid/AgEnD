import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
test('bridge provenance identifies the GitHub repository and package directory',()=>{
  const pkg=JSON.parse(readFileSync('package.json'));
  assert.deepEqual(pkg.repository,{
    type:'git',
    url:'git+https://github.com/songsid/AgEnD.git',
    directory:'packages/agendhub-bridge'
  });
  const lock=JSON.parse(readFileSync('package-lock.json'));
  assert.equal(lock.version,pkg.version);
  assert.equal(lock.packages[''].version,pkg.version);
});

test('packed files, install scripts and dependencies stay within the bridge boundary',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'bridge-pack-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  for(const file of ['src','build.mjs','inspect.mjs','package-lock.json','package.json','README.md','LICENSE']){
    cpSync(file,join(cwd,file),{recursive:true});
  }
  const spawn=file=>spawnSync(process.execPath,[file],{cwd,encoding:'utf8',env:{...process.env,GITHUB_REF_TYPE:''}});
  const run=file=>spawn(file).status;
  // On failure, show why (the exit code alone hid a Windows-only cause).
  for(const file of ['build.mjs','inspect.mjs']){const r=spawn(file);assert.equal(r.status,0,file+': '+(r.stderr||r.error||'').toString().slice(-1500));}
  const manifest=join(cwd,'package.json');
  const base=JSON.parse(readFileSync(manifest));
  for(const change of [{scripts:{...base.scripts,postinstall:'exit 0'}},{dependencies:{ws:'git+https://example.invalid/ws'}}]){
    writeFileSync(manifest,JSON.stringify({...base,...change}));
    assert.equal(run('inspect.mjs'),1);
  }
  writeFileSync(manifest,readFileSync('package.json'));
  writeFileSync(join(cwd,'dist','local.map'),'{}');
  assert.equal(run('inspect.mjs'),1);
  rmSync(join(cwd,'dist','local.map'));
  writeFileSync(join(cwd,'dist','cli.js'),"import '../../../src/cli.js';");
  assert.equal(run('inspect.mjs'),1);
});
