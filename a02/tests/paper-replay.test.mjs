import test from "node:test";
import assert from "node:assert/strict";
import {replayPaper} from "../src/core/paper-replay.mjs";
const time=n=>"2026-11-30T10:"+String(n).padStart(2,"0")+":00Z";
const policy={starting_cash_usd:100,stake_usd:50,max_open_positions:2,max_entries_per_hour:2,fee_bps:0,slippage_bps:0,max_market_age_seconds:120};
const point=(n,price,address="A",received=n,pool="P")=>({chain_id:"solana:mainnet-beta",contract_address:address,source_id:"fixture",pool_address:pool,observed_at:time(n),received_at:time(received),price_usd:price});
const intent=(id,decision,n,address="A")=>({mode:"PAPER_ONLY",decision_id:id,decision,decided_at:time(n),chain_id:"solana:mainnet-beta",contract_address:address,source_id:"fixture",pool_address:"P",entry_authorization:"APPROVED_BY_TEST_HARNESS"});
const run=(intents,marketPoints,over={})=>replayPaper({mode:"PAPER_ONLY",policy:{...policy,...over},intents,marketPoints});
test("offline replay buys and sells a virtual position with explicit costs",()=>{
 const r=run([intent("b","BUY",1),intent("s","SELL",2)],[point(1,1),point(2,2)],{fee_bps:100,slippage_bps:100});
 assert.equal(r.positions[0].status,"CLOSED");assert.ok(r.realized_pnl_usd>0&&r.realized_pnl_usd<50);assert.equal(r.events.filter(e=>e.status==="SIMULATED_FILL").length,2);
});
test("offline replay excludes future received quotes and other pools",()=>{
 const r=run([intent("b","BUY",1)],[point(1,99,"A",2),point(1,200,"A",1,"Other"),point(0,1)]);
 assert.equal(r.events[0].fill_price_usd,1);assert.equal(r.events[0].quote_received_at,time(0));
});
test("entry gate, duplicate decision, open position and hourly limits are enforced",()=>{
 const r=run([{...intent("bad","BUY",0),entry_authorization:"UNKNOWN"},intent("b","BUY",1),intent("b","BUY",1),intent("c","BUY",1),intent("d","BUY",1,"B")],[point(1,1),point(1,1,"B")],{max_entries_per_hour:1});
 assert.deepEqual(r.events.map(e=>e.reason??e.status),["ENTRY_AUTHORIZATION_REQUIRED","SIMULATED_FILL","DUPLICATE_DECISION","ALREADY_OPEN","HOURLY_ENTRY_LIMIT"]);
});
test("SELL is not blocked by entry gate or hourly buy budget",()=>{
 const r=run([intent("b","BUY",1),{...intent("s","SELL",2),entry_authorization:"UNKNOWN"}],[point(1,1),point(2,0.5)],{max_entries_per_hour:1});
 assert.equal(r.events[1].status,"SIMULATED_FILL");assert.equal(r.realized_pnl_usd,-25);
});
test("no fresh data means no fabricated fill or liquidation",()=>{
 const r=run([intent("b","BUY",1),intent("s","SELL",5)],[point(1,1)]);
 assert.equal(r.events[1].reason,"NO_FRESH_POINT_IN_TIME_QUOTE");assert.equal(r.positions[0].status,"OPEN");
});
test("replay refuses real mode and missing explicit policy",()=>{
 assert.throws(()=>replayPaper({mode:"LIVE",policy,intents:[],marketPoints:[]}),/PAPER_ONLY/);
 assert.throws(()=>replayPaper({mode:"PAPER_ONLY",policy:{},intents:[],marketPoints:[]}),/POLICY/);
});
