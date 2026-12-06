// Pure EUR simulation ledger, not connected to a runtime or a wallet.
// Only verified local provider evidence and a scoped caller may enter this boundary.
// No network, orders, transfers, or side effects.
const int=x=>Number.isSafeInteger(x)&&x>=0;
const str=x=>typeof x==="string"&&x.length>0;
const raw=x=>typeof x==="string"&&/^[1-9][0-9]{0,99}$/.test(x);
const at=Date.parse;
const recent=(t,n,ms)=>Number.isFinite(at(t))&&at(t)<=n&&n-at(t)<=ms;
const match=(x,s)=>x?.asset_id===s.asset_id&&x.chain_id===s.chain_id&&x.contract_address===s.contract_address&&x.pool_address===s.pool_address;
const keys=["holder_coverage","sellability","contract_rights","executable_quote"];
export const EUR_PAPER_POLICY=Object.freeze({stake_cents:5000,starting_cash_cents:50000,max_positions:10,max_entries_per_hour:10,max_quote_age_ms:60000,max_risk_age_ms:300000,max_roundtrip_cost_bps:600});
export function createEuroPaperLedger(){return {schema_version:"a02.eur-paper-ledger.v1",mode:"PAPER_ONLY",cash_cents:EUR_PAPER_POLICY.starting_cash_cents,positions:[],events:[],realized_pnl_cents:0};}
function validateLedger(l){
 if(l?.schema_version!=="a02.eur-paper-ledger.v1"||l.mode!=="PAPER_ONLY"||!int(l.cash_cents)||!Number.isSafeInteger(l.realized_pnl_cents)||!Array.isArray(l.positions)||!Array.isArray(l.events))throw Error("LEDGER_INVALID");
 if(l.positions.some(p=>!str(p.asset_id)||!str(p.chain_id)||!str(p.contract_address)||!str(p.pool_address)||p.asset_id!==p.chain_id+":"+p.contract_address||!raw(p.quantity_raw)||p.entry_cost_cents!==EUR_PAPER_POLICY.stake_cents||!Number.isFinite(at(p.opened_at)))||new Set(l.positions.map(p=>p.asset_id)).size!==l.positions.length)throw Error("LEDGER_POSITIONS_INVALID");
 if(l.events.some(e=>!str(e.signal_id)||!["BUY","SELL"].includes(e.action)||!Number.isFinite(at(e.simulated_at))||!int(e.cash_after_cents))||new Set(l.events.map(e=>e.signal_id)).size!==l.events.length)throw Error("LEDGER_EVENTS_INVALID");
}
function commonSignalOK(s,n,ageMs){
 return s?.mode==="PAPER_ONLY"&&["BUY","SELL"].includes(s.action)&&str(s.run_id)&&str(s.cycle_id)&&str(s.chain_id)&&str(s.contract_address)&&str(s.pool_address)&&s.asset_id===s.chain_id+":"+s.contract_address&&s.signal_id===s.run_id+":"+s.asset_id+":"+s.action&&recent(s.generated_at,n,ageMs)&&Number.isFinite(at(s.expires_at))&&n<at(s.expires_at)&&at(s.expires_at)-at(s.generated_at)<=ageMs&&at(s.expires_at)>at(s.generated_at);
}
function dotSignalOK(s,n){
 return commonSignalOK(s,n,900000)&&s.authority==="DOT_5"&&s.status==="CONDITIONAL_RESEARCH_SIGNAL"&&s.execution_status==="BLOCKED_RESEARCH_PILOT";
}
function localSignalOK(s,n){
 return commonSignalOK(s,n,90000)&&s.no_trade===true&&s.chain_id==="solana:mainnet-beta"&&s.run_id.startsWith("local-strategy-")&&s.authority==="LOCAL_STRATEGY"&&s.status==="CONDITIONAL_LOCAL_STRATEGY_SIGNAL"&&s.execution_status==="PAPER_SIMULATION_ONLY";
}
function quoteOK(q,s,n){
 return match(q,s)&&q.source_kind==="LAPTOP_VERIFIED_QUOTE"&&q.status==="QUOTED_NOT_EXECUTED"&&q.signal_id===s.signal_id&&str(q.evidence_id)&&str(q.fx_evidence_id)&&recent(q.retrieved_at,n,EUR_PAPER_POLICY.max_quote_age_ms)&&at(q.retrieved_at)>=at(s.generated_at)&&raw(q.quantity_raw)&&int(q.net_exit_cents);
}
function riskOK(r,s,n){
 return match(r,s)&&r.source_kind==="LAPTOP_VERIFIED_RISK"&&r.signal_id===s.signal_id&&str(r.evidence_id)&&recent(r.checked_at,n,EUR_PAPER_POLICY.max_risk_age_ms)&&at(r.checked_at)>=at(s.generated_at)&&(keys.every(k=>r[k]==="VERIFIED")||r.scope==="CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY"&&r.holder_coverage==="VERIFIED"&&r.contract_rights==="VERIFIED"&&r.sellability==="QUOTED_NOT_EXECUTED"&&r.executable_quote==="PAPER_ROUTE_QUOTED");
}
export function simulateVerifiedPaperSignal(ledger,{signal,quote,risk},nowMs=Date.now()){
 return simulate(ledger,signal,quote,risk,nowMs,false);
}
export function simulateVerifiedLocalStrategySignal(ledger,{signal,quote,risk},nowMs=Date.now()){
 return simulate(ledger,signal,quote,risk,nowMs,true);
}
function simulate(ledger,signal,quote,risk,nowMs,local){
 validateLedger(ledger);const p=EUR_PAPER_POLICY;
 const reject=reason=>({ledger,status:"BLOCKED",reason});
 if(!Number.isFinite(nowMs)||!(local?localSignalOK(signal,nowMs):dotSignalOK(signal,nowMs)))return reject(local?"EXPLICIT_FRESH_LOCAL_SIGNAL_REQUIRED":"EXPLICIT_FRESH_DOT_SIGNAL_REQUIRED");
 if(ledger.events.some(e=>e.signal_id===signal.signal_id))return reject("DUPLICATE_SIGNAL");
 if(ledger.events.some(e=>at(e.simulated_at)>nowMs))return reject("LEDGER_CLOCK_INVALID");
 if(!quoteOK(quote,signal,nowMs))return reject("FRESH_EXACT_LOCAL_QUOTE_REQUIRED");
 const pos=ledger.positions.find(x=>x.asset_id===signal.asset_id);
 const simulated_at=new Date(nowMs).toISOString();
 let cash=ledger.cash_cents,positions=ledger.positions,realized=ledger.realized_pnl_cents,pnl=null;
 if(signal.action==="BUY"){
  if(pos)return reject("ALREADY_OPEN");
  if(!Number.isInteger(signal.rank)||signal.rank<1||signal.rank>10)return reject("BUY_RANK_INVALID");
  if(!riskOK(risk,signal,nowMs)||risk.scope&&risk.scope!==quote.scope)return reject("VERIFIED_LOCAL_RISK_REQUIRED");
  const maxCostBps=local?300:p.max_roundtrip_cost_bps;
  if(quote.entry_total_cents!==p.stake_cents||quote.net_exit_cents>p.stake_cents*2||Math.max(0,p.stake_cents-quote.net_exit_cents)*10000>p.stake_cents*maxCostBps)return reject("ROUNDTRIP_COST_OR_BUDGET_INVALID");
  if(cash<p.stake_cents||positions.length>=p.max_positions)return reject("PORTFOLIO_LIMIT");
  if(ledger.events.filter(e=>e.action==="BUY"&&at(e.simulated_at)>nowMs-3600000).length>=p.max_entries_per_hour)return reject("HOURLY_ENTRY_LIMIT");
  cash-=p.stake_cents;
  positions=[...positions,{asset_id:signal.asset_id,chain_id:signal.chain_id,contract_address:signal.contract_address,pool_address:signal.pool_address,quantity_raw:quote.quantity_raw,entry_cost_cents:p.stake_cents,opened_at:simulated_at,entry_signal_id:signal.signal_id,entry_quote_evidence_id:quote.evidence_id,...(local?{entry_authority:"LOCAL_STRATEGY",peak_net_return_bps:0}:{})}];
 }else{
  if(!pos||!match(pos,signal))return reject("EXACT_OPEN_POSITION_REQUIRED");
  if(local&&pos.entry_authority!=="LOCAL_STRATEGY")return reject("EXACT_LOCAL_STRATEGY_POSITION_REQUIRED");
  if(!local&&pos.entry_authority==="LOCAL_STRATEGY")return reject("EXACT_RESEARCH_POSITION_REQUIRED");
  if(quote.quantity_raw!==pos.quantity_raw)return reject("EXIT_QUANTITY_MISMATCH");
  // Adverse risk must not prohibit an otherwise verified simulated exit.
  cash+=quote.net_exit_cents;pnl=quote.net_exit_cents-pos.entry_cost_cents;realized+=pnl;
  positions=positions.filter(x=>x!==pos);
 }
 if(!int(cash)||!Number.isSafeInteger(realized))return reject("LEDGER_AMOUNT_OVERFLOW");
 const event={signal_id:signal.signal_id,asset_id:signal.asset_id,action:signal.action,simulated_at,quote_evidence_id:quote.evidence_id,fx_evidence_id:quote.fx_evidence_id,risk_evidence_id:signal.action==="BUY"?risk.evidence_id:null,quantity_raw:quote.quantity_raw,cash_after_cents:cash,realized_pnl_cents:pnl,execution_model:"EUR_QUOTED_PAPER_NOT_EXECUTED",...(local?{authority:"LOCAL_STRATEGY"}:{})};
 return {status:"SIMULATED_FILL",reason:null,event,ledger:{...ledger,cash_cents:cash,positions,realized_pnl_cents:realized,events:[...ledger.events,event]}};
}
