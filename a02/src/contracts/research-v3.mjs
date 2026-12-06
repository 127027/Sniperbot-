// Separate protocol: no V2 mailbox command or predecessor chain is accepted.
import {randomUUID} from "node:crypto";
import {ROLES,jobPathV2,validateResearchJobV2,validateResearchJobV3,validateResearchResultV3,blobShaV2} from "./research-v2.mjs";
export {ROLES,validateResearchJobV3,validateResearchResultV3,blobShaV2};
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
export function jobPathV3(role,runId,kind="request"){return jobPathV2(role,runId,kind).replace("coordination/v2/","coordination/v3/");}
export function eventCommandV3(role,runId,commit,blob,mode="POLL"){
 jobPathV3(role,runId);if(mode!=="POLL"||!sha(commit)||!sha(blob))throw Error("V3_EVENT_INVALID");
 return ["A02_POLL_V3",role,runId,commit,blob].join(" ");
}
export function parseEventV3(body){
 if(typeof body!=="string")return null;
 const [tag,role,id,commit,blob,...rest]=body.split(" ");
 try{if(tag!=="A02_POLL_V3"||rest.length||eventCommandV3(role,id,commit,blob)!==body)return null;}catch{return null;}
 return {dot_id:role,run_id:id,input_commit:commit,input_blob:blob,dispatch_mode:"POLL"};
}
export function buildParallelJobs(initial,{uuid=randomUUID}={}){
 if(!validateResearchJobV2(initial).valid||initial.dot_id!=="dot-1"||initial.dispatch_mode!=="POLL")throw Error("V3_INITIAL_INPUT_INVALID");
 const jobs=Object.fromEntries(ROLES.map(role=>[role,{...structuredClone(initial),schema_version:"a02.research.job.v3",dot_id:role,run_id:uuid(),predecessors:[]}]));
 if(Object.values(jobs).some(q=>!validateResearchJobV3(q).valid)||new Set(Object.values(jobs).map(q=>q.run_id)).size!==5||Object.values(jobs).some(q=>q.run_id===initial.run_id))throw Error("V3_JOB_SET_INVALID");
 return jobs;
}
