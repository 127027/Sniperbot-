import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {persistPoolLead,readPoolLeads,ingestPoolLeads} from "../src/runtime/pool-event-inbox.mjs";
import {ShardedIndex,DiscoveryJournal} from "../src/storage/index.mjs";
import {observePumpSwap,SOLANA_WSS} from "../research/strategy-2026/a02-pumpswap-pilot/stream.mjs";
const now=Date.parse("2026-12-06T13:00:00.000Z"),t=x=>new Date(now+x).toISOString(),chain="solana:mainnet-beta";
const program="P".repeat(43),pool="M".repeat(43),mint="A".repeat(43),quote="So11111111111111111111111111111111111111112",signature="x".repeat(87),slot=12;
const event={event_type:"CreatePoolEvent",stream:"new_pools",evidence:"SCOPED_PROGRAM_LOG",signature,slot,pool_address:pool,base_mint:mint,quote_mint:quote,received_at:t(-1000),parsed_at:t(-999)};
test("new-pool-only subscription does not require a fixed tracked pool",async()=>{
 let calls=0;
 class Socket extends EventTarget{
  constructor(url){super();assert.equal(url,SOLANA_WSS);queueMicrotask(()=>this.dispatchEvent(new Event("open")));}
  deliver(data){this.dispatchEvent(new MessageEvent("message",{data:JSON.stringify(data)}));}
  send(body){calls++;const req=JSON.parse(body);assert.equal(req.id,11);assert.deepEqual(req.params,[{mentions:[program]},{commitment:"confirmed"}]);this.deliver({id:11,result:7});this.deliver({method:"logsNotification",params:{subscription:7,result:{context:{slot},value:{signature,err:null,logs:["Program log: Instruction: CreatePool"]}}}});}
  close(){this.dispatchEvent(new Event("close"));}
 }
 const seen=[];const report=await observePumpSwap({program,newPoolsOnly:true,Socket,decodeLogs:()=>[{signature,slot,pool_address:pool,event_type:"CreatePoolEvent",base_mint:mint,quote_mint:quote}],onEvent:e=>seen.push(e),durationMs:1000,maxNotifications:1});
 assert.equal(calls,1);assert.equal(report.status,"OBSERVED");assert.equal(seen.length,1);assert.equal(seen[0].pool_address,pool);assert.equal(report.stats.create_events,1);
});
test("confirmed pool lead is durable and idempotent; collector gets new identity but no price or buy authority",async()=>{
 const dataDir=await mkdtemp(path.join(os.tmpdir(),"a02-pool-event-"));try{
  assert.equal((await persistPoolLead(dataDir,event,now)).stored,true);
  assert.equal((await persistPoolLead(dataDir,{...event,received_at:t(-500),parsed_at:t(-499)},now)).stored,false);
  await assert.rejects(persistPoolLead(dataDir,{...event,base_mint:"B".repeat(43)},now),/POOL_LEAD_CONFLICT/);
  await assert.rejects(persistPoolLead(dataDir,{...event,parsed_at:t(1)},now),/POOL_LEAD_INVALID/);
  assert.equal((await readPoolLeads(dataDir,now)).leads.length,1);
  const index=new ShardedIndex(path.join(dataDir,"index")),journal=new DiscoveryJournal(path.join(dataDir,"journal","discovery.jsonl")),candidates=new Map();
  const x=await ingestPoolLeads({dataDir,candidates,index,journal,now:t(0)});assert.equal(x.new_candidates,1);assert.equal(x.new_pools,1);
  const c=candidates.get(chain+":"+mint);assert.equal(c.current_market,null);assert.deepEqual(c.market_history,[]);assert.equal(c.identity_status,"UNCONFIRMED");assert.equal(c.pool_discoveries[0].pool_address,pool);
  const y=await ingestPoolLeads({dataDir,candidates,index,journal,now:t(100)});assert.equal(y.already_known,1);assert.equal(y.new_pools,0);
  const after=new Map();const z=await ingestPoolLeads({dataDir,candidates:after,index,journal,now:t(3600001)});assert.equal(z.expired,1);assert.equal(after.size,0);
 }finally{await rm(dataDir,{recursive:true,force:true});}
});
