// Single-writer, local-only paper simulation state. Called after coordinator
// receipt verification. No GitHub writes, wallets or real orders.
import path from "node:path";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {createEuroPaperLedger,simulateVerifiedPaperSignal} from "../core/paper-execution-v2.mjs";
const at=Date.parse,iso=n=>new Date(n).toISOString();
const valid=x=>x?.schema_version==="a02.local-paper-runtime.v1"&&x.mode==="PAPER_ONLY"&&x.no_trade===true&&x.ledger?.schema_version==="a02.eur-paper-ledger.v1"&&x.ledger.mode==="PAPER_ONLY"&&Number.isSafeInteger(x.ledger.cash_cents)&&x.ledger.cash_cents>=0&&Number.isSafeInteger(x.ledger.realized_pnl_cents)&&Array.isArray(x.ledger.positions)&&Array.isArray(x.ledger.events)&&Array.isArray(x.cycle_reports)&&Array.isArray(x.attempts);
const freshState=()=>({schema_version:"a02.local-paper-runtime.v1",mode:"PAPER_ONLY",no_trade:true,ledger:createEuroPaperLedger(),cycle_reports:[],attempts:[],updated_at:null});
export const paperStatePath=d=>path.join(d,"portfolio","eur-paper-runtime.json");
export async function readPaperState(d){const s=await readJson(paperStatePath(d),null);if(s!==null&&!valid(s))throw Error("LOCAL_PAPER_STATE_INVALID");return s;}
export function paperDashboard(s,now=Date.now()){
 if(!s)return {status:"NOT_INITIALIZED",mode:"PAPER_ONLY",cash_cents:null,realized_pnl_cents:null,positions:[],events:[],attempts:[],cycle_reports:[],unrealized_pnl_cents:null,real_money:false};
 if(!valid(s))return {...paperDashboard(null,now),status:"INVALID"};
 return {status:s.cycle_reports.at(-1)?.status??"READY",mode:"PAPER_ONLY",real_money:false,updated_at:s.updated_at,cash_cents:s.ledger.cash_cents,realized_pnl_cents:s.ledger.realized_pnl_cents,positions:s.ledger.positions,events:s.ledger.events.slice(-100).reverse(),attempts:s.attempts.slice(-100).reverse().map(({proof,...a})=>a),cycle_reports:s.cycle_reports.slice(-24).reverse(),unrealized_pnl_cents:null,buy_count:s.ledger.events.filter(e=>e.action==="BUY").length,sell_count:s.ledger.events.filter(e=>e.action==="SELL").length};
}
export class LocalPaperRuntime{
 constructor({dataDir,evidence,clock=Date.now,maxChecks=2}={}){
  if(typeof dataDir!=="string"||!evidence||!Number.isInteger(maxChecks)||maxChecks<1||maxChecks>10)throw Error("PAPER_RUNTIME_CONFIG_INVALID");
  this.dataDir=dataDir;this.evidence=evidence;this.clock=clock;this.maxChecks=maxChecks;
 }
 async initialize(){
  return withFileLock(path.join(this.dataDir,"locks","eur-paper-runtime.lock"),async()=>{const old=await readPaperState(this.dataDir);if(old)return old;const s={...freshState(),updated_at:iso(this.clock())};await writeJsonAtomic(paperStatePath(this.dataDir),s);return s;});
 }
 async processVerifiedReport(report){
  if(report?.schema_version!=="a02.paper-decision-report.v1"||report.mode!=="PAPER_ONLY"||report.no_trade!==true||typeof report.cycle_id!=="string"||!report.cycle_id)throw Error("PAPER_REPORT_INVALID");
  return withFileLock(path.join(this.dataDir,"locks","eur-paper-runtime.lock"),async()=>{
   let s=await readPaperState(this.dataDir)??freshState();
   const prior=s.cycle_reports.find(x=>x.cycle_id===report.cycle_id);if(prior)return prior;
   const signals=report.status==="SYSTEM_ERROR"?[]:report.research_signals?.signals??[];
   if(!Array.isArray(signals)||signals.length>12||new Set(signals.map(x=>x.signal_id)).size!==signals.length||signals.some(x=>x.cycle_id!==report.cycle_id))throw Error("PAPER_SIGNAL_BATCH_INVALID");
   const sorted=[...signals].sort((a,b)=>Number(b.action==="SELL")-Number(a.action==="SELL")||(a.rank??0)-(b.rank??0));
   let checks=0;const attempted=[];
   for(const signal of sorted){
    const previous=s.attempts.find(a=>a.signal_id===signal.signal_id);
    if(previous){attempted.push(previous);continue;}
    const now=this.clock(),position=s.ledger.positions.find(p=>p.asset_id===signal.asset_id);
    let status="BLOCKED",reason=null,proof=null;
    if(!Number.isFinite(at(signal.expires_at))||now>=at(signal.expires_at))reason="SIGNAL_EXPIRED";
    else if(signal.action==="BUY"&&(position||s.ledger.cash_cents<5000||s.ledger.positions.length>=10))reason=position?"ALREADY_OPEN":"PORTFOLIO_LIMIT";
    else if(signal.action==="SELL"&&!position)reason="NO_OPEN_POSITION";
    else if(checks>=this.maxChecks)reason="LOCAL_QUOTE_CHECK_BUDGET";
    else{
     checks++;
     try{const e=await this.evidence.collect(signal,position);proof=e.proof??null;const result=simulateVerifiedPaperSignal(s.ledger,{signal,quote:e.quote,risk:e.risk},this.clock());status=result.status;reason=result.reason;s={...s,ledger:result.ledger};}
     catch(error){reason=/^[A-Z0-9_:.-]{1,120}$/.test(error?.code??"")?error.code:"LOCAL_EVIDENCE_UNAVAILABLE";}
    }
    const a={signal_id:signal.signal_id,cycle_id:report.cycle_id,asset_id:signal.asset_id,action:signal.action,status,reason,attempted_at:iso(this.clock()),proof};
    s={...s,attempts:[...s.attempts,a],updated_at:iso(this.clock())};attempted.push(a);
    // Persist ledger and receipt together; no duplicate fill after restart.
    await writeJsonAtomic(paperStatePath(this.dataDir),s);
   }
   const fills=attempted.filter(a=>a.status==="SIMULATED_FILL"),summary={cycle_id:report.cycle_id,generated_at:iso(this.clock()),status:report.status==="SYSTEM_ERROR"?"SYSTEM_ERROR":fills.length?"PAPER_FILLS":signals.length?"SIGNALS_BLOCKED":"NO_SIGNAL",signal_count:signals.length,buy_count:fills.filter(a=>a.action==="BUY").length,sell_count:fills.filter(a=>a.action==="SELL").length,blocked_count:attempted.length-fills.length,unreviewed_open_asset_ids:report.research_signals?.unreviewed_open_asset_ids??[],reasons:[...new Set(attempted.map(a=>a.reason).filter(Boolean))]};
   s={...s,cycle_reports:[...s.cycle_reports,summary],updated_at:iso(this.clock())};await writeJsonAtomic(paperStatePath(this.dataDir),s);return summary;
  },{timeoutMs:1000});
 }
}
