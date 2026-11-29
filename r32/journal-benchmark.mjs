// Offline journal acceptance benchmark. No bot, network, or production writes.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {readRecordsWindow} from './recorder.mjs';
import {ScanEncoder,ScanDecoder} from './scan-journal.mjs';
const MiB=1048576,limit=200*MiB,target=4*1024*MiB;
const args=process.argv.slice(2),synthetic=args[0]==='--synthetic',real=args[0]==='--file'&&args[1];
if(!synthetic&&!real)throw Error('Usage: node r32/journal-benchmark.mjs --synthetic | --file /path/YYYY-MM-DD.jsonl');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'r32-benchmark-'));
const t=Date.parse('2026-11-29T00:00:00Z');
let file,dir;
const memory=()=>{const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,heapTotal:m.heapTotal,external:m.external,arrayBuffers:m.arrayBuffers};};
const log=(phase,data)=>console.log(JSON.stringify({phase,...data}));
async function fingerprint(file){const before=fs.statSync(file),h=createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);const after=fs.statSync(file);if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('INPUT_CHANGED_DURING_HASH');return {size:after.size,mtimeMs:after.mtimeMs,sha256:h.digest('hex')};}
function snapshot(ts){return {mode:'PAPER_ONLY',ts,candidates:Array.from({length:2000},(_,i)=>({chain:'solana',address:'fixture-'+i,first_seen:t,last_seen:t,last_refresh:t,market_stale:false,discovery_kinds:['profile','boost'],market:{pool:'pool-'+i,observation_kind:'DEX_SCREENER_EXACT',market_source:'https://fixture.invalid/token/'+i,retrieved_at:new Date(t).toISOString(),price_usd:1,liquidity_usd:25000,volume_1h_usd:10000},fixture_payload:'x'.repeat(1400)})),coverage:{identities:2000,fresh_market:2000},pending_liquidity:[],receipts:[],errors:[]};}
function depth(v){let max=0;const stack=[[v,0]];while(stack.length){const [x,d]=stack.pop();max=Math.max(max,d);if(x&&typeof x==='object')for(const y of Object.values(x))stack.push([y,d+1]);}return max;}
try{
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
 const baseline=memory();log('reader_baseline',baseline);
 let peak=baseline.rss,rows=0,half=false,latest=null,scanCount=0;
 const decoder=new ScanDecoder();
 const started=performance.now();
 await readRecordsWindow(dir,{onlyFile:path.basename(file),onProgress:bytes=>{if(!half&&bytes>=before.size/2){half=true;log('reader_midpoint',{rows,bytes,...memory()});}}},r=>{
  rows++;const m=memory();peak=Math.max(peak,m.rss);
  if(['scan','scan_checkpoint','scan_delta'].includes(r.kind)){latest=decoder.accept(r);scanCount++;}
 });
 const elapsed=performance.now()-started;peak=Math.max(peak,memory().rss,process.resourceUsage().maxRSS*1024);
 log('reader_result',{rows,scanCount,elapsed_ms:elapsed,peak_rss_bytes:peak,pass:peak<limit&&elapsed<60000});
 const source=latest??snapshot(1);
 const encoder=new ScanEncoder(),codecDecoder=new ScanDecoder();
 const codecBaseline=memory();let codecPeak=codecBaseline.rss,heapPeak=codecBaseline.heapUsed,codecBytes=0;
 for(let i=0;i<10;i++){
  const next={...source,ts:(source.ts??0)+i,candidates:source.candidates.map((c,j)=>j%10===i%10?{...c,last_refresh:t+i*60000}:c)};
  const n=encoder.prepare(next,t+i*60000);
  const m=memory();codecPeak=Math.max(codecPeak,m.rss);heapPeak=Math.max(heapPeak,m.heapUsed);
  log('codec_after_prepare_before_commit',{iteration:i,kind:n.kind,...m});
  codecBytes+=Buffer.byteLength(JSON.stringify(n.data));n.commit();
  codecDecoder.accept({kind:n.kind,data:n.data,at:t+i*60000,session:'benchmark'});
 }
 codecPeak=Math.max(codecPeak,memory().rss,process.resourceUsage().maxRSS*1024);
 log('codec_result',{snapshot_bytes:Buffer.byteLength(JSON.stringify(source)),snapshot_depth:depth(source),baseline:codecBaseline,peak_rss_bytes:codecPeak,peak_sampled_heap_bytes:heapPeak,encoded_bytes_10_scans:codecBytes,pass:codecPeak<limit});
 const after=await fingerprint(file),unchanged=JSON.stringify(before)===JSON.stringify(after);
 log('after',{...after,unchanged});
 const pass=peak<limit&&elapsed<60000&&codecPeak<limit&&unchanged;
 log('acceptance',{pass,reader_pass:peak<limit&&elapsed<60000,codec_pass:codecPeak<limit,unchanged,scope:synthetic?'SYNTHETIC_ONLY':'REAL_SINGLE_FILE'});
 if(!pass)process.exitCode=1;
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
