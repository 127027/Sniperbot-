import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';

const root=process.cwd();
const tmp=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP||'/tmp','r32-target-'));
const target=path.join(tmp,'package');
fs.mkdirSync(target,{recursive:true});
try {
  fs.cpSync(path.join(root,'r32'),path.join(target,'r32'),{recursive:true});
  fs.copyFileSync(path.join(root,'START.bat'),path.join(target,'START.bat'));
  const modules=['local-server.mjs','runtime.mjs','scanner.mjs','mint-checker.mjs','mint-evidence.mjs','transport.mjs','feed-watchdog.mjs','risk.mjs','providers.mjs','decision.mjs','paper.mjs','recorder.mjs','scan-journal.mjs','signals.mjs','top-n.mjs'];
  const smoke=spawnSync(process.execPath,['--input-type=module','-e',
    "import {pathToFileURL} from 'node:url'; import path from 'node:path'; await Promise.all("+JSON.stringify(modules)+".map(name=>import(pathToFileURL(path.resolve('r32',name)))));"
  ],{cwd:target,stdio:'inherit',timeout:60000});
  if(smoke.status!==0)throw new Error('TARGET_FOLDER_IMPORT_CHAIN_FAILED');

  const benchmark=spawnSync(process.execPath,[
    '--max-semi-space-size=8','--max-old-space-size=128',
    path.join(target,'r32','journal-benchmark.mjs'),'--synthetic'
  ],{cwd:target,stdio:'inherit',timeout:480000});
  if(benchmark.status!==0)throw new Error('TARGET_FOLDER_BENCHMARK_FAILED');

  const dist=path.join(root,'dist');
  fs.rmSync(dist,{recursive:true,force:true});
  fs.mkdirSync(dist,{recursive:true});
  const codeFiles=['local-server.mjs','runtime.mjs','scanner.mjs','decision.mjs','providers.mjs','risk.mjs','mint-evidence.mjs','mint-checker.mjs','recorder.mjs','scan-journal.mjs','signals.mjs','transport.mjs','feed-watchdog.mjs','top-n.mjs','pilot-dashboard.html'];
  const codeHash=crypto.createHash('sha256');
  for(const name of codeFiles)codeHash.update(fs.readFileSync(path.join(target,'r32',name)));
  const codeVersion=codeHash.digest('hex');
  fs.writeFileSync(path.join(target,'code_version.txt'),codeVersion+'\\n');

  const files=[];
  function walk(dir,base=''){
    for(const ent of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const abs=path.join(dir,ent.name),rel=path.posix.join(base,ent.name);
      if(ent.isDirectory())walk(abs,rel);
      else {
        const data=fs.readFileSync(abs);
        files.push({name:rel,sha256:crypto.createHash('sha256').update(data).digest('hex'),size:data.length});
      }
    }
  }
  walk(target);
  const manifest={code_version:codeVersion,files};
  fs.writeFileSync(path.join(target,'SHA256-MANIFEST.json'),JSON.stringify(manifest,null,2)+'\\n');
  const verify=JSON.parse(fs.readFileSync(path.join(target,'SHA256-MANIFEST.json'),'utf8'));
  for(const item of verify.files){
    const actual=crypto.createHash('sha256').update(fs.readFileSync(path.join(target,item.name))).digest('hex');
    if(actual!==item.sha256)throw new Error('MANIFEST_MISMATCH '+item.name);
  }
  const zip=path.join(dist,'R32-PAPER-ONLY.zip');
  const zipped=spawnSync('zip',['-X','-qr',zip,'.'],{cwd:target,stdio:'inherit'});
  if(zipped.status!==0)throw new Error('ZIP_CREATION_FAILED');
  fs.copyFileSync(path.join(target,'SHA256-MANIFEST.json'),path.join(dist,'SHA256-MANIFEST.json'));
  fs.copyFileSync(path.join(target,'code_version.txt'),path.join(dist,'code_version.txt'));
  console.log(JSON.stringify({phase:'package',pass:true,zip:'dist/R32-PAPER-ONLY.zip',code_version:codeVersion,files:files.length,includes_start_bat:true,includes_legacy_pilot_bat:false}));
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
