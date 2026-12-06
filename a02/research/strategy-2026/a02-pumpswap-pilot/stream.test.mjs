import assert from "node:assert/strict";
import test from "node:test";
import {observePumpSwap,SOLANA_RPC,SOLANA_WSS} from "./stream.mjs";

const program="P".repeat(43),pool="M".repeat(43),mint="A".repeat(43),otherPool="B".repeat(43);
const swapSig="x".repeat(87),createSig="y".repeat(87),badSig="z".repeat(87),filteredSig="w".repeat(87),slot=12;
const message=(sub,sign,logs,err=null)=>({jsonrpc:"2.0",method:"logsNotification",params:{subscription:sub,result:{context:{slot},value:{signature:sign,logs,err}}}});
function fakeSocket(messages){
 return class extends EventTarget{
  constructor(url){super();assert.equal(url,SOLANA_WSS);queueMicrotask(()=>this.dispatchEvent(new Event("open")));}
  deliver(data){this.dispatchEvent(new MessageEvent("message",{data:JSON.stringify(data)}));}
  send(body){
   const req=JSON.parse(body),kind=req.id===11?1:2;
   assert.equal(req.method,"logsSubscribe");assert.deepEqual(req.params,[{mentions:[kind===1?program:pool]},{commitment:"confirmed"}]);
   this.deliver({jsonrpc:"2.0",id:req.id,result:kind});
   if(kind===2)for(const data of messages)this.deliver(data);
  }
  close(){this.dispatchEvent(new Event("close"));}
 };
}
const decode=n=>n.signature===swapSig?[{signature:swapSig,slot,pool_address:pool,event_type:"BuyEvent",log_index:2,base_mint:mint}]:
 [{signature:createSig,slot,pool_address:otherPool,event_type:"CreatePoolEvent",log_index:3,base_mint:mint}];

test("scopes the two subscriptions and rejects failed or duplicate transaction reports",async()=>{
 const touched=[];
 const r=await observePumpSwap({program,trackedPool:pool,decodeLogs:decode,maxNotifications:5,durationMs:1000,
  Socket:fakeSocket([
   message(1,filteredSig,["Program log: Instruction: Buy"]),
   message(2,swapSig,["Program log: Instruction: Buy"]),
   message(2,swapSig,["Program log: Instruction: Buy"]),
   message(2,badSig,["Program log: Instruction: Sell"],{instruction_error:1}),
   message(1,createSig,["Program log: Instruction: CreatePool"])
  ]),onEvent:row=>touched.push(row.event_type)});
 assert.deepEqual(touched,["BuyEvent","CreatePoolEvent"]);
 assert.equal(r.status,"OBSERVED");assert.equal(r.reason,"NOTIFICATION_LIMIT");assert.equal(r.acknowledgements.length,2);
 assert.equal(r.stats.failed_transaction,1);assert.equal(r.stats.duplicates,1);assert.equal(r.stats.filtered,1);
});

test("recovery performs a bounded confirmed getTransaction read and verifies slot and pool",async()=>{
 let reads=0;
 const r=await observePumpSwap({program,trackedPool:pool,decodeLogs:()=>[],decodeTransaction:decode,
  hasScopedInstruction:()=>true,durationMs:1000,maxNotifications:2,maxCpiReads:3,
  Socket:fakeSocket([message(2,swapSig,["Program log: Instruction: Buy"]),message(1,createSig,["Program log: Instruction: CreatePool"])]),
  fetchImpl:async(url,{method,body})=>{
   assert.equal(url,SOLANA_RPC);assert.equal(method,"POST");
   const request=JSON.parse(body);assert.equal(request.method,"getTransaction");assert.equal(request.params[1].encoding,"json");reads++;
   return {ok:true,json:async()=>({result:{slot:request.params[0]===swapSig?slot:slot-1,meta:{err:null}}})};
  }});
 assert.equal(reads,2);assert.equal(r.stats.cpi_failures,1);assert.equal(r.stats.tracked_swaps,1);
 assert.equal(r.events[0].pool_address,pool);assert.equal(r.events[0].evidence,"CONFIRMED_INNER_INSTRUCTION");
});

test("a quiet connection has a fixed observation limit",async()=>{
 const r=await observePumpSwap({program,trackedPool:pool,decodeLogs:decode,durationMs:20,maxNotifications:5,Socket:fakeSocket([])});
 assert.equal(r.reason,"TIME_LIMIT");assert.equal(r.stats.notifications,0);assert.equal(r.events.length,0);
});
