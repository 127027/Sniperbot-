// Full-catalog screening and bounded evidence packages. No trade authority.
// Source observations are point-in-time records, not independent safety attestations.
import {makeAssetId} from "./index.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {opportunityPriority} from "./opportunity-priority.mjs";
import {catalogIdentity,identityGaps} from "../contracts/identity.mjs";
import {qualifiesForTargetedResearch,PILOT_MIN_POOL_LIQUIDITY_USD} from "./research-capacity.mjs";
const known=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0;
const sourceOK=x=>typeof x==="string"&&x.trim().length>0;
const time=x=>typeof x==="string"&&x.endsWith("Z")&&Number.isFinite(Date.parse(x));
const key=p=>JSON.stringify([p.source_id,p.pool_address??null,p.observed_at]);
function usable(c,nowMs){
 const seen=new Set(),out=[];
 for(const p of c.market_history??[]){
  if(!p||validateMarketPoint(p).length||p.chain_id!==c.chain_id||p.contract_address!==c.contract_address||!time(p.observed_at)||!time(p.received_at)||Date.parse(p.received_at)>nowMs||!sourceOK(p.source_id)||seen.has(key(p)))continue;
  seen.add(key(p));out.push(p);
 }
 return out.sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at)||Date.parse(a.received_at)-Date.parse(b.received_at)||a.source_id.localeCompare(b.source_id));
}
function sourceSeries(history,pool,nowMs,freshMs){
 const groups=new Map();
 for(const p of history){
  if(p.pool_address!==pool)continue;
  if(!groups.has(p.source_id))groups.set(p.source_id,[]);
  groups.get(p.source_id).push(p);
 }
 return [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([source_id,points])=>{
  const last=points.at(-1),age=nowMs-Date.parse(last.observed_at);
  return {source_id,fresh:age>=0&&age<=freshMs,age_seconds:age/1000,points:points.slice(-5)};
 });
}
export function screenOpportunityCatalog(catalog,{nowMs=Date.now(),freshSeconds=300}={}){
 if(!catalog||catalog.mode!=="PAPER_ONLY"||!Array.isArray(catalog.candidates)||!Number.isFinite(nowMs)||!Number.isFinite(freshSeconds)||freshSeconds<=0)throw Error("SCREEN_INPUT_INVALID");
 const rows=[],seen=new Set(),chains={};
 for(const c of catalog.candidates){
  if(!c||typeof c.asset_id!=="string"||seen.has(c.asset_id)||makeAssetId(c.chain_id,c.contract_address)!==c.asset_id)throw Error("SCREEN_IDENTITY_INVALID");
  seen.add(c.asset_id);const p=usable(c,nowMs),last=p.at(-1),age=last?(nowMs-Date.parse(last.observed_at))/1000:null;
  const priority=opportunityPriority({...c,market_history:p},nowMs,freshSeconds);
  const fresh=last!==undefined&&age>=0&&age<=freshSeconds;
  const series=last?.pool_address?sourceSeries(p,last.pool_address,nowMs,freshSeconds*1000):[];
  const freshSources=series.filter(s=>s.fresh);
  const sameSeries=series.find(s=>s.source_id===last?.source_id)?.points??[];
  const gaps=[];
  if(!last)gaps.push("NO_USABLE_OBSERVATIONS");
  else{
   if(!fresh)gaps.push("MARKET_REFRESH_REQUIRED");
   if(!last.pool_address)gaps.push("POOL_UNKNOWN");
   if(sameSeries.length<3)gaps.push("INSUFFICIENT_COMPARABLE_HISTORY");
   if(!known(last.liquidity_usd)||last.liquidity_usd<=0)gaps.push("LIQUIDITY_UNKNOWN_OR_ZERO");
   if(!known(last.volume_5m_usd))gaps.push("VOLUME_UNKNOWN");
   if(!known(last.buys_5m)||!known(last.sells_5m))gaps.push("TRANSACTIONS_UNKNOWN");
   if(!known(last.unique_buyers_5m))gaps.push("UNIQUE_BUYERS_UNKNOWN");
  }
  gaps.push(...identityGaps(c.identity_status));
  if(known(last?.liquidity_usd)&&last.liquidity_usd>0&&!qualifiesForTargetedResearch(last.liquidity_usd))gaps.push("BELOW_PILOT_RESEARCH_LIQUIDITY");
  if(freshSources.length<2)gaps.push("SECOND_FRESH_SOURCE_MISSING");
  let lane="REFRESH_REQUIRED",score=0;
  if(fresh&&last.pool_address&&known(last.liquidity_usd)&&last.liquidity_usd>0){
   if(!qualifiesForTargetedResearch(last.liquidity_usd)){lane="THIN_POOL_WATCH";score=priority.score;}
   else if(priority.score>0){lane="DEMAND_LEAD";score=priority.score;}
   else if(sameSeries.length<3&&known(last.volume_5m_usd)&&last.volume_5m_usd>0&&known(last.buys_5m)&&known(last.sells_5m)&&last.buys_5m>last.sells_5m){
    // Early activity with too little history is an exploration lead, not a prediction.
    lane="EARLY_EXPLORATION";score=1;
   }else lane="ROTATION";
  }
  const row={asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,lane,score,reason:priority.reason,latest_observed_at:last?.observed_at??null,age_seconds:age,pool_address:last?.pool_address??null,liquidity_usd:last?.liquidity_usd??null,identity_status:catalogIdentity(c.identity_status),source_count:freshSources.length,source_ids:freshSources.map(s=>s.source_id),point_count:sameSeries.length,first_discovered_at:c.first_discovered_at??null,gaps,priority_source_id:priority.source_id??null,priority_features:Object.fromEntries(Object.entries(priority).filter(([k])=>k.endsWith("_percent")||k.endsWith("_zero_to_positive")))};
  rows.push(row);
  const chain=chains[c.chain_id]??={total:0,fresh:0,demand_leads:0,exploration_leads:0,refresh_required:0,thin_pool_watch:0};
  chain.total++;if(fresh)chain.fresh++;if(lane==="DEMAND_LEAD")chain.demand_leads++;if(lane==="EARLY_EXPLORATION")chain.exploration_leads++;if(lane==="REFRESH_REQUIRED")chain.refresh_required++;if(lane==="THIN_POOL_WATCH")chain.thin_pool_watch++;
 }
 const counts={total:rows.length,screened:rows.length,fresh:rows.filter(r=>r.age_seconds!==null&&r.age_seconds<=freshSeconds).length,demand_leads:rows.filter(r=>r.lane==="DEMAND_LEAD").length,exploration_leads:rows.filter(r=>r.lane==="EARLY_EXPLORATION").length,refresh_required:rows.filter(r=>r.lane==="REFRESH_REQUIRED").length,rotation:rows.filter(r=>r.lane==="ROTATION").length,thin_pool_watch:rows.filter(r=>r.lane==="THIN_POOL_WATCH").length,two_fresh_sources:rows.filter(r=>r.source_count>=2).length};
 return {schema_version:"a02.opportunity-screen.v1",mode:"PAPER_ONLY",no_trade:true,generated_at:new Date(nowMs).toISOString(),fresh_seconds:freshSeconds,pilot_min_pool_liquidity_usd:PILOT_MIN_POOL_LIQUIDITY_USD,coverage_scope:"AVAILABLE_CATALOG_ONLY",global_market_coverage:"UNKNOWN",counts,chains,rows};
}
// lastDispatched is supplied by the future durable coordinator. Merely previewing
// a batch is not recorded as analysis or dispatch. Reserve at least a third
// for rotation; prioritize never/least recently dispatched, then fresh leads.
export function selectOpportunityBatch(screen,{limit=12,lastDispatched={},excluded=[]}={}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>12||!Array.isArray(screen?.rows))throw Error("BATCH_LIMIT_INVALID");
 const exclude=new Set(excluded),eligible=screen.rows.filter(r=>!exclude.has(r.asset_id)&&!["REFRESH_REQUIRED","THIN_POOL_WATCH"].includes(r.lane));
 const when=r=>Number.isFinite(Date.parse(lastDispatched[r.asset_id]))?Date.parse(lastDispatched[r.asset_id]):-Infinity;
 const oldest=(a,b)=>when(a)===when(b)?a.asset_id.localeCompare(b.asset_id):when(a)-when(b);
 const lead=eligible.filter(r=>r.lane==="DEMAND_LEAD").sort((a,b)=>when(a)===when(b)?b.score-a.score||a.asset_id.localeCompare(b.asset_id):oldest(a,b)).slice(0,Math.floor(limit*2/3));
 const ids=new Set(lead.map(r=>r.asset_id));
 const exploration=eligible.filter(r=>!ids.has(r.asset_id)).sort((a,b)=>oldest(a,b)||b.score-a.score).slice(0,limit-lead.length);
 return {selected:[...lead,...exploration].map(r=>r.asset_id),priority_selected:lead.length,rotation_selected:exploration.length,eligible:eligible.length,deferred:eligible.length-lead.length-exploration.length,refresh_required:screen.rows.filter(r=>r.lane==="REFRESH_REQUIRED").length,thin_pool_watch:screen.rows.filter(r=>r.lane==="THIN_POOL_WATCH").length};
}
// Original observations, split by provider and exact pool. Distinct providers
// are NOT asserted to have independent underlying sources. No fabricated time,
// wallet metrics, sources or market points.
export function buildMarketEvidenceBatch(catalog,screen,selection){
 const nowMs=Date.parse(screen.generated_at),freshMs=screen.fresh_seconds*1000;
 const byId=new Map(catalog.candidates.map(c=>[c.asset_id,c])),rows=new Map(screen.rows.map(r=>[r.asset_id,r]));
 if(selection.selected.length>12||new Set(selection.selected).size!==selection.selected.length)throw Error("EVIDENCE_SELECTION_INVALID");
 const candidates=selection.selected.map(id=>{
  const c=byId.get(id),r=rows.get(id);if(!c||!r||["REFRESH_REQUIRED","THIN_POOL_WATCH"].includes(r.lane))throw Error("EVIDENCE_ASSET_INVALID");
  const history=usable(c,nowMs),last=history.at(-1);
  if(!last||last.observed_at!==r.latest_observed_at||last.pool_address!==r.pool_address||nowMs-Date.parse(last.observed_at)>freshMs)throw Error("EVIDENCE_STALE_OR_CHANGED");
  return {asset_id:id,chain_id:c.chain_id,contract_address:c.contract_address,identity_status:catalogIdentity(c.identity_status),screening_lane:r.lane,screening_score:r.score,screening_gaps:r.gaps,pool_address:r.pool_address,source_independence:"UNVERIFIED",source_series:sourceSeries(history,r.pool_address,nowMs,freshMs)};
 });
 return {schema_version:"a02.market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,generated_at:screen.generated_at,scope:"SELECTED_BATCH_ONLY",candidate_count:candidates.length,catalog_count:screen.counts.total,candidates};
}
