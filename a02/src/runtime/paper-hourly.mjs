// Hourly heartbeat independent of a completed research cycle or GitHub.
import path from "node:path";
import {readJson,writeJsonAtomic} from "../storage/index.mjs";
import {inspectCoordinatorProgress} from "./coordinator-progress.mjs";
import {readPaperState} from "./local-paper-runtime.mjs";
const hour=3600000,at=Date.parse,iso=n=>new Date(n).toISOString();
const readSafe=async p=>{try{return await readJson(p,null);}catch{return {invalid:true};}};
export async function recordHourlyPaperStatus(dataDir,now=Date.now()){
 if(!Number.isFinite(now))throw Error("HOURLY_CLOCK_INVALID");
 const slot=Math.floor(now/hour)*hour,reportPath=path.join(dataDir,"status","paper-hourly.json");
 const prior=await readJson(reportPath,{schema_version:"a02.paper-hourly.v1",mode:"PAPER_ONLY",rows:[]});
 if(prior.schema_version!=="a02.paper-hourly.v1"||prior.mode!=="PAPER_ONLY"||!Array.isArray(prior.rows))throw Error("HOURLY_STATE_INVALID");
 if(prior.rows.some(r=>r.hour_utc===iso(slot)))return prior.rows.find(r=>r.hour_utc===iso(slot));
 const [collector,research,paper,progress]=await Promise.all([readSafe(path.join(dataDir,"status","collector.json")),readSafe(path.join(dataDir,"coordination","research-poll-v2-state.json")),readPaperState(dataDir).catch(()=>({invalid:true})),readSafe(path.join(dataDir,"status","coordinator.json"))]);
 const cp=inspectCoordinatorProgress(progress,now);
 const age=now-at(collector?.generated_at),fresh=Number.isFinite(age)&&age>=0&&age<=600000;
 const events=paper?.ledger?.events??[],attempts=paper?.attempts??[];
 const inPrevious=t=>at(t)>=slot-hour&&at(t)<slot;
 const previous=events.filter(e=>inPrevious(e.simulated_at)),checks=attempts.filter(e=>inPrevious(e.attempted_at));
 const row={hour_utc:iso(slot),recorded_at:iso(now),previous_hour_start_utc:iso(slot-hour),coverage:"LOCAL_SNAPSHOT_NOT_COMPLETE_MARKET_COVERAGE",collector_status:collector?.invalid?"INVALID":collector?.status??"NOT_STARTED",collector_age_seconds:Number.isFinite(age)&&age>=0?Math.round(age/1000):null,publication_status:collector?.publication_status??"UNKNOWN",cycle_id:research?.cycle_id??null,dot_id:research?.job?.dot_id??null,cycle_status:research?.invalid?"INVALID":research?.phase??"NOT_STARTED",reason:(cp.status==="RETRY_CHECK"?cp.reason:null)??research?.reason??collector?.last_error?.code??null,coordinator_stage:cp.stage,coordinator_status:cp.status,status:!fresh?"COLLECTOR_STALE_OR_UNAVAILABLE":paper?.invalid?"LEDGER_INVALID":research?.phase==="COMPLETE"?"CYCLE_COMPLETE":"CYCLE_PENDING_OR_UNAVAILABLE",buy_count:!paper||paper.invalid?null:previous.filter(e=>e.action==="BUY").length,sell_count:!paper||paper.invalid?null:previous.filter(e=>e.action==="SELL").length,blocked_count:!paper||paper.invalid?null:checks.filter(e=>e.status==="BLOCKED").length,cash_cents:paper?.ledger?.cash_cents??null,realized_pnl_cents:paper?.ledger?.realized_pnl_cents??null};
 const rows=[...prior.rows,row].sort((a,b)=>a.hour_utc.localeCompare(b.hour_utc)).slice(-168);
 await writeJsonAtomic(reportPath,{...prior,rows});return row;
}
