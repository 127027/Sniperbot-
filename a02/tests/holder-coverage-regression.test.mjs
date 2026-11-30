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
