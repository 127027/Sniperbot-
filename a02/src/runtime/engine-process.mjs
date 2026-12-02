import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {writeJsonAtomic} from "../storage/index.mjs";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {PaperEngine} from "./index.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(await readFile(path.resolve(here,"../../config/defaults.json"),"utf8"));
const dataDir=path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
const statusPath=path.join(dataDir,"status","engine.json");
const engine=new PaperEngine({transport:new GitHubDataTransport({catalogCacheDir:path.join(dataDir,"cache","catalog-blobs")}),dataDir,config});
const interval=(config.runtime?.engine_interval_seconds??60)*1000;
const timestamp=()=>new Date().toISOString();
let stop=false;
process.once("SIGINT",()=>{stop=true;});
process.once("SIGTERM",()=>{stop=true;});

async function persistFailure(error){
 const code=error?.code??"ENGINE_ERROR";
 const message=typeof error?.message==="string"?error.message:"ENGINE_FAILED";
 const state={process:"engine",status:"ERROR",mode:"PAPER_ONLY",generated_at:timestamp(),
  decision_mapping:"NOT_CONFIGURED",decisions_created:0,last_error:{code,message},
  retry_in_seconds:Math.round(interval/1000)};
 await writeJsonAtomic(statusPath,state);
 return state;
}

await writeJsonAtomic(statusPath,{process:"engine",status:"STARTING",mode:"PAPER_ONLY",generated_at:timestamp(),
 decision_mapping:"NOT_CONFIGURED"});
console.log(JSON.stringify({process:"engine",status:"STARTING",mode:"PAPER_ONLY",decision_mapping:"NOT_CONFIGURED"}));

while(!stop){
 try{
  const result=await engine.runOnce();
  console.log(JSON.stringify(result));
 }catch(error){
  try{console.error(JSON.stringify(await persistFailure(error)));}
  catch(statusError){console.error(JSON.stringify({process:"engine",status:"ERROR",code:"STATUS_PERSIST_FAILED",message:statusError.message??"STATUS_PERSIST_FAILED"}));}
 }
 if(!stop)await new Promise(resolve=>setTimeout(resolve,interval));
}
await writeJsonAtomic(statusPath,{process:"engine",status:"STOPPED",mode:"PAPER_ONLY",generated_at:timestamp(),
 decision_mapping:"NOT_CONFIGURED",decisions_created:0});
console.log(JSON.stringify({process:"engine",status:"STOPPED"}));
