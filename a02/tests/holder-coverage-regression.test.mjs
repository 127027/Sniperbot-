import test from "node:test";
import assert from "node:assert/strict";
import {HeliusSolanaAdapter} from "../src/adapters/helius-solana-adapter.mjs";
const full=Array.from({length:1000},(_,i)=>({address:"account-"+i,owner:"owner-"+i%980,amount:"1"}));
function adapter(pages,{maxHolderPages=3,supply="8200097533834966",pageSize=1000}={}){
 const calls=[];
 const h=new HeliusSolanaAdapter({apiKey:"fixture",maxHolderPages,pageSize,fetchImpl:async(_,opts)=>{
  const rpc=JSON.parse(opts.body);
  if(rpc.method==="getTokenSupply")return new Response(JSON.stringify({result:{value:{amount:supply,decimals:6}}}));
  assert.equal(rpc.method,"getTokenAccounts");
  const page=rpc.params.page;calls.push(page);
  const rows=pages[page-1];
  if(rows instanceof Error)throw rows;
  if(!rows)throw Error("unexpected page "+page);
  return new Response(JSON.stringify({result:{total:rows.length,token_accounts:rows}}));
 }});
 return{h,calls};
}
test("USDC regression: full 1000-account page with total=1000 is not COMPLETE",async()=>{
 const {h,calls}=adapter([full,full.map((r,i)=>({...r,address:"page2-"+i})),full.map((r,i)=>({...r,address:"page3-"+i}))]);
 const result=await h.getHolders("USDC-fixture");
 assert.equal(result.coverage_complete,false,"false COMPLETE on full first page");
 assert.equal(result.coverage_status,"PARTIAL");
 assert.equal(result.status,"PARTIAL");
 assert.deepEqual(calls,[1,2,3]);
 assert.equal(result.data_fields.concentration,"UNVERWERTBAR");
 assert.equal(result.max_owner_share_observed_pct,undefined);
 assert.equal(result.top_10_owner_share_observed_pct,undefined);
 assert.equal((await h.getCapabilities()).holders,"UNAVAILABLE");
});

test("short page plus explicit empty page and exact supply permits complete evidence",async()=>{
 const {h,calls}=adapter([[{address:"a",owner:"A",amount:"6"},{address:"b",owner:"B",amount:"4"}],[]],{supply:"10"});
 const x=await h.getHolders("mint");assert.deepEqual(calls,[1,2]);assert.equal(x.coverage_status,"COMPLETE");assert.equal(x.max_owner_share_observed_pct,60);assert.equal(x.risk_input_status,"AVAILABLE");
});
test("error on second page retains counts but suppresses all concentration",async()=>{
 const {h}=adapter([full,new Error("page two failed")]);
 const x=await h.getHolders("mint");assert.equal(x.coverage_status,"PARTIAL");assert.equal(x.token_account_count,1000);assert.equal(x.page_error,"UNAVAILABLE");assert.equal(x.max_owner_share_observed_pct,undefined);
});
test("duplicate token account is deduplicated and blocks full risk evidence",async()=>{
 const a={address:"a",owner:"A",amount:"10"};const {h}=adapter([[a],[a],[]],{supply:"10"});
 const x=await h.getHolders("mint");assert.equal(x.token_account_count,1);assert.equal(x.duplicate_account_count,1);assert.equal(x.accounted_supply_raw,"10");assert.equal(x.coverage_complete,false);assert.equal(x.risk_input_status,"UNAVAILABLE");
});
test("missing owner or amount or address is counted and never silently approved",async()=>{
 const {h}=adapter([[{address:"a",amount:"1"},{address:"b",owner:"B"},{owner:"C",amount:"1"}],[]],{supply:"2"});
 const x=await h.getHolders("mint");assert.equal(x.missing_owner_count,1);assert.equal(x.missing_amount_count,1);assert.equal(x.missing_address_count,1);assert.equal(x.coverage_complete,false);assert.equal(x.data_fields.concentration,"UNVERWERTBAR");
});
test("empty page alone does not establish full risk evidence when supply differs",async()=>{
 const {h}=adapter([[{address:"a",owner:"A",amount:"1"}],[]],{supply:"10"});
 const x=await h.getHolders("mint");assert.equal(x.pagination_end_observed,true);assert.equal(x.supply_reconciled,false);assert.equal(x.coverage_complete,false);assert.equal(x.max_owner_share_observed_pct,undefined);
});
