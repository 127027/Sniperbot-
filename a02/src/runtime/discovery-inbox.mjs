// Local-only bridge from verified research receipts to market observation.
// One immutable receipt per run; only the Collector owns catalog/index/history.
import path from "node:path";
import {readdir} from "node:fs/promises";
import {readJson,writeJsonAtomic} from "../storage/index.mjs";
import {createCandidate,makeAssetId,normalizeChainId,normalizeContractAddress} from "../core/index.mjs";
import {blobShaV2,jobPathV2,validateResearchResultV2} from "../contracts/research-v2.mjs";
import {jobPathV3,validateResearchResultV3} from "../contracts/research-v3.mjs";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sha=/^[0-9a-f]{40}$/;
const iso=x=>typeof x==="string"&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const inbox=d=>path.join(d,"research-discovery","inbox");
const receiptPath=(d,id)=>path.join(inbox(d),id+".json");
const ackPath=(d,id)=>path.join(d,"research-discovery","ingested",id+".json");
const canonical=c=>/^[a-z0-9][a-z0-9_-]*:[a-z0-9][a-z0-9_-]*$/.test(c)&&(!c.startsWith("eip155:")||/^eip155:[1-9][0-9]*$/.test(c));
const exact=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function verify(record,id){
 const {request_file:qf,result_file:rf,event_receipt,accepted_at}=record??{};
 if(record?.schema_version!=="a02.discovery-receipt.v1"||record.mode!=="PAPER_ONLY"||record.no_trade!==true||!uuid.test(id)||!iso(accepted_at))throw Error("DISCOVERY_RECEIPT_INVALID");
 for(const f of [qf,rf])if(!f||!sha.test(f.commit)||!sha.test(f.blob)||typeof f.content!=="string"||blobShaV2(f.content)!==f.blob)throw Error("DISCOVERY_RECEIPT_BYTES_INVALID");
 const q=JSON.parse(qf.content),r=JSON.parse(rf.content),v3=q.schema_version==="a02.research.job.v3",jobPath=v3?jobPathV3:jobPathV2,validate=v3?validateResearchResultV3:validateResearchResultV2;
 if(q.dispatch_mode!=="POLL"||!["dot-2","dot-3"].includes(q.dot_id)||q.run_id!==id||qf.path!==jobPath(q.dot_id,id,"request")||rf.path!==jobPath(q.dot_id,id,"result")||event_receipt?.input_commit!==qf.commit||event_receipt?.input_blob!==qf.blob||!validate(q,r,event_receipt,Date.parse(accepted_at),{requireCanonicalDiscovery:true}).valid||r.run_status==="FAILED"||!r.discoveries.length)throw Error("DISCOVERY_RECEIPT_BINDING_INVALID");
 return {q,r};
}
// Call only after coordinator's pinned bytes, ancestry and comment verification.
// Idempotent for a persisted accepted_at; never overwrite a conflicting receipt.
export async function persistDiscoveryReceipt(dataDir,{requestFile,resultFile,eventReceipt,acceptedAt}){
 const r=JSON.parse(resultFile.content);
 if(!r.discoveries.length)return false;
 const record={schema_version:"a02.discovery-receipt.v1",mode:"PAPER_ONLY",no_trade:true,request_file:requestFile,result_file:resultFile,event_receipt:eventReceipt,accepted_at:acceptedAt};
 verify(record,r.run_id);
 const file=receiptPath(dataDir,r.run_id),old=await readJson(file,null);
 if(old){if(!exact(old,record))throw Error("DISCOVERY_RECEIPT_CONFLICT");return false;}
 await writeJsonAtomic(file,record);return true;
}
// Collector imports new identities only. No price, risk pass or launch date is
// inferred from a Dot. Index persistence precedes the durable acknowledgement.
export async function ingestDiscoveryReceipts({dataDir,candidates,index,journal,now}){
 let names=[];try{names=await readdir(inbox(dataDir));}catch(e){if(e.code!=="ENOENT")throw e;}
 const report={receipts_ingested:0,new_candidates:0,already_known:0,invalid_receipts:0,errors:[]};
 for(const name of names.filter(n=>n.endsWith(".json")).sort()){
  const id=name.slice(0,-5);
  try{
   if(!uuid.test(id))throw Error("DISCOVERY_RECEIPT_FILENAME_INVALID");
   const record=await readJson(receiptPath(dataDir,id)),{q,r}=verify(record,id);
   if(Date.parse(record.accepted_at)>Date.parse(now))throw Error("DISCOVERY_RECEIPT_FROM_FUTURE");
   const ack=await readJson(ackPath(dataDir,id),null);
   if(ack){if(ack.result_blob!==record.result_file.blob||ack.run_id!==id||ack.schema_version!=="a02.discovery-ingested.v1")throw Error("DISCOVERY_ACK_CONFLICT");if(r.discoveries.every(d=>candidates.has(d.asset_id)))continue;}
   for(const d of r.discoveries){
    if(!canonical(d.chain_id)||normalizeChainId(d.chain_id)!==d.chain_id||normalizeContractAddress(d.chain_id,d.contract_address)!==d.contract_address||makeAssetId(d.chain_id,d.contract_address)!==d.asset_id)throw Error("DISCOVERY_IDENTITY_INVALID");
    if(candidates.has(d.asset_id)){report.already_known++;continue;}
    const stored=await index.get(d.chain_id,d.contract_address);
    if(stored){candidates.set(d.asset_id,stored);report.new_candidates++;continue;}
    const first=await journal.seedFirstDiscoveredAt(d.chain_id,d.contract_address,record.accepted_at);
    const provenance={dot_id:q.dot_id,run_id:id,cycle_id:q.cycle_id,result_commit:record.result_file.commit,result_blob:record.result_file.blob,accepted_at:record.accepted_at,reported_pool:d.pool_address};
    const c=createCandidate({chain_id:d.chain_id,contract_address:d.contract_address,first_discovered_at:first,last_seen_at:record.accepted_at,identity_status:"UNCONFIRMED",chain_health:"UNAVAILABLE",capabilities:{market_data:"UNAVAILABLE",token_info:"NOT_CONFIGURED",holders:"NOT_CONFIGURED"},lifecycle_status:"DISCOVERED",sources:[]});
    c.research_discovery=provenance;
    await journal.record({chain_id:d.chain_id,contract_address:d.contract_address,observed_at:record.accepted_at,source_id:q.dot_id,event_type:"RESEARCH_LEAD",details:{...provenance,not_market_observation:true}});
    await index.upsert(c);candidates.set(c.asset_id,c);report.new_candidates++;
   }
   if(!ack){await writeJsonAtomic(ackPath(dataDir,id),{schema_version:"a02.discovery-ingested.v1",run_id:id,result_blob:record.result_file.blob,ingested_at:now});report.receipts_ingested++;}
  }catch(e){report.invalid_receipts++;report.errors.push({run_id:id,reason:e?.code??e?.message??"DISCOVERY_INGEST_FAILED"});}
 }
 return report;
}
