import {makeAssetId} from "../core/index.mjs";
import {PROVIDER_CHAIN_MAPS} from "./chain-mapping.mjs";
export function selectTracking({candidates=[],providerId,exclude=new Set(),limit=0,chainMap={}}={}){
 const reverse=new Map();
 // Preserve first documented slug for aliases (e.g. ethereum vs eth).
 for(const [slug,id] of Object.entries({...PROVIDER_CHAIN_MAPS[providerId],...chainMap}))if(!reverse.has(id))reverse.set(id,slug);
 const available=[];
 for(const candidate of candidates){
  const rawChain=reverse.get(candidate.chain_id);
  if(!rawChain||typeof candidate.contract_address!=="string"||!candidate.contract_address.trim())continue;
  const id=makeAssetId(candidate.chain_id,candidate.contract_address);
  if(exclude.has(id))continue;
  const time=Date.parse(candidate.tracking?.[providerId]?.last_attempt_at??"");
  available.push({rawChain,chainId:candidate.chain_id,address:candidate.contract_address,asset_id:id,sort_at:Number.isFinite(time)?time:-Infinity});
 }
 available.sort((a,b)=>a.sort_at===b.sort_at?a.asset_id.localeCompare(b.asset_id):a.sort_at-b.sort_at);
 return{selected:available.slice(0,limit),deferred:Math.max(0,available.length-limit),eligible:available.length};
}
