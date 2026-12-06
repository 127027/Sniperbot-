import { createHash, randomUUID } from "node:crypto";

const UTC_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
const CHAIN_ID_RE = /^[a-z0-9][a-z0-9:_-]{1,95}$/i;
export const CAPABILITY_STATES = Object.freeze(["SUPPORTED","UNSUPPORTED","UNAVAILABLE","STALE","NOT_CONFIGURED"]);
export const CHAIN_HEALTH_STATES = Object.freeze(["AVAILABLE","DEGRADED","UNAVAILABLE"]);

export function normalizeChainId(value) {
  if (typeof value !== "string" || !CHAIN_ID_RE.test(value.trim())) throw new TypeError("Invalid chain_id");
  return value.trim().toLowerCase();
}
export function normalizeContractAddress(chainId,address) {
  const chain=normalizeChainId(chainId);
  if(typeof address!=="string"||!address.trim()) throw new TypeError("Invalid contract_address");
  const clean=address.trim();
  return chain.startsWith("eip155:")?clean.toLowerCase():clean;
}
export function makeAssetId(chainId,address) {
  const chain=normalizeChainId(chainId);
  return chain+":"+normalizeContractAddress(chain,address);
}
export function hashAssetId(assetId) { return createHash("sha256").update(String(assetId)).digest("hex"); }
export function assetShard(assetId) { return hashAssetId(assetId).slice(0,2); }

export function parseUtc(value,field="timestamp") {
  if(typeof value!=="string"||!UTC_RE.test(value)) throw new TypeError(field+" must be ISO-8601 UTC ending in Z");
  const ms=Date.parse(value);
  if(!Number.isFinite(ms)) throw new TypeError(field+" is invalid");
  return ms;
}
export function inspectClock(value,nowMs=Date.now(),maxFutureSkewMs=60000) {
  const skewMs=parseUtc(value)-nowMs;
  if(skewMs>maxFutureSkewMs)return {status:"FUTURE",skew_ms:skewMs};
  if(skewMs>0)return {status:"WITHIN_TOLERANCE",skew_ms:skewMs};
  return {status:"VALID",skew_ms:skewMs};
}
export function isFresh(value,nowMs,ttlMs) {
  const age=nowMs-parseUtc(value);
  return age>=0&&age<=ttlMs;
}
export function addMinutesUtc(value,minutes) {
  if(!Number.isFinite(minutes)||minutes<0)throw new TypeError("minutes must be non-negative");
  return new Date(parseUtc(value)+minutes*60000).toISOString();
}

export function evaluateTradeReadiness({chainHealth,capabilities,requiredCapabilities=[]}) {
  const reasons=[];
  if(!CHAIN_HEALTH_STATES.includes(chainHealth))reasons.push("CHAIN_HEALTH_UNKNOWN");
  else if(chainHealth!=="AVAILABLE")reasons.push("CHAIN_NOT_AVAILABLE");
  for(const name of requiredCapabilities){
    const state=capabilities?.[name]??"NOT_CONFIGURED";
    if(!CAPABILITY_STATES.includes(state))reasons.push("CAPABILITY_STATE_INVALID:"+name);
    else if(state!=="SUPPORTED")reasons.push("CAPABILITY_"+state+":"+name);
  }
  return {eligible:reasons.length===0,reasons};
}

export function createCandidate(input) {
  const chainId=normalizeChainId(input.chain_id);
  const address=normalizeContractAddress(chainId,input.contract_address);
  const first=input.first_discovered_at??input.observed_at;
  const last=input.last_seen_at??input.observed_at??first;
  parseUtc(first,"first_discovered_at");parseUtc(last,"last_seen_at");
  if(Date.parse(last)<Date.parse(first))throw new RangeError("last_seen_at precedes first_discovered_at");
  return {
    schema_version:"1.0.0",chain_id:chainId,contract_address:address,
    asset_id:makeAssetId(chainId,address),chain:input.chain??chainId,address,
    first_discovered_at:first,last_seen_at:last,
    identity_status:input.identity_status??"UNCONFIRMED",
    chain_health:input.chain_health??"UNAVAILABLE",
    capabilities:{...(input.capabilities??{})},
    lifecycle_status:input.lifecycle_status??"DISCOVERED",
    current_market:input.current_market??null,
    market_history:[...(input.market_history??[])],sources:[...(input.sources??[])]
  };
}
export function mergeCandidate(existing,incoming) {
  if(existing.asset_id!==incoming.asset_id)throw new Error("Cannot merge different asset identities");
  const history=new Map();
  for(const p of [...(existing.market_history??[]),...(incoming.market_history??[])]) {
    const key=JSON.stringify([p.source_id,p.pool_address??null,p.observed_at]);if(!history.has(key))history.set(key,p);
  }
  const last=Date.parse(existing.last_seen_at)>=Date.parse(incoming.last_seen_at)?existing.last_seen_at:incoming.last_seen_at;
  const current=existing.current_market&&(!incoming.current_market||Date.parse(existing.current_market.observed_at)>Date.parse(incoming.current_market.observed_at))?existing.current_market:incoming.current_market;
  return {...existing,...incoming,current_market:current,first_discovered_at:existing.first_discovered_at,last_seen_at:last,
    market_history:[...history.values()].sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at))};
}

export function normalizeHistory(points,asOf=null) {
  const cutoff=asOf===null?Infinity:parseUtc(asOf,"asOf");
  const valid=points.filter(p=>{const observed=parseUtc(p.observed_at);if(observed>cutoff)return false;if(asOf===null)return true;try{const received=parseUtc(p.received_at);return received>=observed&&received<=cutoff;}catch{return false;}}).slice().sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));
  const seen=new Set();return valid.filter(p=>{const k=p.source_id+"|"+p.observed_at;if(seen.has(k))return false;seen.add(k);return true;});
}
export function evaluateTrend(points,{minPoints=3,asOf=null}={}) {
  const history=normalizeHistory(points,asOf);
  if(history.length<minPoints)return {status:"INSUFFICIENT_HISTORY",point_count:history.length,required_points:minPoints};
  const first=history[0],last=history.at(-1),elapsed=Date.parse(last.observed_at)-Date.parse(first.observed_at);
  if(elapsed<=0)return {status:"INVALID_TIME_ORDER",point_count:history.length};
  return {status:"CALCULABLE",point_count:history.length,start_at:first.observed_at,end_at:last.observed_at,
    start_price_usd:first.price_usd,end_price_usd:last.price_usd,
    change_pct:Number((((last.price_usd/first.price_usd)-1)*100).toFixed(8)),elapsed_seconds:elapsed/1000};
}
export function findFirstThresholdEvent(points,{thresholdPercent=100,windowMinutes=120,asOf=null}={}) {
  const history=normalizeHistory(points,asOf);
  if(history.length<2)return {status:"INSUFFICIENT_HISTORY",point_count:history.length};
  const multiplier=1+thresholdPercent/100;
  for(let i=0;i<history.length-1;i++){
    const start=history[i],startMs=Date.parse(start.observed_at);
    for(let j=i+1;j<history.length;j++){
      const end=history[j],elapsed=Date.parse(end.observed_at)-startMs;
      if(elapsed>windowMinutes*60000)break;
      if(end.price_usd>=start.price_usd*multiplier)return {
        status:"THRESHOLD_REACHED",threshold_percent:thresholdPercent,window_minutes:windowMinutes,
        reference_start_at:start.observed_at,reference_start_price_usd:start.price_usd,
        threshold_reached_at:end.observed_at,threshold_price_usd:end.price_usd,
        elapsed_seconds:elapsed/1000,method:"EARLIEST_CHRONOLOGICAL_START_THAT_REACHES_THRESHOLD"
      };
    }
  }
  return {status:"NOT_REACHED",threshold_percent:thresholdPercent,window_minutes:windowMinutes,point_count:history.length};
}
export function calculateLeadSeconds(thresholdReachedAt,eventAt) { return (parseUtc(thresholdReachedAt)-parseUtc(eventAt))/1000; }

export function createPaperDecision(input) {
  if(input.mode!=="PAPER_ONLY")throw new Error("Only PAPER_ONLY decisions are permitted");
  if(!["BUY","SELL","NO_TRADE"].includes(input.decision))throw new TypeError("Invalid paper decision");
  parseUtc(input.decided_at,"decided_at");if(input.observed_at)parseUtc(input.observed_at,"observed_at");
  return Object.freeze({decision_id:input.decision_id??randomUUID(),mode:"PAPER_ONLY",decision:input.decision,
    chain_id:input.chain_id,contract_address:input.contract_address,...(input.observed_at?{observed_at:input.observed_at}:{}),
    decided_at:input.decided_at,reason_codes:[...(input.reason_codes??[])],input_hashes:[...(input.input_hashes??[])]});
}
