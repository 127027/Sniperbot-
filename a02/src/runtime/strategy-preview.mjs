// Read-only live integration of the Codex strategy with the actual local catalog.
// No market/provider calls, no fabricated classification, risk, FX or quotes,
// no ledger mutation, no dependency on GitHub or Dot completion.
import path from "node:path";
import {readJson,writeJsonAtomic} from "../storage/index.mjs";
import {readPaperState} from "./local-paper-runtime.mjs";
import {evaluateTopTen} from "../../research/strategy-2026/a02-top10/top10.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
const at=Date.parse,iso=n=>new Date(n).toISOString(),providers=new Set(["dexscreener","geckoterminal"]);
const fresh=(t,n,ms)=>Number.isFinite(at(t))&&at(t)<=n&&n-at(t)<=ms;
const bounded=(x,n)=>Number.isSafeInteger(x)&&x>=0&&x<=n;
const id=x=>typeof x==="string"&&x.length>0&&x.length<=128&&!/\s/.test(x);
function validPoint(p,c,pool,source,now){
 return p&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&p.pool_address===pool&&p.source_id===source&&p.data_quality?.observation_time_basis==="REQUEST_STARTED_AT"&&validateMarketPoint(p).length===0&&at(p.received_at)>=at(p.observed_at)&&at(p.received_at)<=now;
}
function marketFor(c,now){
 const cur=c.current_market,pool=cur?.pool_address,source=cur?.source_id;
 if(!id(pool)||!providers.has(source)||!validPoint(cur,c,pool,source,now)||!fresh(cur.observed_at,now,90000))return {market:null,reason:"CURRENT_MARKET_UNAVAILABLE"};
 const map=new Map(),conflicts=new Set();
 for(const p of [...(Array.isArray(c.market_history)?c.market_history:[]),cur]){
  if(!validPoint(p,c,pool,source,now))continue;
  const time=at(p.observed_at),previous=map.get(time);
  if(previous&&JSON.stringify(previous)!==JSON.stringify(p))conflicts.add(time);else map.set(time,p);
 }
 const t=at(cur.observed_at);
 if(conflicts.has(t))return {market:null,reason:"CONFLICTING_CURRENT_OBSERVATION"};
 const select=(min,max)=>[...map.entries()].filter(([time,p])=>!conflicts.has(time)&&t-time>=min&&t-time<=max&&at(p.received_at)<=t).sort((a,b)=>b[0]-a[0])[0]?.[1];
 const previous=select(300000,420000),hour=select(3600000,4200000);
 if(!previous||!hour)return {market:null,reason:!previous?"PRIOR_5M_ANCHOR_MISSING":"HOUR_ANCHOR_MISSING"};
 return {reason:null,market:{observedAt:t,receivedAt:at(cur.received_at),previousObservedAt:at(previous.observed_at),previousReceivedAt:at(previous.received_at),sourceId:source,liquidityUsd:cur.liquidity_usd,volume5mUsd:cur.volume_5m_usd,buys5m:cur.buys_5m,sells5m:cur.sells_5m,buysPrev5m:previous.buys_5m,sellsPrev5m:previous.sells_5m,change5mPct:(cur.price_usd/previous.price_usd-1)*100,change1hPct:(cur.price_usd/hour.price_usd-1)*100}};
}
const empty=(now,status,reason)=>({schema_version:"a02.strategy-runtime-preview.v1",mode:"PAPER_ONLY",no_trade:true,scope:"LOCAL_CATALOG_MARKET_ONLY",generated_at:iso(now),status,reason,catalog_generated_at:null,candidate_count:null,market_qualified_count:null,top10:[],exit_checks:[],rejection_counts:{},paper_bookings:0});
export function buildStrategyPreview(catalog,state,now=Date.now()){
 if(!Number.isSafeInteger(now)||now<=0)throw Error("STRATEGY_CLOCK_INVALID");
 if(!catalog)return empty(now,"WAITING","LOCAL_CATALOG_MISSING");
 if(catalog.schema_version!=="1.0.0"||catalog.mode!=="PAPER_ONLY"||!Array.isArray(catalog.candidates)||catalog.candidates.length>100000||!fresh(catalog.generated_at,now,300000))return empty(now,"BLOCKED","LOCAL_CATALOG_STALE_OR_INVALID");
 const l=state?.ledger;
 if(state?.mode!=="PAPER_ONLY"||state.no_trade!==true||l?.mode!=="PAPER_ONLY"||!Number.isSafeInteger(l.cash_cents)||l.cash_cents<0||!Array.isArray(l.positions)||!Array.isArray(l.events))return empty(now,"WAITING","LOCAL_PAPER_LEDGER_UNAVAILABLE");
 const candidates=[],gaps={},seen=new Set();
 const inc=x=>gaps[x]=(gaps[x]??0)+1;
 for(const c of catalog.candidates){
  if(c?.chain_id!=="solana:mainnet-beta"){inc("CHAIN_NOT_SUPPORTED");continue;}
  if(!id(c.contract_address)||c.asset_id!==c.chain_id+":"+c.contract_address||seen.has(c.asset_id))return empty(now,"BLOCKED","LOCAL_CATALOG_IDENTITY_INVALID");
  seen.add(c.asset_id);
  const x=marketFor(c,now);
  if(x.reason){inc(x.reason);continue;}
  candidates.push({chain:c.chain_id,mint:c.contract_address,pool:c.current_market.pool_address,classification:null,market:x.market,risk:null,roundTrip:null});
 }
 const portfolio={cashCents:l.cash_cents,entriesLastHour:l.events.filter(e=>e.action==="BUY"&&at(e.simulated_at)<=now&&at(e.simulated_at)>now-3600000).length,openPositions:l.positions.map(p=>({chain:p.chain_id,mint:p.contract_address,pool:p.pool_address,openedAt:at(p.opened_at),entryCents:p.entry_cost_cents,quantityRaw:p.quantity_raw,peakNetReturnBps:p.peak_net_return_bps??0}))};
 const review=evaluateTopTen({now,inputKind:"OBSERVATION",candidates,portfolio});
 const inputs=new Map(candidates.map(c=>[JSON.stringify([c.chain,c.mint,c.pool]),c.market]));
 const ranked=review.top10.map(row=>({...row,observed_at:iso(inputs.get(JSON.stringify([row.chain,row.mint,row.pool])).observedAt)}));
 if(review.signals.length||review.paperBookings||review.exits.some(x=>x.actionable))throw Error("PREVIEW_AUTHORITY_VIOLATION");
 for(const row of review.excluded)for(const reason of row.reasons)inc(reason);
 return {...empty(now,"OBSERVATION_ONLY",null),catalog_generated_at:catalog.generated_at,candidate_count:catalog.candidates.length,market_window_count:candidates.length,market_qualified_count:review.rankedAssetCount,top10:ranked,exit_checks:review.exits,rejection_counts:gaps,limitations:["CLASSIFICATION_UNVERIFIED","NO_RISK_OR_EXECUTION_QUOTES","REQUEST_START_NOT_EXCHANGE_TIME","CURRENT_POOL_ONLY","SOLANA_ONLY"]};
}
export function inspectStrategyPreview(s,now=Date.now()){
 if(!s)return empty(now,"NOT_STARTED",null);
 if(s.schema_version!=="a02.strategy-runtime-preview.v1"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||s.paper_bookings!==0||!Array.isArray(s.top10)||s.top10.length>10||s.top10.some(x=>x.decision!=="WATCH"||!Number.isFinite(at(x.observed_at))||at(x.observed_at)>at(s.generated_at))||!Array.isArray(s.exit_checks)||s.exit_checks.some(x=>x.actionable!==false)||!["OBSERVATION_ONLY","WAITING","BLOCKED","ERROR","STOPPED"].includes(s.status)||!Number.isFinite(at(s.generated_at))||at(s.generated_at)>now)return empty(now,"BLOCKED","PREVIEW_INVALID");
 if(!fresh(s.generated_at,now,120000))return {...empty(now,"STALE","PREVIEW_STALE"),last_generated_at:s.generated_at};
 // A fresh worker timestamp must not keep an old market observation ranked.
 if(s.status==="OBSERVATION_ONLY"&&!fresh(s.catalog_generated_at,now,300000))return {...empty(now,"STALE","CATALOG_STALE"),last_generated_at:s.generated_at};
 const current=s.top10.filter(row=>fresh(row.observed_at,now,90000));
 if(current.length!==s.top10.length)return {...s,status:"STALE_MARKET_ROWS",reason:"RANKED_MARKET_OBSERVATIONS_EXPIRED",top10:current,market_qualified_count:null};
 return s;
}
export async function updateStrategyPreview(dataDir,now=Date.now()){
 let report;
 try{const [catalog,state]=await Promise.all([readJson(path.join(dataDir,"catalog","candidates.json"),null),readPaperState(dataDir)]);report=buildStrategyPreview(catalog,state,now);}
 catch{report=empty(now,"ERROR","LOCAL_STRATEGY_INPUT_OR_EVALUATION_FAILED");}
 await writeJsonAtomic(path.join(dataDir,"status","strategy-preview.json"),report);return report;
}
export async function readStrategyPreview(dataDir,now=Date.now()){
 try{return inspectStrategyPreview(await readJson(path.join(dataDir,"status","strategy-preview.json"),null),now);}
 catch{return empty(now,"ERROR","PREVIEW_READ_FAILED");}
}
