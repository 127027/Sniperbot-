// Explicit, single-cycle V2 diagnostic runner. Never starts from START.bat.
import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
import {ResearchCoordinatorV2} from "../src/runtime/research-coordinator-v2.mjs";
import {buildInitialResearchJobV2} from "../src/runtime/research-input-v2.mjs";
import {readJson} from "../src/storage/index.mjs";
import {ResearchEnricherV2} from "../src/runtime/research-enrichment-v2.mjs";
import {TargetedMarketRefresh} from "../src/adapters/targeted-market-refresh.mjs";
import {SourceRateLimiter} from "../src/adapters/source-rate-limiter.mjs";
import {HeliusSolanaAdapter} from "../src/adapters/helius-solana-adapter.mjs";
import {LocalRiskEvidenceV2} from "../src/runtime/local-risk-v2.mjs";
const args=process.argv.slice(2);
if(args.length===1&&args[0]==="--help"){console.log("Usage: node scripts/research-v2-pilot.mjs --run [--next]\nPAPER_ONLY. Requires configured Work events for PRs 105–108; one bounded cycle, no orders. --next archives a terminal/expired disconnected cycle.");process.exit(0);}
if(!(args.length===1&&args[0]==="--run"||args.length===2&&args[0]==="--run"&&args[1]==="--next")){console.error("EXPLICIT_V2_RUN_REQUIRED");process.exit(2);}
if(!process.env.A02_GITHUB_TOKEN?.trim()){console.error("A02_GITHUB_TOKEN_NOT_CONFIGURED");process.exit(2);}
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),dataDir=path.resolve(root,".a02-data");
const config=JSON.parse(await readFile(path.join(root,"config/research-v2-channels.json"),"utf8"));
if(config.mode!=="PAPER_ONLY"||config.schema_version!=="a02.research-channels.v2"||config.activation!=="REQUIRES_WORK_TASK_SETUP"||JSON.stringify(config.channels)!==JSON.stringify({"dot-1":105,"dot-2":106,"dot-3":107,"dot-4":108}))throw Error("V2_CHANNEL_CONFIG_INVALID");
const channels=Object.fromEntries(Object.entries(config.channels).map(([role,prNumber])=>[role,new ResearchGitHubTransportV2({role,prNumber})]));
const rateLimiter=new SourceRateLimiter({dataDir});
const defaults=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
const h=defaults.helius??{};
const riskCollector=new LocalRiskEvidenceV2({solanaAdapter:new HeliusSolanaAdapter({apiKey:process.env[h.api_key_env??"R32_HELIUS_API_KEY"],rateLimiter,requestsPerMinute:h.requests_per_minute??60,tokenChecksPerHour:h.token_checks_per_hour??12,maxHolderPages:h.max_holder_pages??3,pageSize:h.holder_page_size??1000}),maxChecks:1});
const coordinator=new ResearchCoordinatorV2({dataDir,channels,enricher:new ResearchEnricherV2({refresher:new TargetedMarketRefresh({rateLimiter,maxTargets:3})}),riskCollector});
let nextCycle=args.includes("--next"),attemptedNextCycleId=null;
const deadline=Date.now()+65*60000;let previous="";
while(Date.now()<deadline){
 try{
  let initialJob;
  if(nextCycle||!await readJson(coordinator.statePath,null)){
   for(const tr of Object.values(channels))await tr.assertReady();
   const catalogFile=await channels["dot-1"].catalog(),holdingsFile=await channels["dot-1"].holdings(catalogFile.commit);
   const evidence=await readJson(path.join(dataDir,"opportunities","live-evidence.json"),null);
   initialJob=buildInitialResearchJobV2({catalogFile,holdingsFile,evidence}).job;
  }
  if(nextCycle)attemptedNextCycleId=initialJob?.cycle_id??null;
  const s=await coordinator.tick({initialJob,nextCycle});nextCycle=false;
  const line=JSON.stringify({phase:s.phase,dot_id:s.job.dot_id,run_id:s.job.run_id,cycle_id:s.cycle_id,completed:s.completed.map(a=>({dot_id:a.result_ref.dot_id,run_status:a.run_status,report:a.report})),deferred_count:s.deferred_discoveries.length,enrichment:s.enrichment?{targets:s.enrichment.targets,updated:s.enrichment.updated}:null,reason:s.reason??null,errors:s.errors??null,trade_status:s.trade_status});
  if(line!==previous){console.log(line);previous=line;}
  if(["ROLE_NOT_CONNECTED","COMPLETE","FAILED","EXPIRED","REJECTED"].includes(s.phase)){process.exitCode=["COMPLETE","ROLE_NOT_CONNECTED"].includes(s.phase)?0:1;break;}
 }catch(e){
  // If --next already persisted its new cycle before a network error, resume
  // that same cycle instead of trying to archive it again.
  if(nextCycle&&attemptedNextCycleId){const saved=await readJson(coordinator.statePath,null);if(saved?.cycle_id===attemptedNextCycleId)nextCycle=false;}
  if(["V2_PREVIOUS_CYCLE_NOT_TERMINAL","V2_ARCHIVE_CONFLICT","V2_NEW_CYCLE_INVALID"].includes(e?.code)){console.error(e.code);process.exitCode=2;break;}const line=JSON.stringify({phase:"RETRY_CHECK",reason:e?.code??(typeof e?.message==="string"&&/^[A-Z0-9_:,]+$/.test(e.message)?e.message:"V2_PILOT_ERROR")});if(line!==previous){console.log(line);previous=line;}}
 await delay(10000);
}
if(Date.now()>=deadline){console.log("V2_PILOT_CHECK_WINDOW_ENDED. Reopen to resume; no blind repost.");process.exitCode=1;}
