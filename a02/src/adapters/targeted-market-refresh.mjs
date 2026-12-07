// Bounded, read-only quote refresh. Same exact asset + pool on each provider.
// Distinct provider names are not proof of independent underlying data.
import {makeAssetId,normalizeContractAddress} from "../core/index.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {PROVIDER_CHAIN_MAPS,mapDexScreenerChain,mapGeckoTerminalChain} from "./chain-mapping.mjs";
import {requestJson,asNumber,asInteger} from "./provider-http.mjs";
import {geckoDexId,normalizeDexId} from "./pool-venue.mjs";
const providers=["dexscreener","geckoterminal"];
const safeAddress=x=>typeof x==="string"&&/^[A-Za-z0-9_:-]{1,256}$/.test(x);
const iso=clock=>new Date(clock()).toISOString();
const eq=(chain,a,b)=>typeof a==="string"&&typeof b==="string"&&normalizeContractAddress(chain,a)===normalizeContractAddress(chain,b);
const slug=(provider,chain)=>Object.keys(PROVIDER_CHAIN_MAPS[provider]).find(k=>PROVIDER_CHAIN_MAPS[provider][k]===chain);
const optional=(key,v)=>v===null||v===undefined?{}:{[key]:v};
function point(target,source,response,url,raw){
 const price=asNumber(raw.price),buys=asInteger(raw.buys),sells=asInteger(raw.sells);
 const result={chain_id:target.chain_id,contract_address:target.contract_address,pool_address:target.pool_address,source_id:source,source_url:url,observed_at:response.requested_at,received_at:response.received_at,price_usd:price,
 ...optional("dex_id",raw.dexId),...optional("liquidity_usd",asNumber(raw.liquidity)),...optional("volume_5m_usd",asNumber(raw.volume5)),...optional("volume_1h_usd",asNumber(raw.volume1h)),...optional("buys_5m",buys),...optional("sells_5m",sells),...optional("unique_buyers_5m",asInteger(raw.buyers)),...optional("unique_sellers_5m",asInteger(raw.sellers)),...(buys!==null&&sells!==null?{transactions_5m:buys+sells}:{}),data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}};
 if(validateMarketPoint(result).length)throw Object.assign(Error("QUOTE_FIELDS_INVALID"),{code:"INVALID_RESPONSE"});
 return result;
}
function uniqueMatch(rows,match){
 if(!Array.isArray(rows))throw Object.assign(Error("QUOTE_RESPONSE_INVALID"),{code:"INVALID_RESPONSE"});
 const found=rows.filter(match);
 if(found.length!==1)throw Object.assign(Error(found.length?"AMBIGUOUS_POOL_MATCH":"EXACT_POOL_NOT_FOUND"),{code:found.length?"CONFLICT":"NO_MATCH"});
 return found[0];
}
// For unresolved discoveries, select a reported pool deterministically only
// after exact chain/base-contract matching. This is not a safety verdict.
function pickPool(rows,match,address,liquidity,chain){
 if(!Array.isArray(rows))throw Object.assign(Error("QUOTE_RESPONSE_INVALID"),{code:"INVALID_RESPONSE"});
 const found=rows.filter(match).filter(x=>safeAddress(address(x))&&Number.isFinite(asNumber(liquidity(x)))&&asNumber(liquidity(x))>0);
 if(!found.length)throw Object.assign(Error("POOL_NOT_FOUND"),{code:"NO_MATCH"});
 found.sort((a,b)=>asNumber(liquidity(b))-asNumber(liquidity(a))||address(a).localeCompare(address(b)));
 const chosen=found[0],pool=address(chosen);
 if(found.filter(x=>eq(chain,address(x),pool)).length!==1)throw Object.assign(Error("AMBIGUOUS_POOL_MATCH"),{code:"CONFLICT"});
 return chosen;
}
function extractDex(target,response,url){
 const match=p=>mapDexScreenerChain(p?.chainId)===target.chain_id&&eq(target.chain_id,p?.baseToken?.address,target.contract_address);
 const x=target.pool_address===null?pickPool(response.data,match,p=>p?.pairAddress,p=>p?.liquidity?.usd,target.chain_id):uniqueMatch(response.data,p=>match(p)&&eq(target.chain_id,p?.pairAddress,target.pool_address));
 return point(target.pool_address===null?{...target,pool_address:normalizeContractAddress(target.chain_id,x.pairAddress)}:target,"dexscreener",response,url,{price:x.priceUsd,liquidity:x.liquidity?.usd,volume5:x.volume?.m5,volume1h:x.volume?.h1,buys:x.txns?.m5?.buys,sells:x.txns?.m5?.sells,dexId:normalizeDexId(x.dexId)});
}
const SOLANA="solana:mainnet-beta";
const solanaAddress=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);

/** Repeated exact-pool sampling uses one shared-quota request, even with many targets. */
export async function readDexScreenerExactPools(targets,{fetchImpl=globalThis.fetch,rateLimiter,clock=()=>new Date()}={}){
 if(!Array.isArray(targets)||targets.length>24||targets.some(t=>t?.chain_id!==SOLANA||!solanaAddress(t.contract_address)||
   !solanaAddress(t.pool_address)||t.pool_address===t.contract_address||t.asset_id!==makeAssetId(SOLANA,t.contract_address))||
   new Set(targets.map(t=>t.asset_id)).size!==targets.length)throw Error("PAPER_POOL_TARGETS_INVALID");
 if(!targets.length)return {points:[],misses:{}};
 const url="https://api.dexscreener.com/tokens/v1/solana/"+targets.map(t=>t.contract_address).join(",");
 const response=await requestJson({url,fetchImpl,rateLimiter,sourceId:"dexscreener:tokens",limitPerMinute:250,timeoutMs:10000,clock});
 if(!Array.isArray(response.data))throw Object.assign(Error("EXACT_POOL_BATCH_INVALID"),{code:"INVALID_RESPONSE"});
 const points=[],misses={};
 for(const target of targets){
  try{points.push(extractDex(target,response,url));}
  catch(error){const reason=error?.code??"INVALID_RESPONSE";misses[reason]=(misses[reason]??0)+1;}
 }
 return {points,misses};
}
function extractGecko(target,response,url){
 const included=new Map((Array.isArray(response.data?.included)?response.data.included:[]).map(x=>[x?.id,x]));
 const match=p=>{
  const network=p?.relationships?.network?.data?.id??String(p?.id??"").split("_")[0];
  const base=included.get(p?.relationships?.base_token?.data?.id)?.attributes?.address;
  return mapGeckoTerminalChain(network)===target.chain_id&&eq(target.chain_id,base,target.contract_address);
 };
 const x=target.pool_address===null?pickPool(response.data?.data,match,p=>p?.attributes?.address,p=>p?.attributes?.reserve_in_usd,target.chain_id):uniqueMatch(response.data?.data,p=>match(p)&&eq(target.chain_id,p?.attributes?.address,target.pool_address));
 const a=x.attributes,t=a.transactions?.m5;
 return point(target.pool_address===null?{...target,pool_address:normalizeContractAddress(target.chain_id,a.address)}:target,"geckoterminal",response,url,{price:a.base_token_price_usd,liquidity:a.reserve_in_usd,volume5:a.volume_usd?.m5,volume1h:a.volume_usd?.h1,buys:t?.buys,sells:t?.sells,buyers:t?.buyers,sellers:t?.sellers,dexId:geckoDexId(x.relationships)});
}
export class TargetedMarketRefresh{
 constructor({fetchImpl=globalThis.fetch,rateLimiter,clock=()=>new Date(),maxTargets=3}={}){
  if(!Number.isSafeInteger(maxTargets)||maxTargets<1||maxTargets>10)throw Error("REFRESH_LIMIT_INVALID");
  this.fetchImpl=fetchImpl;this.rateLimiter=rateLimiter;this.clock=clock;this.maxTargets=maxTargets;
 }
 async #one(target,provider){
  const network=slug(provider,target.chain_id),started_at=iso(this.clock);
  if(!network)return {provider_id:provider,status:"UNSUPPORTED_CHAIN",started_at,completed_at:iso(this.clock),request_url:null,observation:null,reason:"CHAIN_MAPPING_MISSING"};
  const addr=encodeURIComponent(target.contract_address);
  const dex=provider==="dexscreener";
  const request_url=dex?"https://api.dexscreener.com/tokens/v1/"+network+"/"+addr:"https://api.geckoterminal.com/api/v2/networks/"+network+"/tokens/"+addr+"/pools?include=base_token,quote_token,network,dex";
  try{
   const response=await requestJson({url:request_url,fetchImpl:this.fetchImpl,rateLimiter:this.rateLimiter,sourceId:dex?"dexscreener:tokens":"geckoterminal:public",limitPerMinute:dex?250:8,timeoutMs:dex?10000:12000,headers:dex?{}:{accept:"application/json;version=20230203"},clock:this.clock});
   const observation=dex?extractDex(target,response,request_url):extractGecko(target,response,request_url);
   return {provider_id:provider,status:"OBSERVED",started_at,completed_at:iso(this.clock),request_url,observation,reason:null,quota:response.quota};
  }catch(error){
   return {provider_id:provider,status:["RATE_LIMITED","TIMEOUT","NO_MATCH","CONFLICT","INVALID_RESPONSE"].includes(error?.code)?error.code:"UNAVAILABLE",started_at,completed_at:iso(this.clock),request_url,observation:null,reason:error?.code??"REQUEST_FAILED",quota:error?.quota??null};
  }
 }
 async refresh(targets){return this.#refresh(targets,false);}
 async resolveAndRefresh(targets){return this.#refresh(targets,true);}
 async #refresh(targets,allowUnresolved){
  if(!Array.isArray(targets)||targets.length>this.maxTargets)throw Error("REFRESH_TARGET_COUNT_INVALID");
  const seen=new Set();
  for(const t of targets){
   if(!t||!safeAddress(t.contract_address)||!(safeAddress(t.pool_address)||(allowUnresolved&&t.pool_address===null))||makeAssetId(t.chain_id,t.contract_address)!==t.asset_id||seen.has(t.asset_id))throw Error("REFRESH_TARGET_IDENTITY_INVALID");
   seen.add(t.asset_id);
  }
  const started_at=iso(this.clock),candidates=[];
  // Bounded total requests; same limiter buckets as the normal collector.
  // At most three assets (six provider requests) concurrently; shared rate limiter remains authoritative.
  for(let offset=0;offset<targets.length;offset+=3){
   const batch=await Promise.all(targets.slice(offset,offset+3).map(async t=>{
   let attempts=await Promise.all(providers.map(p=>this.#one(t,p)));
   let pool=t.pool_address;
   if(pool===null){
    const observed=attempts.filter(a=>a.status==="OBSERVED").sort((a,b)=>(b.observation.liquidity_usd??0)-(a.observation.liquidity_usd??0)||a.provider_id.localeCompare(b.provider_id));
    pool=observed[0]?.observation.pool_address??null;
    // Do not mix prices from different pools into one evidence series.
    attempts=attempts.map(a=>a.status==="OBSERVED"&&a.observation.pool_address!==pool?{...a,status:"ALTERNATE_POOL",alternate_pool_address:a.observation.pool_address,observation:null,reason:"DIFFERENT_PROVIDER_POOL"}:a);
   }
   return {asset_id:t.asset_id,chain_id:t.chain_id,contract_address:t.contract_address,pool_address:pool,source_independence:"UNVERIFIED",attempts};
   }));candidates.push(...batch);
  }
  const generated_at=iso(this.clock),now=Date.parse(generated_at);
  for(const c of candidates){
   c.fresh_provider_count=c.attempts.filter(a=>a.status==="OBSERVED"&&now-Date.parse(a.observation.observed_at)>=0&&now-Date.parse(a.observation.observed_at)<=120000&&Date.parse(a.observation.received_at)<=now).length;
   c.status=c.fresh_provider_count===2?"TWO_PROVIDERS":c.fresh_provider_count===1?"ONE_PROVIDER":"NO_FRESH_QUOTE";
  }
  return {schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,dispatch_status:"NOT_DISPATCHED",started_at,generated_at,status:!candidates.length?"EMPTY":candidates.every(c=>c.fresh_provider_count===2)?"SUCCESS":candidates.some(c=>c.fresh_provider_count>0)?"PARTIAL":"UNAVAILABLE",counts:{targets:candidates.length,provider_checks:candidates.length*2,fresh_quotes:candidates.reduce((n,c)=>n+c.fresh_provider_count,0),two_providers:candidates.filter(c=>c.fresh_provider_count===2).length,zero_providers:candidates.filter(c=>c.fresh_provider_count===0).length},candidates};
 }
}
