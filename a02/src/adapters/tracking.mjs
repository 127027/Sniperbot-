import {makeAssetId} from "../core/index.mjs";
import {opportunityPriority} from "../core/opportunity-priority.mjs";
import {PROVIDER_CHAIN_MAPS} from "./chain-mapping.mjs";
export function selectTracking({candidates=[],providerId,exclude=new Set(),limit=0,chainMap={},nowMs=Date.now()}={}){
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
  available.push({rawChain,chainId:candidate.chain_id,address:candidate.contract_address,asset_id:id,sort_at:Number.isFinite(time)?time:-Infinity,priority:opportunityPriority(candidate,nowMs)});
 }
 available.sort((a,b)=>a.sort_at===b.sort_at?a.asset_id.localeCompare(b.asset_id):a.sort_at-b.sort_at);
 // At least half the slots remain oldest-first; no permanent starvation
 // from repeatedly prioritizing already active assets. A 1-slot budget rotates.
 const count=Math.max(0,Math.min(available.length,Math.floor(limit)));
 const prioritySlots=Math.floor(count/2);
 const priority=available.filter(x=>x.priority.score>0).sort((a,b)=>b.priority.score-a.priority.score||a.sort_at-b.sort_at||a.asset_id.localeCompare(b.asset_id)).slice(0,prioritySlots);
 const used=new Set(priority.map(x=>x.asset_id));
 const selected=[...priority,...available.filter(x=>!used.has(x.asset_id)).slice(0,count-priority.length)];
 return {selected,deferred:available.length-selected.length,eligible:available.length,priority_selected:priority.length,rotation_selected:selected.length-priority.length};
}
