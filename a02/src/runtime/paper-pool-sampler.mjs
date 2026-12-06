import path from "node:path";
import {readDexScreenerExactPools} from "../adapters/targeted-market-refresh.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {makeAssetId} from "../core/index.mjs";
import {opportunityPriority} from "../core/opportunity-priority.mjs";
import {appendJsonl,readJson,writeJsonAtomic} from "../storage/index.mjs";
import {readPoolLeads} from "./pool-event-inbox.mjs";

const SOLANA="solana:mainnet-beta";
const QUOTES=new Set(["So11111111111111111111111111111111111111112","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);
const LIMIT=24;
const SAMPLE_INTERVAL_MS=25_000;
const HISTORY_MS=75*60_000;
const MAX_POINTS=180;
const STICKY_MS=8*60_000;
const POOL_LEAD_MS=50*60_000;
const WATCH_MS=6*60_000;
const CURRENT_MS=90_000;
const at=Date.parse;
const iso=n=>new Date(n).toISOString();
const address=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const fresh=(value,now,max)=>Number.isFinite(at(value))&&at(value)<=now&&now-at(value)<=max;
const validTarget=t=>t?.chain_id===SOLANA&&address(t.contract_address)&&address(t.pool_address)&&t.pool_address!==t.contract_address&&t.asset_id===makeAssetId(SOLANA,t.contract_address);
const cacheFile=dir=>path.join(dir,"strategy","pool-samples.json");
const watchFile=dir=>path.join(dir,"strategy","pool-watch-targets.json");
const target=(mint,pool)=>({asset_id:makeAssetId(SOLANA,mint),chain_id:SOLANA,contract_address:mint,pool_address:pool});

function validPoint(point,t,now){
 const expected="https://api.dexscreener.com/tokens/v1/solana/";
 return point?.chain_id===SOLANA&&point.contract_address===t.contract_address&&point.pool_address===t.pool_address&&
  point.source_id==="dexscreener"&&point.data_quality?.observation_time_basis==="REQUEST_STARTED_AT"&&
  typeof point.source_url==="string"&&point.source_url.startsWith(expected)&&point.source_url.slice(expected.length).split(",").includes(t.contract_address)&&
  at(point.observed_at)<=at(point.received_at)&&at(point.received_at)<=now&&validateMarketPoint(point).length===0;
}

function distinctTargets(targets){
 const byAsset=new Map();
 for(const t of targets)if(!byAsset.has(t.asset_id))byAsset.set(t.asset_id,t);
 return [...byAsset.values()];
}

async function readCache(dir,now){
 const s=await readJson(cacheFile(dir),null);
 if(!s)return [];
 if(s.schema_version!=="a02.paper-pool-samples.v1"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||
   !fresh(s.generated_at,now,Number.MAX_SAFE_INTEGER)||!Array.isArray(s.entries)||s.entries.length>LIMIT||
   s.entries.some(t=>!validTarget(t)||!["PUMPSWAP","LOCAL_WATCH"].includes(t.origin)||
     !fresh(t.tracking_started_at,now,Number.MAX_SAFE_INTEGER)||!Array.isArray(t.points)||t.points.length>MAX_POINTS||
     t.points.some((p,i)=>!validPoint(p,t,now)||(i>0&&at(p.observed_at)<=at(t.points[i-1].observed_at))))||
   distinctTargets(s.entries).length!==s.entries.length)throw Error("PAPER_POOL_CACHE_INVALID");
 return s.entries;
}

/** Source for the local decision engine. Old samples never become current by being re-read. */
export async function readPaperPoolSamples(dir,now=Date.now()){
 const entries=await readCache(dir,now).catch(()=>[]);
 return entries.map(t=>{
  const sorted=t.points.filter(p=>fresh(p.observed_at,now,HISTORY_MS)).sort((a,b)=>at(a.observed_at)-at(b.observed_at));
  return {asset_id:t.asset_id,chain_id:t.chain_id,contract_address:t.contract_address,current_market:sorted.at(-1),market_history:sorted};
 }).filter(c=>fresh(c.current_market?.observed_at,now,CURRENT_MS))
  .sort((a,b)=>at(b.current_market.observed_at)-at(a.current_market.observed_at)||a.asset_id.localeCompare(b.asset_id));
}

/** Project a small watch list from local market data before waiting on GitHub publication. */
export async function writePaperPoolWatch(dir,candidates,now){
 const ranked=[];
 for(const c of candidates){
  const p=c.current_market;
  const t={asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,pool_address:p?.pool_address};
  if(!validTarget(t)||p.chain_id!==SOLANA||p.contract_address!==t.contract_address||
    !fresh(p.observed_at,now,120_000)||!fresh(p.received_at,now,120_000)||at(p.received_at)<at(p.observed_at)||
    !(p.liquidity_usd>=1_000)||!(p.volume_5m_usd>0))continue;
  ranked.push({...t,score:opportunityPriority(c,now,120).score,volume:p.volume_5m_usd,liquidity:p.liquidity_usd});
 }
 ranked.sort((a,b)=>b.score-a.score||b.volume-a.volume||b.liquidity-a.liquidity||a.asset_id.localeCompare(b.asset_id));
 const targets=distinctTargets(ranked).slice(0,LIMIT).map(({score,volume,liquidity,...t})=>t);
 await writeJsonAtomic(watchFile(dir),{schema_version:"a02.paper-pool-watch.v1",mode:"PAPER_ONLY",no_trade:true,generated_at:iso(now),targets});
 return targets.length;
}

async function readWatch(dir,now){
 const watch=await readJson(watchFile(dir),null);
 if(!watch||!fresh(watch.generated_at,now,WATCH_MS))return [];
 if(watch.schema_version!=="a02.paper-pool-watch.v1"||watch.mode!=="PAPER_ONLY"||watch.no_trade!==true||
  !Array.isArray(watch.targets)||watch.targets.length>LIMIT||watch.targets.some(t=>!validTarget(t)))throw Error("PAPER_POOL_WATCH_INVALID");
 return watch.targets.map(t=>({...t,origin:"LOCAL_WATCH"}));
}

async function readRecentPools(dir,now){
 const {leads}=await readPoolLeads(dir,now);
 return distinctTargets([...leads].reverse()
  .filter(e=>fresh(e.received_at,now,POOL_LEAD_MS)&&QUOTES.has(e.quote_mint)&&!QUOTES.has(e.base_mint))
  .map(e=>({...target(e.base_mint,e.pool_address),origin:"PUMPSWAP"})));
}

function selectTargets(pools,watch,previous,now){
 const poolByAsset=new Map(pools.map(t=>[t.asset_id,t]));
 const pinned=previous.filter(t=>fresh(t.tracking_started_at,now,STICKY_MS));
 const pinnedPools=pinned.filter(t=>t.origin==="PUMPSWAP"&&poolByAsset.get(t.asset_id)?.pool_address===t.pool_address).slice(0,14);
 const young=distinctTargets([...pinnedPools,...pools]);
 const pinnedWatch=pinned.filter(t=>t.origin==="LOCAL_WATCH"&&!poolByAsset.has(t.asset_id)).slice(0,4);
 const ranked=distinctTargets([...pinnedWatch,...watch.filter(t=>!poolByAsset.has(t.asset_id))]);
 const selectedYoung=young.slice(0,LIMIT-Math.min(6,ranked.length));
 return [...selectedYoung,...ranked.slice(0,LIMIT-selectedYoung.length)];
}

/** Bounded local-only observer. Only the strategy worker writes its queue and receipts. */
export function createPaperPoolSampler({dataDir,rateLimiter,clock=Date.now,fetchImpl=globalThis.fetch}){
 let next=0,last=null;
 return async function sample(){
  const started=clock();
  if(started<next)return last;
  next=started+SAMPLE_INTERVAL_MS;
  const gaps={};
  const [previous,pools,watch]=await Promise.all([
   readCache(dataDir,started).catch(()=>{gaps.CACHE_INVALID=1;return [];}),
   readRecentPools(dataDir,started).catch(()=>{gaps.POOL_LEADS_INVALID=1;return [];}),
   readWatch(dataDir,started).catch(()=>{gaps.WATCH_INVALID=1;return [];}),
  ]);
  const targets=selectTargets(pools,watch,previous,started);
  const old=new Map(previous.map(t=>[t.asset_id,t]));
  let observations=[];
  if(targets.length){
   try {
    const r=await readDexScreenerExactPools(targets,{fetchImpl,rateLimiter,clock});
    observations=r.points;
    Object.assign(gaps,r.misses);
   } catch(error){
    const reason=["RATE_LIMITED","TIMEOUT","UNAVAILABLE","INVALID_RESPONSE"].includes(error?.code)?error.code:"PAPER_POOL_REQUEST_FAILED";
    gaps[reason]=targets.length;
   }
  }
  const now=clock();
  let elapsed=0,repeat=0;
  const byAsset=new Map(observations.map(p=>[p.contract_address,p]));
  const entries=targets.map(t=>{
   const prior=old.get(t.asset_id);
   const same=prior?.pool_address===t.pool_address;
   const points=same?prior.points.filter(p=>fresh(p.observed_at,now,HISTORY_MS)):[];
   const point=byAsset.get(t.contract_address);
   if(point&&validPoint(point,t,now)){
    const latest=points.at(-1);
    if(!latest||at(point.observed_at)>at(latest.observed_at)){
     points.push(point);
     if(latest){elapsed+=at(point.observed_at)-at(latest.observed_at);repeat++;}
    }
   }
   return {asset_id:t.asset_id,chain_id:t.chain_id,contract_address:t.contract_address,pool_address:t.pool_address,origin:t.origin,
    tracking_started_at:same?prior.tracking_started_at:iso(started),points:points.slice(-MAX_POINTS)};
  });
  const generated_at=iso(now);
  const status={status:!targets.length?"IDLE":!observations.length?"UNAVAILABLE":observations.length===targets.length?"OBSERVED":"PARTIAL",
   generated_at,targets:targets.length,observed:observations.length,pumpswap_targets:entries.filter(t=>t.origin==="PUMPSWAP").length,
   deferred_pool_leads:Math.max(0,pools.length-entries.filter(t=>t.origin==="PUMPSWAP").length),repeat_observations:repeat,
   mean_repeat_gap_ms:repeat?Math.round(elapsed/repeat):null,gaps};
  try{
   if(targets.length)await appendJsonl(path.join(dataDir,"strategy","pool-observations",generated_at.slice(0,10)+".jsonl"),{
    schema_version:"a02.paper-pool-observations.v1",mode:"PAPER_ONLY",no_trade:true,...status,
    targets:entries.map(({points,...t})=>t),observations,
   });
   if(targets.length||previous.length)await writeJsonAtomic(cacheFile(dataDir),{
    schema_version:"a02.paper-pool-samples.v1",mode:"PAPER_ONLY",no_trade:true,generated_at,entries,
   });
   last=status;
  }catch{
   last={...status,status:"ERROR",gaps:{...gaps,PAPER_POOL_STORAGE_FAILED:1}};
  }
  return last;
 };
}
