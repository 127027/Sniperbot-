// One bounded just-in-time recovery read. Never refresh a timestamp on old
// evidence, bypass pinned catalog/holdings validation, or publish a request.
import {readVerifiedCatalogFile} from "../adapters/catalog-shards.mjs";
import {makeAssetId} from "../core/index.mjs";
import {selectResearchRefreshBatch} from "../core/research-focus.mjs";
import {buildInitialResearchJobV2} from "./research-input-v2.mjs";
const recoverable=new Set(["LOCAL_EVIDENCE_STALE_OR_INVALID","NO_FRESH_MATCHED_CANDIDATES"]);
export function selectInitialRecoveryTargets({catalogFile,screen,localPositions=[],nowMs,limit=3}){
 if(!Number.isFinite(nowMs)||!Number.isInteger(limit)||limit<1||limit>3||!Array.isArray(localPositions))throw Error("RECOVERY_INPUT_INVALID");
 const catalog=readVerifiedCatalogFile(catalogFile),known=new Map(catalog.candidates.map(c=>[c.asset_id,c]));
 if(known.size!==catalog.candidates.length)throw Error("DUPLICATE_CATALOG_ASSETS");
 const targets=[],seen=new Set();
 const add=x=>{const c=known.get(x?.asset_id);if(targets.length>=limit||!c||seen.has(x.asset_id)||c.chain_id!==x.chain_id||c.contract_address!==x.contract_address||typeof x.pool_address!=="string"||!x.pool_address)return;try{if(makeAssetId(x.chain_id,x.contract_address)!==x.asset_id)return;}catch{return;}
  seen.add(x.asset_id);targets.push({asset_id:x.asset_id,chain_id:x.chain_id,contract_address:x.contract_address,pool_address:x.pool_address});
 };
 for(const p of localPositions)add(p);
 const age=nowMs-Date.parse(screen?.generated_at);
 if(screen?.schema_version==="a02.opportunity-screen.v1"&&screen.mode==="PAPER_ONLY"&&screen.no_trade===true&&Array.isArray(screen.rows)&&Number.isFinite(age)&&age>=0&&age<=300000&&targets.length<limit){
  const selection=selectResearchRefreshBatch(screen,{limit:limit-targets.length,excluded:screen.rows.filter(x=>!known.has(x.asset_id)||seen.has(x.asset_id)).map(x=>x.asset_id),nowMs});
  const byId=new Map(screen.rows.map(x=>[x.asset_id,x]));
  for(const id of selection.selected)add(byId.get(id));
 }
 return targets;
}
export async function prepareInitialResearchJob({input,localPositions=[],loadScreen,refresher,clock=Date.now,onStage=async()=>{}}){
 try{return buildInitialResearchJobV2({...input,nowMs:clock()});}
 catch(e){if(!recoverable.has(e?.message)||!refresher||typeof loadScreen!=="function")throw e;
  await onStage("REFRESH_INITIAL_EVIDENCE");
  const targets=selectInitialRecoveryTargets({catalogFile:input.catalogFile,screen:await loadScreen(),localPositions,nowMs:clock(),limit:3});
  if(!targets.length)throw Error("NO_PINNED_RECOVERY_TARGETS");
  const evidence=await refresher.refresh(targets);
  await onStage("VALIDATE_REFRESHED_DOT1_INPUT");
  const selected=new Set(targets.map(x=>x.asset_id));
  if(!Array.isArray(evidence?.candidates)||evidence.candidates.some(x=>!selected.has(x.asset_id)))throw Error("RECOVERY_RESULT_IDENTITY_INVALID");
  // Same builder rechecks original immutable inputs and real provider timestamps.
  return buildInitialResearchJobV2({...input,evidence,nowMs:clock()});
 }
}
