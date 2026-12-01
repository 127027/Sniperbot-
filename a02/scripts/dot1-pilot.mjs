import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {Dot1GitHubTransport} from "../src/adapters/dot1-github-transport.mjs";
import {Dot1PilotCoordinator,isPilotTerminal} from "../src/runtime/dot1-pilot.mjs";
const args=process.argv.slice(2);
if(args.length===1&&args[0]==="--help"){
 console.log("Usage: node scripts/dot1-pilot.mjs [--next]\nOne PAPER_ONLY job, no orders, no Dot 2 dispatch. Reopen to resume. --next starts a new job after a terminal state.");
 process.exit(0);
}
if(args.some(x=>x!=="--next")||args.length>1){console.error("PILOT_ARGUMENT_INVALID");process.exit(2);}
if(!process.env.A02_GITHUB_TOKEN?.trim()){console.error("A02_GITHUB_TOKEN_NOT_CONFIGURED");process.exit(2);}
const dataDir=path.resolve(process.cwd(),".a02-data");
const c=new Dot1PilotCoordinator({transport:new Dot1GitHubTransport(),dataDir});
const deadline=Date.now()+18*60000;let next=args.includes("--next"),previous="";
console.log("A02 PAPER_ONLY Dot 1 single-job pilot. No orders; no Dot 2 dispatch.");
while(Date.now()<deadline){
 try{
  const s=await c.tick({next});
  next=false;
  const report={phase:s.phase,run_id:s.job.run_id,expires_at:s.job.expires_at,comment_id:s.comment_id??null,reason:s.reason??null,report:s.report??null,errors:s.errors??null,lead_count:s.research_leads?.length??null,next_dot_status:s.next_dot_status,no_trade:true};
  const line=JSON.stringify(report);if(line!==previous){console.log(line);previous=line;}
  if(isPilotTerminal(s.phase)){process.exitCode=s.phase.startsWith("ACCEPTED_")?0:1;break;}
 }catch(e){
  // Do not expose token, response body or stack trace. A failed next attempt
  // can be resumed from its durable state, never automatically start another.
  const line=JSON.stringify({phase:"RETRY_CHECK",reason:e?.code??(e instanceof RangeError?"PILOT_RANGE_ERROR":e instanceof SyntaxError?"PILOT_SYNTAX_ERROR":e instanceof TypeError?"PILOT_TYPE_ERROR":"PILOT_ERROR"),no_trade:true});
  if(line!==previous){console.log(line);previous=line;}
  // Retry --next only if input preparation failed before persisting a new
  // job. On any ambiguous I/O failure consume it and resume durable state.
  next=next&&["FRESH_LOCAL_EVIDENCE_REQUIRED","NO_FRESH_MATCHED_CANDIDATES","HOLDINGS_STALE"].includes(e?.code);
 }
 await delay(10000);
}
if(Date.now()>=deadline){console.log("PILOT_CHECK_WINDOW_ENDED. Reopen to resume recorded job; no automatic repost.");process.exitCode=1;}
