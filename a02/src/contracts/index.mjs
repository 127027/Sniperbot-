import { parseUtc, makeAssetId } from "../core/index.mjs";
const DOTS=new Set(["dot-1","dot-2","dot-3","dot-4"]);
const RUNS=new Set(["SUCCESS","PARTIAL","FAILED"]);
const CONTENT=new Set(["POPULATED","EMPTY","INVALID"]);
const COMMON=new Set(["schema_version","run_id","cycle_id","dot_id","run_status","feed_content_status","generated_at","observed_at","expires_at","input_hashes","sources","risks","results","self_report"]);

export function validateDotFeed(feed){
  const errors=[];
  if(!feed||typeof feed!=="object"||Array.isArray(feed))return {valid:false,errors:["FEED_NOT_OBJECT"],unknown_fields:[]};
  for(const f of COMMON)if(!(f in feed)||feed[f]===undefined||feed[f]===null)errors.push("MISSING:"+f);
  if(feed.schema_version!=="1.0.0")errors.push("SCHEMA_VERSION_UNSUPPORTED");
  if(typeof feed.run_id!=="string"||feed.run_id.length<8)errors.push("RUN_ID_INVALID");
  if(!DOTS.has(feed.dot_id))errors.push("DOT_ID_INVALID");
  if(!RUNS.has(feed.run_status))errors.push("RUN_STATUS_INVALID");
  if(!CONTENT.has(feed.feed_content_status))errors.push("FEED_CONTENT_STATUS_INVALID");
  for(const f of ["cycle_id","generated_at","observed_at","expires_at"])try{parseUtc(feed[f],f);}catch{errors.push("TIMESTAMP_INVALID:"+f);}
  if(typeof feed.generated_at==="string"&&typeof feed.expires_at==="string"){
    const ttl=Date.parse(feed.expires_at)-Date.parse(feed.generated_at);
    if(ttl<=0||ttl>90*60000)errors.push("EXPIRY_OUTSIDE_90_MINUTE_WINDOW");
  }
  if(!Array.isArray(feed.input_hashes))errors.push("INPUT_HASHES_NOT_ARRAY");
  else for(const h of feed.input_hashes)if(!h||typeof h.path!=="string"||! /^[a-f0-9]{64}$/.test(h.sha256??""))errors.push("INPUT_HASH_INVALID");
  if(!Array.isArray(feed.sources))errors.push("SOURCES_NOT_ARRAY");
  if(!Array.isArray(feed.risks))errors.push("RISKS_NOT_ARRAY");
  if(!feed.results||typeof feed.results!=="object"||Array.isArray(feed.results))errors.push("RESULTS_NOT_OBJECT");
  if(!feed.self_report||typeof feed.self_report!=="object"||Array.isArray(feed.self_report))errors.push("SELF_REPORT_NOT_OBJECT");
  if(feed.feed_content_status==="EMPTY"&&feed.results&&Object.keys(feed.results).length&&!feed.results.empty)errors.push("EMPTY_FEED_HAS_RESULTS");
  return {valid:errors.length===0,errors,unknown_fields:Object.keys(feed).filter(k=>!COMMON.has(k))};
}
export function validateCandidate(c){
  const errors=[];
  if(!c||typeof c!=="object"||Array.isArray(c))return ["CANDIDATE_NOT_OBJECT"];
  for(const f of ["chain_id","contract_address","first_discovered_at","last_seen_at","market_history","sources"])if(!(f in c))errors.push("MISSING:"+f);
  try{if(c.asset_id!==makeAssetId(c.chain_id,c.contract_address))errors.push("ASSET_ID_MISMATCH");}catch{errors.push("IDENTITY_INVALID");}
  for(const f of ["first_discovered_at","last_seen_at"])try{parseUtc(c[f],f);}catch{errors.push("TIMESTAMP_INVALID:"+f);}
  if(!Array.isArray(c.market_history))errors.push("MARKET_HISTORY_NOT_ARRAY");
  else for(const p of c.market_history)if(p.chain_id!==c.chain_id||p.contract_address!==c.contract_address)errors.push("HISTORY_IDENTITY_MISMATCH");
  return errors;
}
