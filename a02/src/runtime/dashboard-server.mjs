import http from "node:http";
import {workerLifecycle} from "./worker-lifecycle.mjs";
import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {DashboardService,readPaperStrategyStatus} from "./dashboard.mjs";
import {readStrategyPreview} from "./strategy-preview.mjs";
import {readPoolEventStatus} from "./pool-event-inbox.mjs";
import {readParallelStatus} from "./parallel-research-runtime.mjs";
import {coinReviewStatusPath} from "./coin-review-coordinator.mjs";
import {readJson} from "../storage/index.mjs";
import {readMarketCoverage} from "./market-coverage.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,"../..");
const config=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
const html=await readFile(path.join(root,"dashboard/index.html"),"utf8");
const service=new DashboardService({
 transport:new GitHubDataTransport({catalogCacheDir:path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data","cache","catalog-blobs")}),
 dataDir:path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data"),
 codeRoot:root,config
});
let stateInFlight=null;
const dataDir=path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
const researchProtocol=config.runtime?.research_protocol??"V2";
const server=http.createServer(async(req,res)=>{
 res.setHeader("X-Content-Type-Options","nosniff");
 res.setHeader("Cache-Control","no-store");
 if(req.method!=="GET"){res.writeHead(405,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"METHOD_NOT_ALLOWED"}));return;}
 if(req.url==="/"||req.url==="/index.html"){res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(html);return;}
 if(req.url==="/api/supervisor"){
  let body;try{body=JSON.parse(await readFile(path.join(dataDir,"status","supervisor.json"),"utf8"));const age=Date.now()-Date.parse(body.generated_at);if(body.schema_version!=="a02.supervisor.v1"||body.mode!=="PAPER_ONLY"||!Number.isFinite(age)||age<0||age>30000)body={status:"STALE",workers:[]};}catch{body={status:"UNAVAILABLE",workers:[]};}
  res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(body));return;
 }
 if(req.url==="/api/coin-review"){
  let body={mode:"PAPER_ONLY",no_trade:true,execution:"ADVISORY_ONLY",status:"NOT_ACTIVATED",dots:[]};
  if(researchProtocol==="COIN_REVIEW_V1"){
   try{
    const x=await readJson(coinReviewStatusPath(dataDir),null);
    const age=Date.now()-Date.parse(x?.generated_at);
    if(x?.schema_version==="a02.coin-review-status.v1"&&x.mode==="PAPER_ONLY"&&x.no_trade===true&&
       Array.isArray(x.dots)&&x.dots.length<=5&&Number.isFinite(age)&&age>=0&&age<=180000)body=x;
    else body.status=x?"STALE_OR_INVALID":"NOT_STARTED";
   }catch{body.status="UNAVAILABLE";}
  }
  res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(body));return;
 }
 if(req.url==="/api/strategy"){
  const paper=config.runtime?.integration_stage==="PAPER_LOCAL";
  const [strategy,poolEvents,parallel,paperState,{research,coordinator_progress},marketCoverage]=await Promise.all([
   paper?readPaperStrategyStatus(dataDir):readStrategyPreview(dataDir),
   readPoolEventStatus(dataDir),
   readParallelStatus(dataDir,researchProtocol),
   service.getLocalPaperState(),
   service.getLocalResearchState(),
   readMarketCoverage(dataDir),
  ]);
  const body={...strategy,...paperState,research,coordinator_progress,research_protocol:researchProtocol,strategy_mode:paper?"PAPER_LOCAL":"SHADOW_ONLY",pool_events:poolEvents,parallel_research:parallel,market_coverage:marketCoverage};
  res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(body));return;
 }
 if(req.url==="/api/diag"||req.url==="/api/state"){
  try{
   const state=await (stateInFlight??=service.getState({force:req.url==="/api/diag"}).finally(()=>{stateInFlight=null;}));
   const body=req.url==="/api/diag"?state.system:state;
   res.writeHead(200,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify(body));
  }catch(error){res.writeHead(503,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify({status:"UNAVAILABLE",error:error.message??"DASHBOARD_READ_FAILED"}));}
  return;
 }
 res.writeHead(404,{"Content-Type":"application/json; charset=utf-8"});res.end(JSON.stringify({error:"NOT_FOUND"}));
});
const host="127.0.0.1",port=config.runtime?.dashboard_port??3030;
const beat=workerLifecycle(()=>server.close(()=>process.exit(0)));
server.listen(port,host,()=>{beat("RUNNING");console.log(JSON.stringify({process:"dashboard",status:"RUNNING",url:"http://"+host+":"+port,mode:"PAPER_ONLY"}));});
const heartbeat=setInterval(()=>beat("RUNNING"),15000);heartbeat.unref();
server.on("error",error=>{console.error(JSON.stringify({process:"dashboard",status:"ERROR",code:error.code??"DASHBOARD_ERROR",message:error.message}));process.exitCode=1;});

