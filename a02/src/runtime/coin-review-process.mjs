import path from "node:path";
import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {ResearchGitHubTransportV2} from "../adapters/research-github-v2.mjs";
import {ROLES} from "../contracts/research-v2.mjs";
import {CoinReviewCoordinator,coinReviewStatusPath} from "./coin-review-coordinator.mjs";
import {readLaptopPaperCoinReview} from "./paper-coin-review-source.mjs";
import {writeJsonAtomic} from "../storage/index.mjs";
import {LocalPaperRuntime} from "./local-paper-runtime.mjs";
import {workerLifecycle} from "./worker-lifecycle.mjs";

const cfg=JSON.parse(await readFile("config/defaults.json","utf8"));
if(cfg.mode!=="PAPER_ONLY"||cfg.runtime?.research_protocol!=="COIN_REVIEW_V1"||
   cfg.runtime?.integration_stage!=="SHADOW_ONLY"||!process.connected||
   cfg.runtime?.coin_review_dispatch_approved!==true)throw Error("COIN_REVIEW_NOT_SELECTED");
const dir=path.resolve(cfg.runtime.data_directory??".a02-data");
await new LocalPaperRuntime({dataDir:dir,evidence:{}}).initialize();
const channels=Object.fromEntries(ROLES.map((role,i)=>[role,new ResearchGitHubTransportV2({
  role,prNumber:105+i,protocol:"COIN_REVIEW_V1",dispatchMode:"POLL"
})]));
const runtime=new CoinReviewCoordinator({dataDir:dir,channels,readPlan:opts=>readLaptopPaperCoinReview(dir,opts)});
const stop=new AbortController(),beat=workerLifecycle(()=>stop.abort());
while(!stop.signal.aborted){
 try{beat("CHECKING");const report=await runtime.tick();beat(report.status);}
 catch(error){
  const reason=typeof error?.message==="string"&&/^[A-Z0-9_:.]{1,120}$/.test(error.message)?error.message:"COIN_REVIEW_INTERNAL_ERROR";
  beat("RETRY_CHECK",reason);
  await writeJsonAtomic(coinReviewStatusPath(dir),{schema_version:"a02.coin-review-status.v1",mode:"PAPER_ONLY",no_trade:true,
   execution:"ADVISORY_ONLY",status:"RETRY_CHECK",reason,cycle_id:null,generated_at:new Date().toISOString(),dots:[]}).catch(()=>{});
 }
 if(!stop.signal.aborted)await delay(15000,undefined,{signal:stop.signal}).catch(e=>{if(e.name!=="AbortError")throw e;});
}
