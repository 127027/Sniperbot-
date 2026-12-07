import path from "node:path";
import {normalizeChainId,normalizeContractAddress,parseUtc} from "../core/index.mjs";
import {appendJsonl,readJson,writeJsonAtomic} from "../storage/index.mjs";

const SCHEMA_VERSION="a02.market-coverage.v1";
const FRESH_SHORT_MS=90_000;
const FRESH_LONG_MS=300_000;
const STATUS_TTL_MS=600_000;
const MAX_CHAINS=48;
const MAX_PROVIDERS=16;
const MAX_VENUES=128;
const label=value=>typeof value==="string"&&/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)?value:null;
const identifier=(value,maxLength=128)=>typeof value==="string"&&value.length<=maxLength&&/^\S+$/.test(value);
const nonnegative=value=>Number.isSafeInteger(value)&&value>=0;
const coveragePath=dataDir=>path.join(dataDir,"status","market-coverage.json");

function timestamp(value){
 if(typeof value!=="string")return null;
 try{return parseUtc(value);}catch{return null;}
}
function clockValue(value){
 return value instanceof Date?value.getTime():typeof value==="string"?timestamp(value):value;
}
function observationAge(point,now){
 const observed=timestamp(point?.observed_at),received=timestamp(point?.received_at);
 return observed===null||received===null||observed>received||received>now?null:now-observed;
}
function asset(row){
 if(!identifier(row?.contract_address))return null;
 try{
  const chain=normalizeChainId(row.chain_id),contract=normalizeContractAddress(chain,row.contract_address);
  return {chain,contract,id:chain+":"+contract};
 }catch{return null;}
}
function exactPool(row,chain){
 const pool=row?.pool_address;
 return chain&&identifier(pool)?normalizeContractAddress(chain,pool):null;
}
function sameAsset(point,identity){
 const contract=point?.contract_address;
 return point?.chain_id===identity.chain&&typeof contract==="string"&&
  (identity.chain.startsWith("eip155:")?contract.toLowerCase():contract)===identity.contract;
}

function currentCatalogPoint(candidate,identity,now){
 let poolFound=false,mostRecentAge=null;
 function examine(point){
  if(!sameAsset(point,identity)||!identifier(point.pool_address)||!label(point.source_id))return;
  poolFound=true;
  const age=observationAge(point,now);
  if(age!==null&&(mostRecentAge===null||age<mostRecentAge))mostRecentAge=age;
 }
 examine(candidate.current_market);
 if(Array.isArray(candidate.market_history))for(const point of candidate.market_history)examine(point);
 return {chain:identity.chain,poolFound,mostRecentAge};
}

function catalogBucket(){
 return {known_assets:0,with_exact_pool:0,without_exact_pool:0,fresh_90s:0,fresh_300s:0,stale:0,missing_or_invalid_time:0};
}
function addCatalogAsset(summary,{poolFound,mostRecentAge}){
 summary.known_assets++;
 if(!poolFound){summary.without_exact_pool++;return;}
 summary.with_exact_pool++;
 if(mostRecentAge===null){summary.missing_or_invalid_time++;return;}
 if(mostRecentAge<=FRESH_SHORT_MS)summary.fresh_90s++;
 if(mostRecentAge<=FRESH_LONG_MS)summary.fresh_300s++;
 else summary.stale++;
}
function measureCatalog(candidates,now){
 const assets=new Map();
 let unusableRows=0;
 for(const candidate of candidates){
  const identity=asset(candidate);
  if(!identity||(candidate.asset_id!==undefined&&candidate.asset_id!==identity.id)){unusableRows++;continue;}
  const next=currentCatalogPoint(candidate,identity,now),previous=assets.get(identity.id);
  if(!previous||next.poolFound&&!previous.poolFound||
     next.mostRecentAge!==null&&(previous.mostRecentAge===null||next.mostRecentAge<previous.mostRecentAge)){
   assets.set(identity.id,next);
  }
 }
 const summary=catalogBucket(),chains=new Map();
 for(const entry of assets.values()){
  let chain=chains.get(entry.chain);
  if(!chain){chain={chain_id:entry.chain,...catalogBucket()};chains.set(entry.chain,chain);}
  addCatalogAsset(summary,entry);
  addCatalogAsset(chain,entry);
 }
 return {
  scope:"UNIQUE_ASSETS_KNOWN_TO_LOCAL_COLLECTOR",
  freshness_basis:"LATEST_CAUSAL_EXACT_POOL_OBSERVATION",
  freshness_windows_ms:[FRESH_SHORT_MS,FRESH_LONG_MS],
  freshness_windows_are_cumulative:true,
  ...summary,unusable_identity_rows:unusableRows,
  by_chain:[...chains.values()].sort((a,b)=>b.known_assets-a.known_assets||a.chain_id.localeCompare(b.chain_id)).slice(0,MAX_CHAINS),
  omitted_chain_groups:Math.max(0,chains.size-MAX_CHAINS)
 };
}

function observationBucket(){
 return {accepted:0,assets:new Set(),pools:new Set(),missing_pool:0,missing_dex:0,
  unusable_identity_rows:0,missing_provider:0,missing_or_invalid_time:0,ages:[]};
}
function addObservation(bucket,identity,pool,provider,dex,age){
 bucket.accepted++;
 if(identity)bucket.assets.add(identity.id);
 else bucket.unusable_identity_rows++;
 if(pool)bucket.pools.add(identity.chain+":"+pool);
 else bucket.missing_pool++;
 if(!dex)bucket.missing_dex++;
 if(!provider)bucket.missing_provider++;
 if(age===null)bucket.missing_or_invalid_time++;
 else bucket.ages.push(age);
}
function ageSummary(ages){
 ages.sort((a,b)=>a-b);
 const nearestRank=quantile=>ages[Math.ceil(ages.length*quantile)-1]??null;
 return {p50_ms:nearestRank(0.5),p95_ms:nearestRank(0.95),max_ms:ages.at(-1)??null,valid_count:ages.length};
}
function observationSummary({assets,pools,ages,...counts}){
 return {...counts,unique_assets:assets.size,unique_pools:pools.size,age:ageSummary(ages)};
}
function group(map,key,fields,add){
 let entry=map.get(key);
 if(!entry){entry={fields,bucket:observationBucket()};map.set(key,entry);}
 add(entry.bucket);
}
function limitGroups(groups,limit){
 return [...groups].sort(([keyA,a],[keyB,b])=>b.bucket.accepted-a.bucket.accepted||keyA.localeCompare(keyB))
  .slice(0,limit).map(([,entry])=>({...entry.fields,...observationSummary(entry.bucket)}));
}
function measureObservations(observations,now){
 const total=observationBucket(),chains=new Map(),providers=new Map(),venues=new Map();
 for(const point of observations){
  const identity=asset(point),chain=identity?.chain??null,pool=exactPool(point,chain);
  const provider=label(point?.provider_id??point?.source_id),dex=label(point?.dex_id),age=observationAge(point,now);
  const add=bucket=>addObservation(bucket,identity,pool,provider,dex,age);
  add(total);
  group(chains,JSON.stringify(chain),{chain_id:chain},add);
  group(providers,JSON.stringify(provider),{provider_id:provider},add);
  group(venues,JSON.stringify([chain,provider,dex]),{chain_id:chain,provider_id:provider,dex_id:dex},add);
 }
 return {
  scope:"ACCEPTED_LOCAL_COLLECTOR_DELIVERIES_THIS_SCAN",
  age_basis:"SINCE_RECORDED_OBSERVED_AT_AT_MEASUREMENT",
  dex_basis:"PROVIDER_REPORTED_DEX_ID",
  ...observationSummary(total),
  by_chain:limitGroups(chains,MAX_CHAINS),by_provider:limitGroups(providers,MAX_PROVIDERS),by_venue:limitGroups(venues,MAX_VENUES),
  omitted_chain_groups:Math.max(0,chains.size-MAX_CHAINS),
  omitted_provider_groups:Math.max(0,providers.size-MAX_PROVIDERS),
  omitted_venue_groups:Math.max(0,venues.size-MAX_VENUES)
 };
}

function measureProviderTracking(reports,startedAt,now){
 const trackingRows=[];
 for(const result of reports){
  const provider=label(result?.provider_id),tracking=result?.provider_report?.tracking??result?.tracking;
  if(!provider||!Array.isArray(tracking?.attempted))continue;
  const attempted=new Set();
  let invalidAttempts=false;
  for(const entry of tracking.attempted){
   const time=timestamp(entry?.attempted_at);
   if(identifier(entry?.asset_id,225)&&time!==null&&time>=startedAt&&time<=now)attempted.add(entry.asset_id);
   else invalidAttempts=true;
  }
  if(invalidAttempts&&!attempted.size)continue;
  const covered=Array.isArray(tracking.covered)?new Set(tracking.covered.filter(id=>attempted.has(id))):null;
  trackingRows.push({
   provider_id:provider,scope:"PROVIDER_REPORTED_ATTEMPTED_ASSETS_THIS_SCAN",
   attempted_assets:attempted.size,covered_attempted_assets:covered?.size??null,
   unmatched_attempted_assets:covered===null?null:attempted.size-covered.size,
   eligible_assets:nonnegative(tracking.eligible)?tracking.eligible:null,
   deferred_assets:nonnegative(tracking.deferred)?tracking.deferred:null
  });
 }
 return trackingRows.sort((a,b)=>a.provider_id.localeCompare(b.provider_id)).slice(0,MAX_PROVIDERS);
}

function envelope(status){
 return {schema_version:SCHEMA_VERSION,mode:"PAPER_ONLY",no_trade:true,global_market_coverage:"UNKNOWN",status};
}

export function buildMarketCoverage({now,scanStartedAt,catalogCandidates,acceptedObservations,providerReports=[]}){
 const measured=clockValue(now),started=clockValue(scanStartedAt);
 if(!nonnegative(measured)||!nonnegative(started)||started>measured)throw Error("MARKET_COVERAGE_INVALID_CLOCK");
 return {
  ...envelope("READY"),generated_at:new Date(measured).toISOString(),scan_started_at:new Date(started).toISOString(),
  catalog:measureCatalog(catalogCandidates,measured),observations:measureObservations(acceptedObservations,measured),
  provider_tracking:measureProviderTracking(providerReports,started,measured)
 };
}

function validReport(report){
 const started=timestamp(report?.scan_started_at),measured=timestamp(report?.generated_at);
 const bounded=(rows,max)=>Array.isArray(rows)&&rows.length<=max;
 return report?.schema_version===SCHEMA_VERSION&&report.mode==="PAPER_ONLY"&&report.no_trade===true&&
  report.global_market_coverage==="UNKNOWN"&&report.status==="READY"&&started!==null&&measured!==null&&started<=measured&&
  nonnegative(report.catalog?.known_assets)&&bounded(report.catalog?.by_chain,MAX_CHAINS)&&
  nonnegative(report.observations?.accepted)&&bounded(report.observations?.by_chain,MAX_CHAINS)&&
  bounded(report.observations.by_provider,MAX_PROVIDERS)&&bounded(report.observations.by_venue,MAX_VENUES)&&
  bounded(report.provider_tracking,MAX_PROVIDERS);
}

export async function persistMarketCoverage(dataDir,report){
 if(!validReport(report))throw Error("MARKET_COVERAGE_INVALID_REPORT");
 const day=new Date(timestamp(report.generated_at)).toISOString().slice(0,10);
 await appendJsonl(path.join(dataDir,"coverage",day+".jsonl"),report);
 await writeJsonAtomic(coveragePath(dataDir),report);
}

export async function readMarketCoverage(dataDir,now=Date.now()){
 let report;
 try{report=await readJson(coveragePath(dataDir),null);}
 catch{return envelope("UNAVAILABLE");}
 if(report===null)return envelope("MISSING");
 const measured=timestamp(report.generated_at),checkedAt=clockValue(now);
 if(!validReport(report)||!nonnegative(checkedAt)||measured>checkedAt)return envelope("INVALID");
 return checkedAt-measured>STATUS_TTL_MS?{...report,status:"STALE"}:report;
}
