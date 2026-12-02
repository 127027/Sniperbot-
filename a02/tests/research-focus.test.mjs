import test from "node:test";
import assert from "node:assert/strict";
import {selectResearchRefreshBatch} from "../src/core/research-focus.mjs";
const now=Date.parse("2026-12-02T20:00:00Z"),rows=Array.from({length:20},(_,i)=>({asset_id:"asset"+i,pool_address:"pool"+i,lane:i<12?"DEMAND_LEAD":"ROTATION",score:20-i,latest_observed_at:new Date(now-1000).toISOString()})),screen={generated_at:new Date(now).toISOString(),rows};
test("10 targets, six persistent priority slots and four rotation slots",()=>{
 const a=selectResearchRefreshBatch(screen,{nowMs:now});assert.equal(a.selected.length,10);assert.equal(a.focus.length,6);assert.equal(a.rotation_selected,4);
 const b=selectResearchRefreshBatch(screen,{nowMs:now+60000,previousFocus:a.focus,lastDispatched:Object.fromEntries(a.selected.map(id=>[id,new Date(now).toISOString()]))});
 assert.deepEqual(b.focus,a.focus);assert.ok(b.selected.slice(6).every(id=>!a.selected.includes(id)));
});
test("stale, excluded and expired focus do not override current eligibility",()=>{
 const a=selectResearchRefreshBatch(screen,{nowMs:now});
 const b=selectResearchRefreshBatch({...screen,rows:rows.map(r=>r.asset_id==="asset0"?{...r,lane:"REFRESH_REQUIRED"}:r)},{nowMs:now+60000,previousFocus:a.focus,excluded:["asset1"]});
 assert.ok(!b.selected.includes("asset0")&&!b.selected.includes("asset1"));assert.equal(new Set(b.selected).size,b.selected.length);
 assert.equal(selectResearchRefreshBatch(screen,{nowMs:now+301000,previousFocus:a.focus}).selected.length,0);
});
test("no forced fill or unsafe limit",()=>{assert.equal(selectResearchRefreshBatch({...screen,rows:rows.slice(0,2)},{nowMs:now}).selected.length,2);assert.throws(()=>selectResearchRefreshBatch(screen,{limit:11}),/FOCUS_INPUT_INVALID/);});
