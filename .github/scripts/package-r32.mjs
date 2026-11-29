import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';

const root=process.cwd();
const tmp=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP||'/tmp','r32-release-'));
const stage=path.join(tmp,'stage'),extracted=path.join(tmp,'extracted');
const dist=path.join(root,'dist');
const hashFile=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run=(cmd,args,opts={})=>{
  const r=spawnSync(cmd,args,{stdio:'inherit',...opts});
  if(r.status!==0)throw new Error(cmd+' '+args.join(' ')+' failed: '+String(r.error??r.status));
};
try {
  fs.mkdirSync(stage,{recursive:true});
  fs.mkdirSync(path.join(stage,'r32'),{recursive:true});
  fs.cpSync(path.join(root,'r32'),path.join(stage,'r32'),{
    recursive:true,
    filter:src=>path.basename(src)!=='Windows_R32_Pilot.bat'
  });
  fs.copyFileSync(path.join(root,'START.bat'),path.join(stage,'START.bat'));

  const codeFiles=['local-server.mjs','runtime.mjs','scanner.mjs','decision.mjs','providers.mjs','risk.mjs','mint-evidence.mjs','mint-checker.mjs','recorder.mjs','scan-journal.mjs','signals.mjs','transport.mjs','feed-watchdog.mjs','top-n.mjs','pilot-dashboard.html'];
  const codeHash=crypto.createHash('sha256');
  for(const name of codeFiles)codeHash.update(fs.readFileSync(path.join(stage,'r32',name)));
  const codeVersion=codeHash.digest('hex');
  fs.writeFileSync(path.join(stage,'code_version.txt'),codeVersion+'\n');

  const files=[];
  function walk(dir,base=''){
    for(const ent of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
      const abs=path.join(dir,ent.name),rel=path.posix.join(base,ent.name);
      if(ent.isDirectory())walk(abs,rel);
      else files.push({name:rel,sha256:hashFile(abs),size:fs.statSync(abs).size});
    }
  }
  walk(stage);
  const manifest={code_version:codeVersion,files,manifest_note:'Manifest hashes every packaged file except itself; self-hashing is intentionally excluded.'};
  fs.writeFileSync(path.join(stage,'SHA256-MANIFEST.json'),JSON.stringify(manifest,null,2)+'\n');

  fs.rmSync(dist,{recursive:true,force:true});fs.mkdirSync(dist,{recursive:true});
  const zip=path.join(dist,'R32-PAPER-ONLY.zip');
  run('zip',['-X','-qr',zip,'.'],{cwd:stage});
  run('unzip',['-q',zip,'-d',extracted]);

  const zipList=spawnSync('unzip',['-Z1',zip],{encoding:'utf8'});
  if(zipList.status!==0)throw new Error('ZIP_LIST_FAILED');
  const names=zipList.stdout.split(/\r?\n/).filter(Boolean);
  for(const required of ['START.bat','r32/paper.mjs','r32/decision.mjs','r32/scan-journal.mjs','r32/journal-benchmark.mjs','SHA256-MANIFEST.json','code_version.txt']){
    if(!names.includes(required))throw new Error('ZIP_MISSING_REQUIRED_FILE '+required);
  }
  if(names.some(n=>path.basename(n)==='Windows_R32_Pilot.bat'))throw new Error('ZIP_CONTAINS_LEGACY_STARTUP');
  const extractedManifest=JSON.parse(fs.readFileSync(path.join(extracted,'SHA256-MANIFEST.json'),'utf8'));
  if(extractedManifest.code_version!==codeVersion)throw new Error('MANIFEST_CODE_VERSION_MISMATCH');
  const listed=new Set(extractedManifest.files.map(x=>x.name));
  const actual=names.filter(n=>!n.endsWith('/')).filter(n=>n!=='SHA256-MANIFEST.json');
  if(actual.length!==listed.size||actual.some(n=>!listed.has(n)))throw new Error('MANIFEST_FILE_SET_MISMATCH');
  for(const item of extractedManifest.files){
    const file=path.join(extracted,item.name);
    if(!fs.existsSync(file))throw new Error('MANIFEST_FILE_MISSING '+item.name);
    if(fs.statSync(file).size!==item.size||hashFile(file)!==item.sha256)throw new Error('MANIFEST_HASH_MISMATCH '+item.name);
  }
  if(fs.readFileSync(path.join(extracted,'code_version.txt'),'utf8').trim()!==codeVersion)throw new Error('CODE_VERSION_FILE_MISMATCH');

  const modules=['runtime.mjs','scanner.mjs','mint-checker.mjs','mint-evidence.mjs','transport.mjs','feed-watchdog.mjs','risk.mjs','providers.mjs','decision.mjs','paper.mjs','recorder.mjs','scan-journal.mjs','signals.mjs','top-n.mjs'];
  const smoke=spawnSync(process.execPath,['--input-type=module','-e',
    "import {pathToFileURL} from 'node:url'; import path from 'node:path'; await Promise.all("+JSON.stringify(modules)+".map(name=>import(pathToFileURL(path.resolve('r32',name)))));"
  ],{cwd:extracted,stdio:'inherit',timeout:60000});
  if(smoke.status!==0)throw new Error('ZIP_EXTRACTED_IMPORT_CHAIN_FAILED');
  run(process.execPath,['--check',path.join(extracted,'r32','local-server.mjs')]);
  run(process.execPath,['--max-semi-space-size=8','--max-old-space-size=128',path.join(extracted,'r32','journal-benchmark.mjs'),'--synthetic'],{cwd:extracted,timeout:480000});

  fs.copyFileSync(path.join(extracted,'SHA256-MANIFEST.json'),path.join(dist,'SHA256-MANIFEST.json'));
  fs.copyFileSync(path.join(extracted,'code_version.txt'),path.join(dist,'code_version.txt'));
  console.log(JSON.stringify({phase:'zip_extraction_acceptance',pass:true,zip:'dist/R32-PAPER-ONLY.zip',code_version:codeVersion,manifest_files:extractedManifest.files.length,zip_entries:names.length,zip_contains_start_bat:true,zip_contains_legacy_pilot_bat:false,zip_extracted_imports:true,zip_extracted_benchmark:true,manifest_verified:true}));
} finally {fs.rmSync(tmp,{recursive:true,force:true});}
