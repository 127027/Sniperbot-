import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {Pilot,feedReceipt} from './runtime.mjs';
import {Transport} from './transport.mjs';
import {watchFeeds} from './feed-watchdog.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const dir=process.env.R32_DATA_DIR||path.join(process.env.LOCALAPPDATA||os.homedir(),'MemeSniperR32');
const transport=new Transport();
const bot=new Pilot({dir,readSignals:()=>transport.readSignals()});
bot.diag.code_version=createHash('sha256').update(['local-server.mjs','runtime.mjs','scanner.mjs','decision.mjs','providers.mjs','risk.mjs','mint-evidence.mjs','mint-checker.mjs','recorder.mjs','scan-journal.mjs','signals.mjs','transport.mjs','feed-watchdog.mjs','top-n.mjs','pilot-dashboard.html']
  .map(f=>fs.readFileSync(path.join(root,f))).reduce((a,b)=>Buffer.concat([a,b]))).digest('hex');
const host='127.0.0.1:3030',origin='http://'+host;
const server=http.createServer((req,res)=>{
  if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==origin)){res.writeHead(403);return res.end();}
  const url=new URL(req.url,origin);
  res.setHeader('Cache-Control','no-store');
  if(req.method==='GET'&&url.pathname==='/'){
    res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(fs.readFileSync(path.join(root,'pilot-dashboard.html')));
  }
  res.setHeader('Content-Type','application/json');
  if(req.method==='GET'&&url.pathname==='/api/state')return res.end(JSON.stringify(bot.view()));
  if(req.method==='GET'&&url.pathname==='/api/diag')return res.end(JSON.stringify(bot.view().diag));
  if(req.method==='POST'&&url.pathname==='/api/toggle'&&req.headers.origin===origin){
    bot.toggle();if(bot.state.enabled&&process.env.R32_OFFLINE!=='1'&&ready)void bot.entries();return res.end(JSON.stringify(bot.view()));
  }
  res.writeHead(404);res.end('{}');
});
let ready=false;
const lastReceived=new Map();
async function watchTick(){
 await bot.guard('feed_watchdog',async()=>{
  const {manifest,scorecard,qualityPolicy}=await transport.readControl();
  const policyOk=qualityPolicy?.sha&&bot.setQualityPolicy(qualityPolicy.feed);
  bot.diag.quality_policy={status:policyOk?'VALID':'MISSING_OR_INVALID_RETAIN_LAST',sha:qualityPolicy?.sha??null,read_at:qualityPolicy?.read_at??null,enforced:bot.qualityPolicy?.quality_parts_enforced===true};
  const now=Date.now(),run=Date.parse(scorecard.feed?.run_at),read=Date.parse(scorecard.read_at);
  const scorecardReceipt=feedReceipt(5,scorecard,new Date(now).toISOString(),
   scorecard.feed?.version===1&&scorecard.feed?.mode==='PAPER_ONLY'&&Array.isArray(scorecard.feed?.feed_checks)&&Number.isFinite(run)&&run<=read&&now-run<=90*60000);
  bot.recordReceipts([scorecardReceipt],now);
  const receipts=[...(bot.diag.feed_receipts??[]),scorecardReceipt];
  for(const r of receipts){
   if(['FETCHED','NOT_MODIFIED'].includes(r.transport_status)&&r.sha)lastReceived.set(r.dot,{sha:r.sha,run_at:r.run_at,read_at:r.read_at,fresh_valid:r.fresh_valid});
  }
  const rows=watchFeeds(manifest.sha?manifest.feed:null,receipts,now).map(r=>({...r,last_received:lastReceived.get(r.dot)??null}));
  bot.diag.feed_watchdog={checked_at:new Date(now).toISOString(),schedule_source:'OPERATOR_MANIFEST',manifest_sha:manifest.sha,
   manifest_transport_status:manifest.transport_status,manifest_error:manifest.error,manifest_valid_until:manifest.feed?.valid_until??null,
   dots:rows,alarm_count:rows.filter(r=>r.alarm).length};
 });
}
let lastPublished=0,lastEvidenceHash=null;
function evidenceSnapshot(now){
 const ev=new Map(bot.mintEvidence),attempts=new Map(bot.mintWorker.attempts);
 const hash=createHash('sha256').update(JSON.stringify([...ev].sort())).update(JSON.stringify([...attempts].sort())).digest('hex');
 return {ev,attempts,hash};
}
async function publish(onlyChanged=false){
 await bot.guard('publish',async()=>{
  const now=Date.now(),{ev,attempts,hash}=evidenceSnapshot(now);
  if(onlyChanged&&(hash===lastEvidenceHash||now-lastPublished<120000))return;
  bot.diag.queue=await transport.publish(bot.scanner.snapshot(),now,ev,attempts);
  lastPublished=Date.now();lastEvidenceHash=hash;
 });
}
async function entryTick(){
 if(!ready||bot.busy.entries||bot.busy.signals)return;
 await bot.signals();await bot.entries();await bot.guard('top_n',()=>bot.topNTick());
}
try { await bot.init(); }
catch(e){
 console.error('R32 START FAILED: journal initialization:',e?.stack??String(e));
 process.exit(1);
}
server.listen(3030,'127.0.0.1',()=>{
 console.log('R32 LOCAL PAPER PILOT '+origin);
 if(process.env.R32_OFFLINE==='1')return;
 void (async()=>{await bot.context();await bot.scan();ready=true;await publish();await entryTick();void watchTick();})();
 setInterval(()=>void bot.scan(),60000);
 setInterval(()=>void bot.context(),300000);
 setInterval(()=>void bot.exits(),60000);
 setInterval(()=>void entryTick(),60000);
 setInterval(()=>void watchTick(),60000);
 setInterval(()=>{if(ready)void bot.guard('hourly_report',()=>bot.hourlyReport());},15000);
 setInterval(()=>void publish(),600000);
 setInterval(()=>{if(ready)void bot.identityTick();},15000);
 setInterval(()=>{if(ready)void publish(true);},15000);
});
