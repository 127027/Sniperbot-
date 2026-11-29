// Offline journal acceptance benchmark. No bot, network, or production writes.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readRecordsWindow} from './recorder.mjs';
import {ScanEncoder,ScanDecoder} from './scan-journal.mjs';
const MiB=1048576,limit=200*MiB,target=4*1024*MiB;
const args=process.argv.slice(2),synthetic=args[0]==='--synthetic',real=args[0]==='--file'&&args[1];
const worker=args[0]==='--worker';
if(!synthetic&&!real&&!worker)throw Error('Usage: node r32/journal-benchmark.mjs --synthetic | --file /path/YYYY-MM-DD.jsonl');
const tmp=worker?null:fs.mkdtempSync(path.join(os.tmpdir(),'r32-benchmark-'));
const t=Date.parse('2026-11-29T00:00:00Z');
let file,dir;
const memory=()=>{const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,heapTotal:m.heapTotal,external:m.external,arrayBuffers:m.arrayBuffers};};
const log=(phase,data)=>console.log(JSON.stringify({phase,...data}));
async function fingerprint(file){const before=fs.statSync(file),h=createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);const after=fs.statSync(file);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('INPUT_CHANGED_DURING_HASH');return {size:after.size,mtimeMs:after.mtimeMs,sha256:h.digest('hex')};}
function snapshot(ts){return {mode:'PAPER_ONLY',ts,candidates:Array.from({length:2000},(_,i)=>({chain:'solana',address:'fixture-'+i,first_seen:t,last_seen:t,last_refresh:t,market_stale:false,discovery_kinds:['profile','boost'],market:{pool:'pool-'+i,observation_kind:'DEX_SCREENER_EXACT',market_source:'https://fixture.invalid/token/'+i,retrieved_at:new Date(t).toISOString(),price_usd:1,liquidity_usd:25000,volume_1h_usd:10000},fixture_payload:'x'.repeat(1400)})),coverage:{identities:2000,fresh_market:2000},pending_liquidity:[],receipts:[],errors:[]};}
function depth(v){let max=0;const stack=[[v,0]];while(stack.length){const [x,d]=stack.pop();max=Math.max(max,d);if(x&&typeof x==='object')for(const y of Object.values(x))stack.push([y,d+1]);}return max;}

// Each measured phase gets a fresh process; maxRSS is process-lifetime high water.
if(worker){
 const phase=args[1];file=path.resolve(args[2]);dir=path.dirname(file);
 const size=phase==='generate_mixed'?0:fs.statSync(file).size;let half=false,rows=0,scanCount=0,checkpoints=0,maxLine=0,latest=null;
 const decoder=phase==='reader_decoder'?new ScanDecoder():null;
 const baseline=memory(),started=performance.now();let peak=baseline.rss;
 log('baseline',{worker:phase,...baseline});
 let peakExternal=baseline.external,peakBuffers=baseline.arrayBuffers,peakHeap=baseline.heapUsed,peakHeapTotal=baseline.heapTotal;
 function sample(){const m=memory();peak=Math.max(peak,m.rss);peakExternal=Math.max(peakExternal,m.external);peakBuffers=Math.max(peakBuffers,m.arrayBuffers);peakHeap=Math.max(peakHeap,m.heapUsed);peakHeapTotal=Math.max(peakHeapTotal,m.heapTotal);return m;}
 const memoryPeaks=()=>({peak_sampled_external_bytes:peakExternal,peak_sampled_arrayBuffers_bytes:peakBuffers,peak_sampled_heap_bytes:peakHeap,peak_sampled_heap_total_bytes:peakHeapTotal});
 if(phase==='generate_mixed'){
  // An entire simulated day, 2,000 candidates, 10% price/time changes per scan.
  // This is a controlled workload, not a measurement of live market churn.
  const encoder=new ScanEncoder(),source=snapshot(0),fd=fs.openSync(file,'wx');
  let bytes=0,seq=0,deltaCount=0;const byKind={};
  try{
   for(let i=0;i<1440;i++){
    const at=t+i*60000;source.ts=i;
    for(let j=i%10;j<source.candidates.length;j+=10){
     const c=source.candidates[j];c.last_refresh=at;c.market.retrieved_at=new Date(at).toISOString();c.market.price_usd=1+i/10000;
    }
    const n=encoder.prepare(source,at);
    const row={version:1,mode:'PAPER_ONLY',session:'mixed-fixture',seq:++seq,at,kind:n.kind,data:n.data};
    const b=Buffer.from(JSON.stringify(row)+'\n');fs.writeFileSync(fd,b);n.commit();
    bytes+=b.length;byKind[n.kind]=(byKind[n.kind]??0)+b.length;
    if(n.kind==='scan_checkpoint')checkpoints++;else deltaCount++;
   }
  }finally{fs.closeSync(fd);}
  log('mixed_fixture',{bytes,checkpoints,deltas:deltaCount,bytes_by_kind:byKind,scope:'SCAN_ONLY_SIMULATED_DAY',elapsed_ms:performance.now()-started,pass:checkpoints===24&&deltaCount===1416});
 }else if(phase==='framing_only'){
  let length=0,total=0;
  for await(const chunk of fs.createReadStream(file,{highWaterMark:65536})){
   let pos=0;
   while(pos<chunk.length){
    const i=chunk.indexOf(10,pos),stop=i<0?chunk.length:i;
    length+=stop-pos;
    if(length>32*MiB)throw Error('RECORD_TOO_LARGE');
    if(i>=0){rows++;maxLine=Math.max(maxLine,length);length=0;}
    pos=i<0?chunk.length:i+1;
   }
   total+=chunk.length;sample();
   if(!half&&total>=size/2){half=true;log('reader_midpoint',{worker:phase,rows,bytes:total,...memory()});}
  }
  if(length){rows++;maxLine=Math.max(maxLine,length);}
  const elapsed=performance.now()-started;peak=Math.max(peak,sample().rss,process.resourceUsage().maxRSS*1024);
  log('worker_result',{worker:phase,rows,max_line_bytes:maxLine,elapsed_ms:elapsed,peak_rss_bytes:peak,...memoryPeaks(),diagnostic_only:true,pass:peak<limit&&elapsed<60000});
 }else if(phase==='codec'){
  const source=snapshot(1),encoder=new ScanEncoder(),d=new ScanDecoder();
  let heapPeak=baseline.heapUsed,encoded=0;
  for(let i=0;i<10;i++){
   const next={...source,ts:i,candidates:source.candidates.map((c,j)=>j%10===i%10?{...c,last_refresh:t+i*60000}:c)};
   const n=encoder.prepare(next,t+i*60000);const m=sample();
   heapPeak=Math.max(heapPeak,m.heapUsed);peak=Math.max(peak,m.rss);
   log('codec_after_prepare_before_commit',{iteration:i,kind:n.kind,...m});
   encoded+=Buffer.byteLength(JSON.stringify(n.data));n.commit();d.accept({kind:n.kind,data:n.data,at:t+i*60000,session:'benchmark'});
  }
  peak=Math.max(peak,memory().rss,process.resourceUsage().maxRSS*1024);
  log('worker_result',{worker:phase,peak_rss_bytes:peak,...memoryPeaks(),peak_sampled_heap_after_prepare_bytes:heapPeak,snapshot_bytes:Buffer.byteLength(JSON.stringify(source)),snapshot_depth:depth(source),encoded_bytes_10_scans:encoded,elapsed_ms:performance.now()-started,pass:peak<limit});
 }else{
  await readRecordsWindow(dir,{onlyFile:path.basename(file),onLineBytes:n=>{maxLine=Math.max(maxLine,n);},onProgress:bytes=>{if(!half&&bytes>=size/2){half=true;log('reader_midpoint',{worker:phase,rows,bytes,...memory()});}}},r=>{
   rows++;if(r.kind==='scan_checkpoint')checkpoints++;
   if(['scan','scan_checkpoint','scan_delta'].includes(r.kind)){scanCount++;if(decoder)latest=decoder.accept(r);}
   sample();
  });
  const elapsed=performance.now()-started;peak=Math.max(peak,memory().rss,process.resourceUsage().maxRSS*1024);
  log('worker_result',{worker:phase,rows,scanCount,checkpoints,max_line_bytes:maxLine,elapsed_ms:elapsed,peak_rss_bytes:peak,...memoryPeaks(),pass:peak<limit&&elapsed<60000});
 }
}else try{
 if(synthetic){
  dir=tmp;file=path.join(dir,'2026-11-29.jsonl');
  const fd=fs.openSync(file,'wx');let bytes=0,seq=0,scanBytes=0;const kinds={};
  try{
   const s=snapshot(1);const row=(kind,data)=>Buffer.from(JSON.stringify({version:1,mode:'PAPER_ONLY',session:'fixture',seq:++seq,at:t+seq*1000,kind,data})+'\n');
   const write=(kind,b)=>{fs.writeFileSync(fd,b);bytes+=b.length;kinds[kind]=(kinds[kind]??0)+b.length;if(kind==='scan')scanBytes+=b.length;};
   while(bytes<target){
    if(bytes===0||scanBytes/bytes<0.976){const b=row('scan',{snapshot:s});write('scan',b);}
    else {const kind=['signals','entry_summary','market','exit'][seq%4];write(kind,row(kind,{fixture_payload:'x'.repeat(kind==='signals'?100000:1000)}));}
   }
  }finally{fs.closeSync(fd);}
  log('fixture',{bytes,scan_share:scanBytes/bytes,bytes_by_kind:kinds});
 }else{
  file=path.resolve(real);if(!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(path.basename(file)))throw Error('INVALID_JOURNAL_FILENAME');
  // Isolate exactly the requested day without copying or changing the original.
  dir=path.dirname(file);
 }

 const before=await fingerprint(file);log('before',before);
 const results=[];
 for(const phase of ['framing_only','reader_only','reader_decoder','codec']){
  const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--worker',phase,file],{encoding:'utf8',maxBuffer:8*MiB,timeout:180000});
  if(child.stdout)process.stdout.write(child.stdout);if(child.stderr)process.stderr.write(child.stderr);
  const result=(child.stdout??'').split('\n').filter(s=>s.startsWith('{')).map(s=>JSON.parse(s)).find(x=>x.phase==='worker_result');
  results.push({...result,worker:phase,pass:child.status===0&&result?.pass===true,...(!result?{error:String(child.error??child.status)}:{})});
 }
 const after=await fingerprint(file),unchanged=JSON.stringify(before)===JSON.stringify(after);
 log('after',{...after,unchanged});
 let mixed=null;
 if(synthetic){
  const mixedDir=path.join(tmp,'mixed');fs.mkdirSync(mixedDir);const mixedFile=path.join(mixedDir,'2026-11-29.jsonl');
  const g=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--worker','generate_mixed',mixedFile],{encoding:'utf8',maxBuffer:8*MiB,timeout:480000});
  if(g.stdout)process.stdout.write(g.stdout);if(g.stderr)process.stderr.write(g.stderr);
  const fixture=(g.stdout??'').split('\n').filter(x=>x.startsWith('{')).map(x=>JSON.parse(x)).find(x=>x.phase==='mixed_fixture');
  const mixedResults=[];
  if(g.status===0&&fixture?.pass){
   const mixedBefore=await fingerprint(mixedFile);
   for(const phase of ['framing_only','reader_only','reader_decoder']){
    const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--worker',phase,mixedFile],{encoding:'utf8',maxBuffer:8*MiB,timeout:180000});
    if(child.stdout)process.stdout.write(child.stdout);if(child.stderr)process.stderr.write(child.stderr);
    const result=(child.stdout??'').split('\n').filter(x=>x.startsWith('{')).map(x=>JSON.parse(x)).find(x=>x.phase==='worker_result');
    mixedResults.push({...result,worker:phase,pass:child.status===0&&result?.pass===true});
   }
   const mixedAfter=await fingerprint(mixedFile),mixedUnchanged=JSON.stringify(mixedBefore)===JSON.stringify(mixedAfter);
   mixed={fixture,results:mixedResults,unchanged:mixedUnchanged,pass:mixedResults.filter(x=>!x.diagnostic_only).every(x=>x.pass)&&mixedUnchanged};
  }else mixed={fixture,pass:false,error:String(g.error??g.status)};
  log('mixed_acceptance',mixed);
 }
 const pass=results.filter(r=>!r.diagnostic_only).every(r=>r.pass)&&unchanged&&(!synthetic||mixed?.pass===true);
 log('acceptance',{pass,results,mixed,unchanged,scope:synthetic?'SYNTHETIC_ONLY':'REAL_SINGLE_FILE'});
 if(!pass)process.exitCode=1;
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
