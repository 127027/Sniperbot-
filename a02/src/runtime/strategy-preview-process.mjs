import path from "node:path";
import {workerLifecycle} from "./worker-lifecycle.mjs";
import {updateStrategyPreview} from "./strategy-preview.mjs";
import {createStrategyClassificationReader} from "./strategy-classification.mjs";
import {setTimeout as delay} from "node:timers/promises";
const dataDir=path.resolve(process.cwd(),".a02-data");
const readClassification=createStrategyClassificationReader({cachePath:path.join(dataDir,"strategy","meme-reference.json")});
let stop=false;const beat=workerLifecycle(()=>{stop=true;});
while(!stop){
 const start=Date.now();
 try{
  const classificationEvidence=await readClassification();
  const s=await updateStrategyPreview(dataDir,Date.now(),{classificationEvidence});
  beat(s.status,s.reason);
  console.log(JSON.stringify({process:"strategy-preview",status:s.status,generated_at:s.generated_at,candidate_count:s.candidate_count,
   market_qualified_count:s.market_qualified_count,market_journal:s.market_journal,targeted_updates_applied:s.targeted_updates_applied,
   classification:s.classification,reason:s.reason}));
 }
 catch{beat("ERROR","PREVIEW_WRITE_FAILED");}
 if(!stop)await delay(Math.max(1000,60000-(Date.now()-start)));
}
