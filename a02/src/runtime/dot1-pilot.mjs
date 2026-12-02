// One-run durable pilot coordinator. No BUY/SELL execution, no Dot 2 yet.
import path from "node:path";
import {randomUUID} from "node:crypto";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {makeAssetId} from "../core/index.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {validateDot1Job,validateDot1Result,eventCommand} from "../contracts/dot1-job.mjs";
import {gitBlobSha} from "../adapters/dot1-github-transport.mjs";
import {catalogIdentity,legacyDot1Identity} from "../contracts/identity.mjs";
import {readVerifiedCatalogFile} from "../adapters/catalog-shards.mjs";
import {qualifiesForTargetedResearch} from "../core/research-capacity.mjs";
const TERMINAL=new Set(["ACCEPTED_SUCCESS","ACCEPTED_PARTIAL","ACCEPTED_FAILED","REJECTED","EXPIRED"]);
const at=x=>Date.parse(x);
const iso=x=>new Date(x).toISOString();
const validSha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const fail=code=>Object.assign(Error(code),{code});
const validPoint=(p,c,now)=>p&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&!validateMarketPoint(p).length&&typeof p.observed_at==="string"&&typeof p.received_at==="string"&&p.observed_at.endsWith("Z")&&p.received_at.endsWith("Z")&&at(p.received_at)<=now;
const pointKey=p=>JSON.stringify([p.source_id,p.pool_address,p.observed_at]);
export function buildDot1PilotJob({catalogFile,holdingsFile,evidence,nowMs=Date.now(),runId=randomUUID()}){
 if(!validSha(catalogFile?.commit)||!validSha(catalogFile?.blob)||holdingsFile?.commit!==catalogFile.commit||!validSha(holdingsFile?.blob)||gitBlobSha(holdingsFile.content)!==holdingsFile.blob)throw fail("PINNED_INPUT_INVALID");
 const catalog=readVerifiedCatalogFile(catalogFile),hold=JSON.parse(holdingsFile.content);
 if(catalog.mode!=="PAPER_ONLY"||catalog.schema_version!=="1.0.0"||!Array.isArray(catalog.candidates)||hold.mode!=="PAPER_ONLY"||hold.schema_version!=="1.0.0"||!Array.isArray(hold.positions))throw fail("CATALOG_OR_HOLDINGS_INVALID");
 if(!Number.isFinite(at(hold.generated_at))||nowMs-at(hold.generated_at)<0||nowMs-at(hold.generated_at)>300000)throw fail("HOLDINGS_STALE");
 if(evidence?.schema_version!=="a02.targeted-market-evidence.v1"||evidence.mode!=="PAPER_ONLY"||evidence.no_trade!==true||evidence.dispatch_status!=="NOT_DISPATCHED"||!["SUCCESS","PARTIAL"].includes(evidence.status)||!Array.isArray(evidence.candidates)||evidence.candidates.length>3||!Number.isFinite(at(evidence.generated_at))||nowMs-at(evidence.generated_at)<0||nowMs-at(evidence.generated_at)>120000)throw fail("FRESH_LOCAL_EVIDENCE_REQUIRED");
 const byId=new Map(catalog.candidates.map(c=>[c.asset_id,c]));
 if(byId.size!==catalog.candidates.length)throw fail("DUPLICATE_CATALOG_ASSETS");
 const candidates=[],seen=new Set(),provenance=[];
 for(const item of evidence.candidates){
  if(!item||seen.has(item.asset_id))throw fail("EVIDENCE_DUPLICATE_ASSET");
  seen.add(item.asset_id);
  const c=byId.get(item.asset_id);
  if(!c||makeAssetId(c.chain_id,c.contract_address)!==c.asset_id||item.chain_id!==c.chain_id||item.contract_address!==c.contract_address||!item.pool_address||!Array.isArray(item.attempts))continue;
  const quotes=item.attempts.filter(a=>a?.status==="OBSERVED"&&["dexscreener","geckoterminal"].includes(a.provider_id)&&a.observation?.source_id===a.provider_id&&a.observation.pool_address===item.pool_address&&validPoint(a.observation,c,nowMs)&&nowMs-at(a.observation.observed_at)>=0&&nowMs-at(a.observation.observed_at)<=120000&&a.observation.source_url===a.request_url&&qualifiesForTargetedResearch(a.observation.liquidity_usd)).map(a=>a.observation);
  const options=quotes.map(quote=>{
   // Preserve original same-provider/same-pool observations; do not combine
   // sources into one trend or pretend a local quote was an AI web retrieval.
   const points=[...(c.market_history??[]),quote].filter(p=>validPoint(p,c,nowMs)&&p.source_id===quote.source_id&&p.pool_address===quote.pool_address&&at(p.observed_at)<=at(quote.observed_at));
   const series=[...new Map(points.map(p=>[pointKey(p),p])).values()].sort((a,b)=>at(a.observed_at)-at(b.observed_at)).slice(-5);
   return {quote,series};
  }).sort((a,b)=>b.series.length-a.series.length||at(b.quote.observed_at)-at(a.quote.observed_at));
  if(!options.length)continue;
  const chosen=options[0];
  candidates.push({asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,identity_status:legacyDot1Identity(c.identity_status),market_history:chosen.series});
  provenance.push({asset_id:c.asset_id,catalog_identity_status:catalogIdentity(c.identity_status),selected_provider:chosen.quote.source_id,selected_pool:item.pool_address,fresh_provider_count:new Set(quotes.map(q=>q.source_id)).size,local_observation:chosen.quote});
 }
 if(!candidates.length)throw fail("NO_FRESH_MATCHED_CANDIDATES");
 const open=[];
 for(const p of hold.positions){
  if(!p||!["OPEN","CLOSED"].includes(p.status))throw fail("HOLDING_INVALID");
  if(p.status==="OPEN")open.push(makeAssetId(p.chain_id,p.contract_address));
 }
 const created=iso(nowMs);
 const job={schema_version:"a02.job.v1",mode:"PAPER_ONLY",purpose:"PILOT_ONLY",no_trade:true,dot_id:"dot-1",run_id:runId,cycle_id:created,created_at:created,expires_at:iso(nowMs+900000),catalog:{commit:catalogFile.commit,blob:catalogFile.blob,total_candidates:catalog.candidates.length},batch:{index:1,count:1},candidates,open_asset_ids:[...new Set(open)]};
 const validation=validateDot1Job(job);if(!validation.valid)throw fail("JOB_INVALID:"+validation.errors.join(","));
 return {job,provenance,local_evidence_generated_at:evidence.generated_at,holdings_blob:holdingsFile.blob};
}
export class Dot1PilotCoordinator{
 constructor({transport,dataDir,clock=()=>Date.now()}={}){
  if(!transport||typeof dataDir!=="string"||!dataDir)throw fail("COORDINATOR_CONFIGURATION_INVALID");
  this.transport=transport;this.dataDir=path.resolve(dataDir);this.clock=clock;
  this.statePath=path.join(this.dataDir,"coordination","dot1-pilot.json");
  this.lockPath=path.join(this.dataDir,"locks","dot1-pilot.lock");
 }
 async #save(s){await writeJsonAtomic(this.statePath,s);return s;}
 async #update(s,patch){return this.#save({...s,...patch,updated_at:iso(this.clock())});}
 async tick({next=false}={}){
  return withFileLock(this.lockPath,async()=>{
   let s=await readJson(this.statePath,null);
   if(s&&(s.schema_version!=="a02.dot1-coordinator.v1"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||!validateDot1Job(s.job).valid))throw fail("PILOT_STATE_INVALID");
   if(s&&TERMINAL.has(s.phase)){
    if(!next)return s;
    await writeJsonAtomic(path.join(this.dataDir,"coordination","archive",s.job.run_id+".json"),s);
    s=null;
   }
   if(!s){
    await this.transport.assertReady();
    const catalogFile=await this.transport.catalog(),holdingsFile=await this.transport.holdings(catalogFile.commit);
    const evidence=await readJson(path.join(this.dataDir,"opportunities","live-evidence.json"),null);
    const built=buildDot1PilotJob({catalogFile,holdingsFile,evidence,nowMs:this.clock()});
    s=await this.#save({schema_version:"a02.dot1-coordinator.v1",mode:"PAPER_ONLY",no_trade:true,phase:"PREPARED",...built,updated_at:iso(this.clock()),next_dot_status:"NOT_CONNECTED"});
   }
   const job=s.job,now=this.clock(),content=JSON.stringify(job,null,2)+"\n";
   if(now>at(job.expires_at))return this.#update(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
   if(now<at(job.created_at))throw fail("LOCAL_CLOCK_BEFORE_JOB");
   // Re-validate authorization on any potentially mutating step.
   if(s.phase==="PREPARED"){
    await this.transport.assertReady();
    const receipt=await this.transport.publishRequest(job.run_id,content);
    if(receipt.blob!==gitBlobSha(content)||receipt.content!==content||!validSha(receipt.commit))throw fail("REQUEST_RECEIPT_INVALID");
    s=await this.#update(s,{phase:"REQUEST_READY",input_commit:receipt.commit,input_blob:receipt.blob});
   }
   const body=eventCommand(job.run_id,s.input_commit,s.input_blob);
   if(s.phase==="REQUEST_READY"){
    await this.transport.assertReady();
    await this.transport.verifyRequest(job.run_id,s.input_commit,s.input_blob,content);
    if(this.clock()>at(job.expires_at))return this.#update(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
    // Initial dispatch only when there is no prior matching comment.
    const existing=await this.transport.findComment(body);
    if(existing)s=await this.#update(s,{phase:"WAITING",comment_id:existing.id});
    else{
     // Persist intent BEFORE POST: a crash/timeout may have sent the event.
     // Never automatically send again from POST_INTENT.
     s=await this.#update(s,{phase:"POST_INTENT"});
     if(this.clock()>at(job.expires_at))return this.#update(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
     const comment=await this.transport.postComment(body);
     s=await this.#update(s,{phase:"WAITING",comment_id:comment.id});
    }
   }
   if(s.phase==="POST_INTENT"){
    const existing=await this.transport.findComment(body);
    if(!existing)return this.#update(s,{reason:"POST_OUTCOME_UNCERTAIN_NO_REPOST"});
    s=await this.#update(s,{phase:"WAITING",comment_id:existing.id,reason:null});
   }
   if(s.phase==="WAITING"){
    const result=await this.transport.result(job.run_id);
    if(!result)return s;
    await this.transport.verifyRequest(job.run_id,s.input_commit,s.input_blob,content);
    await this.transport.verifyComment(s.comment_id,body);
    if(!validSha(result.blob)||gitBlobSha(result.content)!==result.blob)return this.#update(s,{phase:"REJECTED",reason:"RESULT_BLOB_INVALID"});
    let parsed;
    try{parsed=JSON.parse(result.content);}catch{return this.#update(s,{phase:"REJECTED",reason:"RESULT_JSON_INVALID"});}
    const v=validateDot1Result(job,parsed,{inputCommit:s.input_commit,inputBlob:s.input_blob,commentId:s.comment_id,now:this.clock()});
    if(!v.valid)return this.#update(s,{phase:"REJECTED",errors:v.errors,result_blob:result.blob,result_commit:result.commit});
    const leads=parsed.results.filter(x=>x.market_state==="EARLY_MOMENTUM").map(x=>({asset_id:x.asset_id,thesis:x.thesis,missing_fields:x.missing_fields}));
    return this.#update(s,{phase:"ACCEPTED_"+parsed.run_status,result_blob:result.blob,result_commit:result.commit,report:parsed.self_report,research_leads:leads,next_dot_status:"NOT_CONNECTED",trade_status:"BLOCKED_PILOT_ONLY"});
   }
   if(s.phase!=="POST_INTENT"&&!TERMINAL.has(s.phase))throw fail("PILOT_PHASE_INVALID");
   return s;
  });
 }
}
export const isPilotTerminal=phase=>TERMINAL.has(phase);
