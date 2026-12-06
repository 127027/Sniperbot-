// Repeated bounded WebSocket sessions, with gaps explicitly reported.
// Read-only Solana logs and capped getTransaction fallback; no trading.
import path from "node:path";
import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {workerLifecycle} from "./worker-lifecycle.mjs";
import {writeJsonAtomic} from "../storage/index.mjs";
import {SourceRateLimiter} from "../adapters/source-rate-limiter.mjs";
import {persistPoolLead} from "./pool-event-inbox.mjs";
import {observePumpSwap} from "../../research/strategy-2026/a02-pumpswap-pilot/stream.mjs";
import {PUMPSWAP_PROGRAM_ID,decodePumpSwapLogs,decodePumpSwapTransaction,hasScopedPumpSwapInstruction} from "../../research/strategy-2026/a02-pumpswap-pilot/pumpswap-events.mjs";
const cfg=JSON.parse(await readFile(new URL("../../config/defaults.json",import.meta.url),"utf8"));
if(cfg.mode!=="PAPER_ONLY")throw Error("PAPER_ONLY_REQUIRED");
const dir=path.resolve(process.cwd(),cfg.runtime?.data_directory??".a02-data"),statusFile=path.join(dir,"status","pool-events.json");
const limiter=new SourceRateLimiter({dataDir:dir});
let stop=false,failures=0,previousEnd=null;const beat=workerLifecycle(()=>{stop=true;});
const iso=n=>new Date(n).toISOString();
while(!stop){
 const start=Date.now(),gap=previousEnd===null?null:Math.max(0,start-previousEnd);
 let stored=0,duplicates=0,errors=0,chain=Promise.resolve();
 try{
  beat("SUBSCRIBING");
  await writeJsonAtomic(statusFile,{schema_version:"a02.pool-event-status.v1",mode:"PAPER_ONLY",no_trade:true,status:"CONNECTING",generated_at:iso(start),scope:"PUMPSWAP_ONLY",coverage:"UNKNOWN",reconnect_gap_ms:gap,backfill:"NOT_IMPLEMENTED"});
  await limiter.acquire("solana-pumpswap:connections",6,60000);
  const report=await observePumpSwap({program:PUMPSWAP_PROGRAM_ID,newPoolsOnly:true,decodeLogs:decodePumpSwapLogs,decodeTransaction:decodePumpSwapTransaction,hasScopedInstruction:hasScopedPumpSwapInstruction,durationMs:60000,maxNotifications:12000,maxCpiReads:3,
   fetchImpl:async(...args)=>{await limiter.acquire("solana-pumpswap:transaction-read",3,60000);return fetch(...args);},
   onEvent:event=>{chain=chain.then(async()=>{try{const x=await persistPoolLead(dir,event);if(x.stored)stored++;else duplicates++;}catch{errors++;}});}
  });
  await chain;
  previousEnd=Date.parse(report.observed_until);
  const healthy=report.status==="OBSERVED"&&report.reason==="TIME_LIMIT"&&errors===0;
  failures=healthy?0:Math.min(6,failures+1);
  const summary={schema_version:"a02.pool-event-status.v1",mode:"PAPER_ONLY",no_trade:true,status:healthy?"OBSERVING":"PARTIAL",generated_at:iso(Date.now()),scope:"PUMPSWAP_ONLY",coverage:"UNKNOWN",backfill:"NOT_IMPLEMENTED",reconnect_gap_ms:gap,window_started_at:report.started_at,window_ended_at:report.observed_until,first_slot:report.first_slot,last_slot:report.last_slot,reason:report.reason,subscription_status:report.status,notifications:report.stats.notifications,create_events:report.stats.create_events,stored,duplicates,persistence_errors:errors,cpi_reads:report.stats.cpi_reads,cpi_unavailable:report.stats.cpi_unavailable,cpi_failures:report.stats.cpi_failures};
  await writeJsonAtomic(statusFile,summary);beat(summary.status,summary.reason);console.log(JSON.stringify({process:"pool-events",...summary}));
 }catch{
  await chain;failures=Math.min(6,failures+1);previousEnd=Date.now();beat("ERROR","POOL_EVENT_OBSERVATION_FAILED");
  await writeJsonAtomic(statusFile,{schema_version:"a02.pool-event-status.v1",mode:"PAPER_ONLY",no_trade:true,status:"ERROR",generated_at:iso(Date.now()),scope:"PUMPSWAP_ONLY",coverage:"UNKNOWN",backfill:"NOT_IMPLEMENTED",reason:"POOL_EVENT_OBSERVATION_FAILED",stored,duplicates,persistence_errors:errors}).catch(()=>{});
 }
 if(!stop)await delay(failures?Math.min(60000,1000*2**failures):1000);
}
await writeJsonAtomic(statusFile,{schema_version:"a02.pool-event-status.v1",mode:"PAPER_ONLY",no_trade:true,status:"STOPPED",generated_at:iso(Date.now()),scope:"PUMPSWAP_ONLY",coverage:"UNKNOWN",backfill:"NOT_IMPLEMENTED"});
