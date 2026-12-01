import test from "node:test";
import assert from "node:assert/strict";
import {pollRestartPolicy} from "../src/runtime/poll-restart-policy.mjs";
const now=Date.parse("2026-12-01T22:00:00.000Z");const s={mode:"PAPER_ONLY",no_trade:true,job:{dispatch_mode:"POLL"},updated_at:new Date(now).toISOString()};
test("continuous polling preserves active requests, including uncertain posts",()=>{for(const phase of ["PREPARED","WAITING","POST_INTENT","ROLE_NOT_CONNECTED","RESULT_READY"])assert.equal(pollRestartPolicy({...s,phase},now+999999),"RESUME");assert.equal(pollRestartPolicy(null,now),"RESUME");});
test("continuous polling restarts terminal cycles only after backoff",()=>{for(const phase of ["COMPLETE","EXPIRED","REJECTED","FAILED"]){assert.equal(pollRestartPolicy({...s,phase},now+59999),"WAIT");assert.equal(pollRestartPolicy({...s,phase},now+60000),"NEXT");}assert.throws(()=>pollRestartPolicy({...s,phase:"COMPLETE",job:{}},now),/POLL_RESTART_STATE_INVALID/);});
