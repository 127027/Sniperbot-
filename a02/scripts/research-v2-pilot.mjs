// Explicit, single-cycle V2 diagnostic runner. Never starts from START.bat.
import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
import {ResearchCoordinatorV2} from "../src/runtime/research-coordinator-v2.mjs";
import {buildInitialResearchJobV2} from "../src/runtime/research-input-v2.mjs";
import {readJson} from "../src/storage/index.mjs";
const args=process.argv.slice(2);
if(args.length===1&&args[0]==="--help"){console.log("Usage: node scripts/research-v2-pilot.mjs --run\nPAPER_ONLY. Requires configured Work events for PRs 105 and 106; one bounded cycle, no orders.");process.exit(0);}
if(args.length!==1||args[0]!=="--run"){console.error("EXPLICIT_V2_RUN_REQUIRED");process.exit(2);}
if(!process.env.A02_GITHUB_TOKEN?.trim()){console.error("A02_GITHUB_TOKEN_NOT_CONFIGURED");process.exit(2);}
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),dataDir=path.resolve(root,".a02-data");
const config=JSON.parse(await readFile(path.join(root,"config/research-v2-channels.json"),"utf8"));
if(config.mode!=="PAPER_ONLY"||config.schema_version!=="a02.research-channels.v2"||config.activation!=="REQUIRES_WORK_TASK_SETUP"||JSON.stringify(config.channels)!==JSON.stringify({"dot-1":105,"dot-2":106}))throw Error("V2_CHANNEL_CONFIG_INVALID");
const channels=Object.fromEntries(Object.entries(config.channels).map(([role,prNumber])=>[role,new ResearchGitHubTransportV2({role,prNumber})]));
const coordinator=new ResearchCoordinatorV2({dataDir,channels});
const deadline=Date.now()+35*60000;let previous="";
while(Date.now()<deadline){
 try{
  let initialJob;
  if(!await readJson(coordinator.statePath,null)){
   await channels["dot-1"].assertReady();await channels["dot-2"].assertReady();
   const catalogFile=await channels["dot-1"].catalog(),holdingsFile=await channels["dot-1"].holdings(catalogFile.commit);
   const evidence=await readJson(path.join(dataDir,"opportunities","live-evidence.json"),null);
   initialJob=buildInitialResearchJobV2({catalogFile,holdingsFile,evidence}).job;
  }
  const s=await coordinator.tick({initialJob});
  const line=JSON.stringify({phase:s.phase,dot_id:s.job.dot_id,run_id:s.job.run_id,cycle_id:s.cycle_id,completed:s.completed.map(a=>({dot_id:a.result_ref.dot_id,run_status:a.run_status,report:a.report})),deferred_count:s.deferred_discoveries.length,reason:s.reason??null,errors:s.errors??null,trade_status:s.trade_status});
  if(line!==previous){console.log(line);previous=line;}
  if(["ROLE_NOT_CONNECTED","COMPLETE","FAILED","EXPIRED","REJECTED"].includes(s.phase)){process.exitCode=["COMPLETE","ROLE_NOT_CONNECTED"].includes(s.phase)?0:1;break;}
 }catch(e){const line=JSON.stringify({phase:"RETRY_CHECK",reason:e?.code??(typeof e?.message==="string"&&/^[A-Z0-9_:,]+$/.test(e.message)?e.message:"V2_PILOT_ERROR")});if(line!==previous){console.log(line);previous=line;}}
 await delay(10000);
}
if(Date.now()>=deadline){console.log("V2_PILOT_CHECK_WINDOW_ENDED. Reopen to resume; no blind repost.");process.exitCode=1;}
