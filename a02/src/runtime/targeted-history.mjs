// Bounded local research observation cache. Collector is the only writer.
// Atomic per-asset files allow the polling pilot to read during collection.
// No additional provider requests, no risk or execution authorization.
import path from "node:path";
import {makeAssetId,hashAssetId} from "../core/index.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {readJson,writeJsonAtomic} from "../storage/index.mjs";
const providers=new Set(["dexscreener","geckoterminal"]);
const key=p=>JSON.stringify([p.source_id,p.pool_address,p.observed_at]);
const at=Date.parse;
const valid=(p,c,now)=>p&&validateMarketPoint(p).length===0&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&typeof p.pool_address==="string"&&p.pool_address.length>0&&providers.has(p.source_id)&&at(p.received_at)<=now;
const filepath=(dir,id)=>path.join(dir,"opportunities","targeted-history",hashAssetId(id)+".json");
export async function readTargetedHistory(dataDir,c,now){
 if(!c||makeAssetId(c.chain_id,c.contract_address)!==c.asset_id||!Number.isFinite(now))throw Error("TARGET_HISTORY_IDENTITY_INVALID");
 const f=await readJson(filepath(dataDir,c.asset_id),null);
 if(!f)return [];
 if(f.schema_version!=="a02.targeted-history.v1"||f.mode!=="PAPER_ONLY"||f.asset_id!==c.asset_id||!Array.isArray(f.points)||f.points.length>100||f.points.some(p=>!valid(p,c,now)))throw Error("TARGET_HISTORY_INVALID");
 return f.points;
}
export async function persistTargetedHistory(dataDir,evidence,targets,now){
 if(!Number.isFinite(now)||!Array.isArray(targets)||targets.length>10||evidence?.schema_version!=="a02.targeted-market-evidence.v1"||evidence.mode!=="PAPER_ONLY"||evidence.no_trade!==true||!Array.isArray(evidence.candidates)||evidence.candidates.length>10)throw Error("TARGET_HISTORY_INPUT_INVALID");
 const byId=new Map(targets.map(t=>[t.asset_id,t]));let stored=0,skipped=0;
 for(const c of evidence.candidates){
  const t=byId.get(c.asset_id);
  if(!t||t.chain_id!==c.chain_id||t.contract_address!==c.contract_address||t.pool_address!==c.pool_address||makeAssetId(c.chain_id,c.contract_address)!==c.asset_id||!Array.isArray(c.attempts)){skipped++;continue;}
  const points=c.attempts.filter(a=>a.status==="OBSERVED"&&a.provider_id===a.observation?.source_id&&a.request_url===a.observation?.source_url&&typeof a.request_url==="string"&&a.request_url.startsWith("https://")&&valid(a.observation,c,now)&&a.observation.pool_address===c.pool_address&&now-at(a.observation.observed_at)<=120000).map(a=>a.observation);
  if(!points.length)continue;
  const old=await readTargetedHistory(dataDir,c,now),m=new Map(old.map(p=>[key(p),p]));
  for(const p of points){if(m.has(key(p))){if(JSON.stringify(m.get(key(p)))!==JSON.stringify(p))skipped++;continue;}m.set(key(p),p);stored++;}
  const merged=[...m.values()].sort((a,b)=>at(a.observed_at)-at(b.observed_at)||a.source_id.localeCompare(b.source_id)||a.pool_address.localeCompare(b.pool_address)).slice(-100);
  await writeJsonAtomic(filepath(dataDir,c.asset_id),{schema_version:"a02.targeted-history.v1",mode:"PAPER_ONLY",asset_id:c.asset_id,points:merged});
 }
 return {stored,skipped};
}
