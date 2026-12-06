import path from "node:path";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {readJsonl} from "../storage/index.mjs";
import {parseUtc,inspectClock} from "../core/index.mjs";
import {validateCandidate} from "../contracts/index.mjs";
import {inspectFeed,inspectScorecard} from "../contracts/feed-inspection.mjs";
import {inspectCoordinatorProgress} from "./coordinator-progress.mjs";
import {paperDashboard} from "./local-paper-runtime.mjs";
import {paperDecisionStatus} from "../core/paper-decision-report.mjs";

const DATA_PATHS={
 candidates:"catalog/candidates.json",
 holdings:"portfolio/holdings.json",
 dot1:"signals/dot-1.json",
 dot2:"signals/dot-2.json",
 dot3:"signals/dot-3.json",
 dot4:"signals/dot-4.json",
 scorecard:"reports/dot-5-scorecard.json"
};
const DOTS=[["dot-1",DATA_PATHS.dot1],["dot-2",DATA_PATHS.dot2],["dot-3",DATA_PATHS.dot3],["dot-4",DATA_PATHS.dot4]];
function isoNow(clock){const value=clock(),date=value instanceof Date?value:new Date(value);if(!Number.isFinite(date.getTime()))throw new TypeError("CLOCK_RETURNED_INVALID_DATE");return date.toISOString();}
function sha256(value){return createHash("sha256").update(value,"utf8").digest("hex");}

export async function readPaperStrategyStatus(dataDir, now=Date.now()){
 const unavailable=status=>({status,mode:"PAPER_ONLY",top10:[],receipts:[]});
 let report;
 try{report=JSON.parse(await readFile(path.join(dataDir,"status","strategy-paper.json"),"utf8"));}
 catch(error){return unavailable(error.code==="ENOENT"?"WAITING":"UNAVAILABLE");}
 const at=Date.parse(report?.generated_at),age=now-at;
 if(report?.schema!=="a02.local-strategy-status.v1"||report.mode!=="PAPER_ONLY"||report.no_trade!==true||report.integration_stage!=="PAPER_LOCAL"||
  !["MONITORING","CHECKED","PAPER_FILLS","ERROR","STOPPED"].includes(report.status)||!Number.isFinite(age)||age<0)return unavailable("UNAVAILABLE");
 if(age>120000&&report.status!=="STOPPED")return {...unavailable("STALE"),generated_at:report.generated_at};
 return {...report,top10:Array.isArray(report.top10)?report.top10.slice(0,10):[],receipts:Array.isArray(report.receipts)?report.receipts.slice(0,3):[]};
}

export class DashboardService{
 constructor({transport,dataDir,codeRoot=process.cwd(),config={},clock=()=>new Date(),cacheMs=10000}={}){
  if(!transport||typeof transport.readFile!=="function"||typeof transport.getBranchHead!=="function")throw new TypeError("GITHUB_TRANSPORT_REQUIRED");
  this.transport=transport;this.dataDir=path.resolve(dataDir);this.codeRoot=path.resolve(codeRoot);this.config=config;this.clock=clock;this.cacheMs=cacheMs;this.cache=null;this.cacheAt=0;
 }
 async #remote(pathName){
  try{
   const file=await this.transport.readFile(pathName);
   if(!file)return{status:"MISSING",path:pathName};
   try{return{status:"PRESENT",path:pathName,file,value:JSON.parse(file.content)};}
   catch{return{status:"INVALID_JSON",path:pathName};}
  }catch(error){return{status:"ERROR",path:pathName,error:error.message??"READ_FAILED"};}
 }
 async #localJson(relative){
  try{return JSON.parse(await readFile(path.join(this.dataDir,relative),"utf8"));}
  catch(error){if(error.code==="ENOENT")return null;return{local_read_error:error.message??"READ_FAILED"};}
 }
 async getLocalPaperState(){
  const [ledger,hourly]=await Promise.all([
   this.#localJson("portfolio/eur-paper-runtime.json"),
   this.#localJson("status/paper-hourly.json"),
  ]);
  return {
   local_paper:paperDashboard(ledger),
   paper_hourly:hourly?.schema_version==="a02.paper-hourly.v1"&&hourly.mode==="PAPER_ONLY"&&Array.isArray(hourly.rows)?hourly.rows.slice(-24).reverse():[],
  };
 }
 async getLocalResearchState(nowMs=Date.parse(isoNow(this.clock))){
  const [legacyResearchState,pollResearchState,coordinatorProgress]=await Promise.all([
   this.#localJson("coordination/research-v2-state.json"),
   this.#localJson("coordination/research-poll-v2-state.json"),
   this.#localJson("status/coordinator.json")
  ]);
  const researchState=pollResearchState??legacyResearchState;
  const roleIds=["dot-1","dot-2","dot-3","dot-4","dot-5"];
  const validResearch=researchState?.schema_version==="a02.coordinator.v2"&&researchState.mode==="PAPER_ONLY"&&researchState.no_trade===true&&researchState.trade_status==="BLOCKED_RESEARCH_PILOT"&&Array.isArray(researchState.completed)&&roleIds.includes(researchState.job?.dot_id)&&researchState.job?.cycle_id===researchState.cycle_id&&researchState.completed.length===roleIds.indexOf(researchState.job.dot_id)&&researchState.completed.every((x,i)=>x?.result_ref?.dot_id===roleIds[i]&&["SUCCESS","PARTIAL","FAILED"].includes(x.run_status));
  const counts=x=>Object.fromEntries(["input_count","processed_count","research_attempts","research_supported_assets","discovery_count"].map(k=>[k,Number.isSafeInteger(x?.[k])&&x[k]>=0?x[k]:null]));
  const expired=validResearch&&Number.isFinite(Date.parse(researchState.job.expires_at))&&Date.parse(researchState.job.expires_at)<nowMs&&!["COMPLETE","FAILED","EXPIRED","REJECTED"].includes(researchState.phase);
  const research=validResearch?{status:researchState.phase,dispatch_mode:researchState.job.dispatch_mode??"WORK",cycle_id:researchState.cycle_id,run_id:researchState.job.run_id,current_role:researchState.job.dot_id,updated_at:researchState.updated_at??null,expires_at:researchState.job.expires_at,expired,reason:researchState.reason??null,actionable:false,trade_status:"BLOCKED_RESEARCH_PILOT",candidate_count:researchState.job.candidates?.length??null,deferred_count:researchState.deferred_discoveries?.length??null,roles:roleIds.map(id=>{
   const receipt=researchState.completed.find(x=>x.result_ref.dot_id===id)??(researchState.phase==="COMPLETE"&&researchState.final_receipt?.result_ref?.dot_id===id?researchState.final_receipt:null);
   return receipt?{dot_id:id,status:"ACCEPTED",run_status:receipt.run_status,run_id:receipt.result_ref.run_id,report:counts(receipt.report)}:{dot_id:id,status:id===researchState.job.dot_id?(expired?"EXPIRED":researchState.phase):"NOT_REACHED",run_status:null,report:counts(null)};
  })}:{status:researchState?"INVALID":"NOT_STARTED",actionable:false,roles:roleIds.map(id=>({dot_id:id,status:"NOT_REACHED",report:counts(null)}))};
  return {research,coordinator_progress:inspectCoordinatorProgress(coordinatorProgress,nowMs),paper_decision:paperDecisionStatus(validResearch?researchState:researchState?{phase:"INVALID"}:null,nowMs)};
 }
 async #codeVersion(){
  const files=["src/core/index.mjs","src/runtime/index.mjs","src/runtime/dashboard.mjs","src/adapters/github-data-transport.mjs","src/contracts/index.mjs","config/defaults.json","src/runtime/strategy-preview.mjs","src/runtime/strategy-preview-process.mjs","src/runtime/local-paper-runtime.mjs","src/runtime/strategy-paper-process.mjs","src/runtime/local-strategy-runtime.mjs","src/runtime/strategy-paper-proof.mjs","research/strategy-2026/a02-top10/top10.mjs","research/strategy-2026/a02-top10/entry-signals.mjs","research/strategy-2026/a02-top10/exit-signals.mjs"];
  const hash=createHash("sha256");
  for(const name of files){
   hash.update(name+"\0");
   try{hash.update(await readFile(path.join(this.codeRoot,name),"utf8"));}
   catch{hash.update("MISSING\0");}
   hash.update("\0");
  }
  return hash.digest("hex");
 }
 async getState({force=false}={}){
  const nowMs=Date.parse(isoNow(this.clock));
  if(!force&&this.cache&&nowMs-this.cacheAt<this.cacheMs)return JSON.parse(JSON.stringify(this.cache));
  const now=new Date(nowMs).toISOString();
  const names=Object.values(DATA_PATHS);
  const remoteResults=await Promise.all(names.map(name=>this.#remote(name)));
  const byPath=new Map(remoteResults.map(r=>[r.path,r]));
  const candidateRead=byPath.get(DATA_PATHS.candidates),holdingsRead=byPath.get(DATA_PATHS.holdings),scoreRead=byPath.get(DATA_PATHS.scorecard);
  let candidateState={status:candidateRead.status,count:0,items:[]};
  if(candidateRead.status==="PRESENT"){
   const c=candidateRead.value;
   if(c?.schema_version==="1.0.0"&&c.mode==="PAPER_ONLY"&&Array.isArray(c.candidates)&&c.candidates.every(x=>validateCandidate(x).length===0)){
    candidateState={status:"PRESENT",count:c.candidates.length,generated_at:c.generated_at,items:c.candidates};
   }else candidateState={status:"INVALID",count:0,items:[]};
  }
  const maxHoldingsAge=this.config.runtime?.holdings_max_age_seconds??300;
  let portfolio={status:holdingsRead.status,generated_at:null,age_seconds:null,max_age_seconds:maxHoldingsAge,fresh:false,positions:[],position_count:0,open_positions:0,cash:"NOT_DEFINED",pnl:"NOT_DEFINED"};
  let holdingsHash=null;
  if(holdingsRead.status==="PRESENT"){
   const h=holdingsRead.value;
   try{
    const generated=parseUtc(h.generated_at,"holdings.generated_at");
    holdingsHash=sha256(holdingsRead.file.content);
    const age=(nowMs-generated)/1000;
    const valid=h.schema_version==="1.0.0"&&h.mode==="PAPER_ONLY"&&Array.isArray(h.positions);
    portfolio={status:valid?(age>=0&&age<=maxHoldingsAge?"FRESH":"STALE"):"INVALID",generated_at:h.generated_at,
     age_seconds:Number(age.toFixed(3)),max_age_seconds:maxHoldingsAge,fresh:valid&&age>=0&&age<=maxHoldingsAge,
     positions:valid?h.positions:[],position_count:valid?h.positions.length:0,
     open_positions:valid?h.positions.filter(p=>p.status==="OPEN").length:0,cash:"NOT_DEFINED",pnl:"NOT_DEFINED"};
   }catch{portfolio.status="INVALID";}
  }
  const feeds=DOTS.map(([dotId,pathName])=>{
   const item=byPath.get(pathName);
   if(item.status!=="PRESENT")return{dot_id:dotId,path:pathName,status:item.status,freshness_status:"UNKNOWN",publication_status:"UNKNOWN",actionable:false};
   return inspectFeed({dotId,path:pathName,file:item.file,nowMs,holdingsHash,holdingsGeneratedAt:portfolio.generated_at,maxHoldingsAgeSeconds:maxHoldingsAge});
  });
  const scorecard=scoreRead.status==="PRESENT"?inspectScorecard({file:scoreRead.file,feeds,nowMs}):{status:scoreRead.status,verification_status:"NOT_VERIFIED",actionable:false,generated_at:null,feed_checks:[],issues:[]};
  const rejected=[];
  for(const check of scorecard.feed_checks)for(const issue of check.issues??[])rejected.push({dot_id:check.dot_id,issue});
  for(const issue of scorecard.issues??[])rejected.push({dot_id:"dot-5",issue});
  const [collectorStatus,engineStatus,journalEvents,branchHead,codeVersion,pilotState,paperState,researchState]=await Promise.all([
   this.#localJson("status/collector.json"),
   this.#localJson("status/engine.json"),
   readJsonl(path.join(this.dataDir,"journal","discovery.jsonl")).catch(()=>[]),
   this.transport.getBranchHead().catch(()=>null),
   this.#codeVersion(),
   this.#localJson("coordination/dot1-pilot.json"),
   this.getLocalPaperState(),
   this.getLocalResearchState(nowMs)
  ]);
  const system={
   status:"RUNNING",mode:"PAPER_ONLY",code_version:codeVersion,data_branch:"r32-data",data_branch_head:branchHead,
   last_scan:collectorStatus?.generated_at??null,
   collector_status:collectorStatus?.status??"NOT_STARTED",
   engine_status:engineStatus?.status??"NOT_STARTED",
   dashboard_host:"127.0.0.1",dashboard_port:this.config.runtime?.dashboard_port??3030
  };
  const journal={event_count:journalEvents.length,unique_assets:new Set(journalEvents.map(e=>e.asset_id).filter(Boolean)).size,
   last_event_at:journalEvents.at(-1)?.observed_at??null};
  const pilot=pilotState?.schema_version==="a02.dot1-coordinator.v1"&&pilotState.mode==="PAPER_ONLY"&&pilotState.no_trade===true?{status:pilotState.phase,run_id:pilotState.job?.run_id??null,cycle_id:pilotState.job?.cycle_id??null,updated_at:pilotState.updated_at??null,expires_at:pilotState.job?.expires_at??null,expired:Number.isFinite(Date.parse(pilotState.job?.expires_at))&&Date.parse(pilotState.job.expires_at)<nowMs,processed_count:pilotState.report?.processed_count??null,external_verified_count:pilotState.report?.externally_verified_count??null,lead_count:pilotState.research_leads?.length??null,next_dot_status:"NOT_CONNECTED",actionable:false}: {status:pilotState?"INVALID":"NOT_STARTED",actionable:false};
  const processAge=x=>Number.isFinite(Date.parse(x?.generated_at))?Math.round((nowMs-Date.parse(x.generated_at))/1000):null;
  system.collector_snapshot_age_seconds=processAge(collectorStatus);
  system.engine_snapshot_age_seconds=processAge(engineStatus);
  const state={pilot,...researchState,...paperState,generated_at:now,mode:"PAPER_ONLY",system,portfolio,candidates:candidateState,feeds,scorecard,rejected_signals:rejected,journal,
   runtime:{collector:collectorStatus,engine:engineStatus}};
  this.cache=state;this.cacheAt=nowMs;
  return JSON.parse(JSON.stringify(state));
 }
}
