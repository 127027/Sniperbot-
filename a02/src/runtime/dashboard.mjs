import path from "node:path";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {readJsonl} from "../storage/index.mjs";
import {parseUtc,inspectClock} from "../core/index.mjs";
import {validateDotFeed,validateCandidate} from "../contracts/index.mjs";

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
 async #codeVersion(){
  const files=["src/core/index.mjs","src/runtime/index.mjs","src/runtime/dashboard.mjs","src/adapters/github-data-transport.mjs","src/contracts/index.mjs","config/defaults.json"];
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
  const feeds=[];
  for(const [dotId,pathName] of DOTS){
   const item=byPath.get(pathName);
   if(item.status!=="PRESENT"){feeds.push({dot_id:dotId,path:pathName,status:item.status});continue;}
   const feed=item.value,validation=validateDotFeed(feed);
   if(!validation.valid){feeds.push({dot_id:dotId,path:pathName,status:"INVALID",issues:validation.errors});continue;}
   let status="FRESH";
   if(inspectClock(feed.generated_at,nowMs,(this.config.max_future_clock_skew_seconds??60)*1000).status==="FUTURE")status="FUTURE_TIMESTAMP";
   else if(Date.parse(feed.expires_at)<=nowMs)status="STALE";
   else if(dotId==="dot-4"){
    const input=feed.input_hashes.find(x=>x.path===DATA_PATHS.holdings);
    if(!holdingsHash||!input||input.sha256!==holdingsHash)status="HOLDINGS_INPUT_MISMATCH";
   }
   feeds.push({dot_id:dotId,path:pathName,status,run_id:feed.run_id,cycle_id:feed.cycle_id,run_status:feed.run_status,
    feed_content_status:feed.feed_content_status,generated_at:feed.generated_at,expires_at:feed.expires_at});
  }
  let scorecard={status:scoreRead.status,generated_at:null,feed_checks:[]},rejected=[];
  if(scoreRead.status==="PRESENT"){
   const s=scoreRead.value;
   scorecard={status:"PRESENT",run_status:s.status??"UNKNOWN",generated_at:s.generated_at??null,feed_checks:Array.isArray(s.feed_checks)?s.feed_checks:[]};
   for(const check of scorecard.feed_checks)for(const issue of check.issues??[])rejected.push({dot_id:check.dot_id??"UNKNOWN",issue});
  }
  const [collectorStatus,engineStatus,journalEvents,branchHead,codeVersion]=await Promise.all([
   this.#localJson("status/collector.json"),
   this.#localJson("status/engine.json"),
   readJsonl(path.join(this.dataDir,"journal","discovery.jsonl")).catch(()=>[]),
   this.transport.getBranchHead().catch(()=>null),
   this.#codeVersion()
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
  const state={generated_at:now,mode:"PAPER_ONLY",system,portfolio,candidates:candidateState,feeds,scorecard,rejected_signals:rejected,journal,
   runtime:{collector:collectorStatus,engine:engineStatus}};
  this.cache=state;this.cacheAt=nowMs;
  return JSON.parse(JSON.stringify(state));
 }
}
