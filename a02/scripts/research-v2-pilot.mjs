// V2 runner. START.bat supervises --run --poll --continuous; diagnostic modes remain internal.
import path from "node:path";
import {workerLifecycle} from "../src/runtime/worker-lifecycle.mjs";
import {readTargetedHistory} from "../src/runtime/targeted-history.mjs";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
import {ResearchCoordinatorV2} from "../src/runtime/research-coordinator-v2.mjs";
import {prepareInitialResearchJob} from "../src/runtime/initial-evidence-recovery.mjs";
import {readJson} from "../src/storage/index.mjs";
import {ResearchEnricherV2} from "../src/runtime/research-enrichment-v2.mjs";
import {TargetedMarketRefresh} from "../src/adapters/targeted-market-refresh.mjs";
import {SourceRateLimiter} from "../src/adapters/source-rate-limiter.mjs";
import {HeliusSolanaAdapter} from "../src/adapters/helius-solana-adapter.mjs";
import {LocalRiskEvidenceV2} from "../src/runtime/local-risk-v2.mjs";
import {PaperQuoteEvidence} from "../src/adapters/paper-quote-evidence.mjs";
import {LocalPaperRuntime,readPaperState} from "../src/runtime/local-paper-runtime.mjs";
import {CoordinatorProgress,safeCoordinatorError} from "../src/runtime/coordinator-progress.mjs";
import {pollRestartPolicy} from "../src/runtime/poll-restart-policy.mjs";
const args=process.argv.slice(2);
if(args.length===1&&args[0]==="--help"){console.log("Usage: node scripts/research-v2-pilot.mjs --run [--through-dot3 | --poll] [--next | --continuous]\nPAPER_ONLY. Default legacy Work mode; --poll uses ordinary scheduled ChatGPT mailbox tasks on PRs 105–109, no Work webhook. One bounded cycle by default, no orders. --next archives a terminal/expired disconnected cycle. --poll --continuous repeats only after a terminal cycle, with at least 60 seconds backoff.");process.exit(0);}
if(args[0]!=="--run"||args.slice(1).some(a=>!["--next","--through-dot3","--poll","--continuous"].includes(a))||new Set(args).size!==args.length||args.includes("--poll")&&args.includes("--through-dot3")||args.includes("--continuous")&&(!args.includes("--poll")||args.includes("--next"))){console.error("EXPLICIT_V2_RUN_REQUIRED");process.exit(2);}
if(!process.env.A02_GITHUB_TOKEN?.trim()){console.error("A02_GITHUB_TOKEN_NOT_CONFIGURED");process.exit(2);}
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),dataDir=path.resolve(root,".a02-data");
const defaults=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
if(defaults.runtime?.research_protocol==="V3")throw Error("V2_DISABLED_WHILE_V3_SELECTED");
const poll=args.includes("--poll"),dispatchMode=poll?"POLL":"WORK";
const config=JSON.parse(await readFile(path.join(root,poll?"config/research-poll-channels.json":"config/research-v2-channels.json"),"utf8"));
if(config.mode!=="PAPER_ONLY"||config.schema_version!=="a02.research-channels.v2"||config.activation!==(poll?"REQUIRES_NORMAL_CHAT_TASK_SETUP":"REQUIRES_WORK_TASK_SETUP")||JSON.stringify(config.channels)!==JSON.stringify(poll?{"dot-1":105,"dot-2":106,"dot-3":107,"dot-4":108,"dot-5":109}:{"dot-1":105,"dot-2":106,"dot-3":107,"dot-4":108}))throw Error("V2_CHANNEL_CONFIG_INVALID");
const throughDot3=args.includes("--through-dot3");
const channels=Object.fromEntries(Object.entries(config.channels).filter(([role])=>!throughDot3||role!=="dot-4").map(([role,prNumber])=>[role,new ResearchGitHubTransportV2({role,prNumber,dispatchMode,catalogCacheDir:path.join(dataDir,"cache","catalog-blobs")})]));
const rateLimiter=new SourceRateLimiter({dataDir});
const h=defaults.helius??{};
const solanaAdapter=new HeliusSolanaAdapter({apiKey:process.env[h.api_key_env??"R32_HELIUS_API_KEY"],rateLimiter,requestsPerMinute:h.requests_per_minute??60,tokenChecksPerHour:h.token_checks_per_hour??12,maxHolderPages:h.max_holder_pages??3,pageSize:h.holder_page_size??1000});
const riskCollector=new LocalRiskEvidenceV2({solanaAdapter,maxChecks:2});
const paperRuntime=poll?new LocalPaperRuntime({dataDir,evidence:new PaperQuoteEvidence({rateLimiter,solanaAdapter}),maxChecks:2}):null;
if(paperRuntime)await paperRuntime.initialize();
// The local strategy worker is the sole entry and exit decision maker.
const coordinator=new ResearchCoordinatorV2({dataDir,channels,enricher:new ResearchEnricherV2({refresher:new TargetedMarketRefresh({rateLimiter,maxTargets:defaults.runtime?.research_target_count??3})}),riskCollector,paperRuntime:null,dispatchMode});
if(poll)console.log("PAPER_ONLY: V2 is a research coordinator. Only the local strategy worker can book simulations.");
let nextCycle=args.includes("--next"),attemptedNextCycleId=null;
const continuous=args.includes("--continuous"),deadline=continuous?Infinity:Date.now()+(poll?460:65)*60000;let previous="";
let stop=false;const beat=workerLifecycle(()=>{stop=true;});
const progress=new CoordinatorProgress({dataDir,beat});
const reportProgress=async(stage,meta)=>{try{return await progress.set(stage,meta);}catch{console.warn("COORDINATOR_PROGRESS_WRITE_FAILED");}};
while(!stop&&Date.now()<deadline){
 beat("CHECKING");
 try{
  let initialJob;
  await reportProgress("READ_LOCAL_CYCLE");
  const saved=await readJson(coordinator.statePath,null);
  if(continuous){const p=pollRestartPolicy(saved,Date.now());if(p==="WAIT"){await reportProgress("CYCLE_BACKOFF",{status:"WAITING",cycle_id:saved?.cycle_id});await delay(10000);continue;}if(p==="NEXT")nextCycle=true;}
  if(nextCycle||!saved){
   for(const [role,tr] of Object.entries(channels)){await reportProgress("CHECK_CHANNEL",{dot_id:role});await tr.assertReady();}
   await reportProgress("READ_PINNED_CATALOG");
   const catalogFile=await channels["dot-1"].catalog();
   await reportProgress("READ_PINNED_HOLDINGS");
   const holdingsFile=await channels["dot-1"].holdings(catalogFile.commit);
   await reportProgress("READ_LOCAL_MARKET_EVIDENCE");
   let evidence=await readJson(path.join(dataDir,"opportunities","live-evidence.json"),null);
   const localPaper=paperRuntime?await readPaperState(dataDir):null,localPositions=localPaper?.ledger.positions??[];
   if(localPositions.length&&evidence?.dispatch_status==="NOT_DISPATCHED"&&["SUCCESS","PARTIAL"].includes(evidence.status)&&Array.isArray(evidence.candidates)){
    const targets=localPositions.map(({asset_id,chain_id,contract_address,pool_address})=>({asset_id,chain_id,contract_address,pool_address}));
    await reportProgress("REFRESH_OPEN_POSITIONS");
    const refreshed=await new TargetedMarketRefresh({rateLimiter,maxTargets:10}).refresh(targets);
    const ids=new Set(targets.map(x=>x.asset_id));evidence={...evidence,candidates:[...refreshed.candidates,...evidence.candidates.filter(x=>!ids.has(x.asset_id))].slice(0,10)};
   }
   const localTargetedHistory=new Map(),nowMs=Date.now();
   if(Array.isArray(evidence?.candidates)&&evidence.candidates.length<=10){
    for(const c of evidence.candidates){
     try{localTargetedHistory.set(c.asset_id,await readTargetedHistory(dataDir,c,nowMs));}
     catch(error){console.warn(JSON.stringify({phase:"TARGET_HISTORY_UNAVAILABLE",asset_id:c?.asset_id??null,reason:error?.code??error?.message??"READ_FAILED"}));}
    }
   }
   await reportProgress("VALIDATE_DOT1_INPUT");
   initialJob=(await prepareInitialResearchJob({input:{catalogFile,holdingsFile,evidence,localTargetedHistory,localPaperAssetIds:localPositions.map(x=>x.asset_id),dispatchMode},localPositions,loadScreen:()=>readJson(path.join(dataDir,"opportunities","screen.json"),null),refresher:poll?new TargetedMarketRefresh({rateLimiter,maxTargets:3}):null,onStage:stage=>reportProgress(stage)})).job;
  }
  if(nextCycle)attemptedNextCycleId=initialJob?.cycle_id??null;
  await reportProgress("COORDINATOR_TICK",{dot_id:initialJob?.dot_id??saved?.job?.dot_id,cycle_id:initialJob?.cycle_id??saved?.cycle_id,run_id:initialJob?.run_id??saved?.job?.run_id});
  const s=await coordinator.tick({initialJob,nextCycle});nextCycle=false;
  const line=JSON.stringify({phase:s.phase,dispatch_mode:dispatchMode,dot_id:s.job.dot_id,run_id:s.job.run_id,cycle_id:s.cycle_id,completed:s.completed.map(a=>({dot_id:a.result_ref.dot_id,run_status:a.run_status,report:a.report})),deferred_count:s.deferred_discoveries.length,enrichment:s.enrichment?{targets:s.enrichment.targets,updated:s.enrichment.updated}:null,reason:s.reason??null,errors:s.errors??null,trade_status:s.trade_status,final_receipt:s.final_receipt??null});
  await reportProgress(s.phase,{status:s.phase==="COMPLETE"?"COMPLETE":["FAILED","EXPIRED","REJECTED"].includes(s.phase)?"FAILED":"WAITING",reason:s.reason??null,dot_id:s.job.dot_id,cycle_id:s.cycle_id,run_id:s.job.run_id});
  if(line!==previous){console.log(line);previous=line;}
  if(throughDot3&&s.phase==="ROLE_NOT_CONNECTED"){
   const pass=s.job.dot_id==="dot-4"&&s.completed.map(a=>a.result_ref.dot_id).join(",")==="dot-1,dot-2,dot-3";
   console.log(pass?"DOT3_READBACK_PASS_DOT4_NOT_DISPATCHED":"DOT3_READBACK_NOT_VERIFIED");process.exitCode=pass?0:1;break;
  }
  if(["ROLE_NOT_CONNECTED","COMPLETE","FAILED","EXPIRED","REJECTED"].includes(s.phase)){
   if(continuous&&s.phase!=="ROLE_NOT_CONNECTED"){attemptedNextCycleId=null;await delay(10000);continue;}
   process.exitCode=throughDot3?1:(["COMPLETE","ROLE_NOT_CONNECTED"].includes(s.phase)?0:1);break;
  }
 }catch(e){
  try{await progress.failure(e);}catch{beat("RETRY_CHECK",safeCoordinatorError(e));console.warn("COORDINATOR_PROGRESS_WRITE_FAILED");}
  // If --next already persisted its new cycle before a network error, resume
  // that same cycle instead of trying to archive it again.
  if(nextCycle&&attemptedNextCycleId){const saved=await readJson(coordinator.statePath,null);if(saved?.cycle_id===attemptedNextCycleId)nextCycle=false;}
  if(["V2_PREVIOUS_CYCLE_NOT_TERMINAL","V2_ARCHIVE_CONFLICT","V2_NEW_CYCLE_INVALID","V2_DISCONNECTED_ACTIVE_JOB"].includes(e?.code)){console.error(e.code);process.exitCode=2;break;}const line=JSON.stringify({phase:"RETRY_CHECK",reason:e?.code??(typeof e?.message==="string"&&/^[A-Z0-9_:,]+$/.test(e.message)?e.message:"V2_PILOT_ERROR")});if(line!==previous){console.log(line);previous=line;}}
 await delay(10000);
}
if(Date.now()>=deadline){console.log("V2_PILOT_CHECK_WINDOW_ENDED. Reopen to resume; no blind repost.");process.exitCode=1;}
