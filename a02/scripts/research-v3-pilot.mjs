// Explicitly selected by supervisor only after migration.
import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {workerLifecycle} from "../src/runtime/worker-lifecycle.mjs";
import {readJson,writeJsonAtomic} from "../src/storage/index.mjs";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
import {ParallelResearchCoordinator} from "../src/runtime/parallel-research-coordinator.mjs";
import {ParallelResearchRuntime,parallelStatusPath} from "../src/runtime/parallel-research-runtime.mjs";
import {prepareInitialResearchJob} from "../src/runtime/initial-evidence-recovery.mjs";
import {TargetedMarketRefresh} from "../src/adapters/targeted-market-refresh.mjs";
import {SourceRateLimiter} from "../src/adapters/source-rate-limiter.mjs";
import {readTargetedHistory} from "../src/runtime/targeted-history.mjs";
import {readPaperState,LocalPaperRuntime} from "../src/runtime/local-paper-runtime.mjs";
import {ROLES} from "../src/contracts/research-v3.mjs";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),dataDir=path.join(root,".a02-data"),cfg=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
const stage=cfg.runtime?.integration_stage;
if(cfg.mode!=="PAPER_ONLY"||!["SHADOW_ONLY","PAPER_LOCAL"].includes(stage)||cfg.runtime?.research_protocol!=="V3")throw Error("V3_NOT_SELECTED");
const gate=await readJson(path.join(dataDir,"coordination","v3-activation.json"),null);
if(gate?.schema_version!=="a02.v3-activation.v1"||gate.mode!=="PAPER_ONLY"||gate.no_trade!==true||gate.legacy_drained!==true||!Array.isArray(gate.roles)||gate.roles.length!==ROLES.length||!ROLES.every(role=>gate.roles.some(x=>x?.dot_id===role)))throw Error("V3_ACTIVATION_MISSING");
// Local cutover attestation is not a live proof; only create after task readback.
for(const role of ROLES){
 const p=(await readFile(path.join(root,"prompts",role+"-poll-v3-draft.md"),"utf8")).replace(/\r\n/g,"\n"),hash=createHash("sha256").update(p).digest("hex");
 if(gate.roles.find(x=>x.dot_id===role)?.prompt_sha256!==hash)throw Error("V3_PROMPT_HASH_MISMATCH");
}
const legacyNames=["research-poll-v2-state.json"];
if(stage==="PAPER_LOCAL")legacyNames.push("research-v2-state.json");
for(const name of legacyNames){
 const legacy=await readJson(path.join(dataDir,"coordination",name),undefined);
 if(legacy===undefined)continue;
 const terminal=["COMPLETE","FAILED","REJECTED","EXPIRED"].includes(legacy?.phase);
 const paperState=legacy?.schema_version==="a02.coordinator.v2"&&legacy.mode==="PAPER_ONLY"&&legacy.no_trade===true;
 if(!terminal||stage==="PAPER_LOCAL"&&!paperState)throw Error("V2_LOCAL_STATE_NOT_DRAINED");
}
if(stage==="PAPER_LOCAL"&&(!process.connected||typeof process.send!=="function"))throw Error("V3_PAPER_REQUIRES_SUPERVISOR");
const channels=Object.fromEntries(ROLES.map((role,i)=>[role,new ResearchGitHubTransportV2({role,prNumber:105+i,dispatchMode:"POLL",protocol:"V3",catalogCacheDir:path.join(dataDir,"cache","catalog-blobs")})]));
const limiter=new SourceRateLimiter({dataDir}),refresher=new TargetedMarketRefresh({rateLimiter:limiter,maxTargets:3});
if(stage==="SHADOW_ONLY")await new LocalPaperRuntime({dataDir,evidence:{}}).initialize();
const coordinator=new ParallelResearchCoordinator({dataDir,channels});
const runtime=new ParallelResearchRuntime({dataDir,coordinator,buildInitial:async()=>{
 const catalogFile=await channels["dot-1"].catalog(),holdingsFile=await channels["dot-1"].holdings(catalogFile.commit);
 const evidence=await readJson(path.join(dataDir,"opportunities","live-evidence.json"),null),state=await readPaperState(dataDir),positions=state?.ledger.positions??[],history=new Map();
 for(const c of (Array.isArray(evidence?.candidates)?evidence.candidates.slice(0,10):[])){try{history.set(c.asset_id,await readTargetedHistory(dataDir,c,Date.now()));}catch{}}
 return (await prepareInitialResearchJob({input:{catalogFile,holdingsFile,evidence,localTargetedHistory:history,localPaperAssetIds:positions.map(x=>x.asset_id),dispatchMode:"POLL"},localPositions:positions,loadScreen:()=>readJson(path.join(dataDir,"opportunities","screen.json"),null),refresher})).job;
}});
const stop=new AbortController(),beat=workerLifecycle(()=>stop.abort());
while(!stop.signal.aborted){
 try{beat("CHECKING");const s=await runtime.tick();beat(s.status);console.log(JSON.stringify({process:"parallel-v3",status:s.status,cycle_id:s.cycle_id,roles:s.roles.map(x=>({dot_id:x.dot_id,phase:x.phase,reason:x.reason}))}));}
 catch(e){const reason=typeof e?.message==="string"&&/^[A-Z0-9_:,.-]{1,120}$/.test(e.message)?e.message:"V3_RUNTIME_ERROR";beat("RETRY_CHECK",reason);await writeJsonAtomic(parallelStatusPath(dataDir),{schema_version:"a02.parallel-runtime.v3",mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_INTEGRATION_SHADOW",status:"RETRY_CHECK",reason,generated_at:new Date().toISOString(),roles:[],assets:[]}).catch(()=>{});}
 if(!stop.signal.aborted)await delay(10000,undefined,{signal:stop.signal}).catch(e=>{if(e.name!=="AbortError")throw e;});
}
