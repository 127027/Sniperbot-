import {makeAssetId,parseUtc} from "./index.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";

// Pure offline simulator. Inputs are internal normalized, explicitly authorized
// intents, NOT raw Dot feed results. No transport, wallet, network or side effects.
export function replayPaper({mode,policy,intents,marketPoints}){
 if(mode!=="PAPER_ONLY")throw Error("PAPER_ONLY_REQUIRED");
 if(!policy||!Array.isArray(intents)||!Array.isArray(marketPoints))throw Error("REPLAY_INPUT_INVALID");
 const {starting_cash_usd,stake_usd,max_open_positions,max_entries_per_hour,fee_bps,slippage_bps,max_market_age_seconds}=policy;
 if(![starting_cash_usd,stake_usd,max_market_age_seconds].every(x=>Number.isFinite(x)&&x>0)||![max_open_positions,max_entries_per_hour].every(x=>Number.isSafeInteger(x)&&x>0)||![fee_bps,slippage_bps].every(x=>Number.isFinite(x)&&x>=0&&x<10000))throw Error("EXPLICIT_REPLAY_POLICY_REQUIRED");
 const indexed=new Map();
 for(const p of marketPoints){
  if(validateMarketPoint(p).length||!p.pool_address)continue;
  const key=JSON.stringify([makeAssetId(p.chain_id,p.contract_address),p.source_id,p.pool_address]);
  if(!indexed.has(key))indexed.set(key,[]);indexed.get(key).push(p);
 }
 const order=intents.map((intent,index)=>({intent,index,at:parseUtc(intent.decided_at,"decided_at")})).sort((a,b)=>a.at-b.at||a.index-b.index);
 const open=new Map(),closed=[],events=[],seen=new Set(),entryTimes=[];
 let cash=starting_cash_usd;
 for(const {intent:i,at} of order){
  const id=makeAssetId(i.chain_id,i.contract_address),result={decision_id:i.decision_id,asset_id:id,decision:i.decision,decided_at:i.decided_at};
  const reject=reason=>events.push({...result,status:"REJECTED",reason});
  if(typeof i.decision_id!=="string"||!i.decision_id){reject("DECISION_ID_REQUIRED");continue;}
  if(seen.has(i.decision_id)){reject("DUPLICATE_DECISION");continue;}seen.add(i.decision_id);
  if(i.mode!=="PAPER_ONLY"||!["BUY","SELL"].includes(i.decision)){reject("PAPER_BUY_SELL_ONLY");continue;}
  const existing=open.get(id);
  if(i.decision==="BUY"){
   if(existing){reject("ALREADY_OPEN");continue;}
   if(i.entry_authorization!=="APPROVED_BY_TEST_HARNESS"){reject("ENTRY_AUTHORIZATION_REQUIRED");continue;}
   if(open.size>=max_open_positions){reject("OPEN_POSITION_LIMIT");continue;}
   if(entryTimes.filter(t=>t>at-3600000).length>=max_entries_per_hour){reject("HOURLY_ENTRY_LIMIT");continue;}
   if(cash<stake_usd){reject("INSUFFICIENT_CASH");continue;}
  }else if(!existing){reject("NO_OPEN_POSITION");continue;}
  // Keep pool and source consistent with entry for this prototype. No switching
  // to a better hindsight quote and no using data received after the decision.
  const source=existing?.source_id??i.source_id,pool=existing?.pool_address??i.pool_address;
  const key=JSON.stringify([id,source,pool]);
  const points=(indexed.get(key)??[]).filter(p=>Date.parse(p.observed_at)<=at&&Date.parse(p.received_at)<=at&&at-Date.parse(p.observed_at)<=max_market_age_seconds*1000);
  points.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)||Date.parse(b.received_at)-Date.parse(a.received_at));
  const p=points[0];if(!p){reject("NO_FRESH_POINT_IN_TIME_QUOTE");continue;}
  const slip=slippage_bps/10000,fee=fee_bps/10000;
  if(i.decision==="BUY"){
   const fill=p.price_usd*(1+slip),notional=stake_usd/(1+fee),entryFee=stake_usd-notional;
   const quantity=notional/fill;
   if(!Number.isFinite(quantity)||quantity<=0){reject("INVALID_QUANTITY");continue;}
   cash-=stake_usd;entryTimes.push(at);
   const pos={chain_id:i.chain_id,contract_address:i.contract_address,opened_at:i.decided_at,quantity,entry_price_usd:fill,status:"OPEN",entry_cost_usd:stake_usd,entry_fee_usd:entryFee,source_id:source,pool_address:pool};
   open.set(id,pos);events.push({...result,status:"SIMULATED_FILL",quote_observed_at:p.observed_at,quote_received_at:p.received_at,fill_price_usd:fill,quantity,fee_usd:entryFee});
  }else{
   const fill=p.price_usd*(1-slip),gross=existing.quantity*fill,exitFee=gross*fee,net=gross-exitFee;
   if(!Number.isFinite(net)||net<0){reject("INVALID_PROCEEDS");continue;}
   cash+=net;open.delete(id);closed.push({...existing,status:"CLOSED",closed_at:i.decided_at,exit_price_usd:fill,exit_fee_usd:exitFee,realized_pnl_usd:net-existing.entry_cost_usd});
   events.push({...result,status:"SIMULATED_FILL",quote_observed_at:p.observed_at,quote_received_at:p.received_at,fill_price_usd:fill,quantity:existing.quantity,fee_usd:exitFee});
  }
 }
 return{mode:"PAPER_ONLY",execution_model:"OFFLINE_AS_OF_QUOTE_SIMULATION",cash_usd:cash,realized_pnl_usd:closed.reduce((sum,p)=>sum+p.realized_pnl_usd,0),positions:[...open.values(),...closed],events};
}
