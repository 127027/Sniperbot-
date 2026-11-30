import test from "node:test";
import assert from "node:assert/strict";
import {HeliusSolanaAdapter} from "../src/adapters/helius-solana-adapter.mjs";

function response(result,status=200){
  return{ok:status>=200&&status<300,status,headers:{get:()=>null},async json(){return result;}};
}
test("Helius remains explicitly NOT_CONFIGURED without the existing key and makes no request",async()=>{
  let calls=0;
  const h=new HeliusSolanaAdapter({apiKey:"",fetchImpl:async()=>{calls++;return response({result:1});}});
  assert.deepEqual(await h.getHealth(),{health:"UNAVAILABLE",status:"NOT_CONFIGURED",reason:"R32_HELIUS_API_KEY_MISSING"});
  assert.deepEqual(await h.getCapabilities(),{token_info:"NOT_CONFIGURED",holders:"NOT_CONFIGURED"});
  assert.equal((await h.getTokenInfo("MintA")).status,"NOT_CONFIGURED");
  assert.equal((await h.getHolders("MintA")).status,"NOT_CONFIGURED");
  assert.equal(calls,0);
});
test("Helius verifies RPC, token supply/metadata and distinct holder owners with read-only methods",async()=>{
  const methods=[];
  const h=new HeliusSolanaAdapter({
    apiKey:"test-key",clock:()=>new Date("2026-11-30T10:00:00.000Z"),
    rateLimiter:{async acquire(sourceId,limit){return{source_id:sourceId,limit,remaining:limit-1};}},
    fetchImpl:async(url,options)=>{
      const body=JSON.parse(options.body);methods.push(body.method);
      if(body.method==="getSlot")return response({jsonrpc:"2.0",result:475});
      if(body.method==="getTokenSupply")return response({jsonrpc:"2.0",result:{value:{amount:"1000000",decimals:6,uiAmount:1,uiAmountString:"1"}}});
      if(body.method==="getAsset")return response({jsonrpc:"2.0",result:{content:{metadata:{name:"Test Token",symbol:"TST"}}}});
      if(body.method==="getTokenAccounts")return response({jsonrpc:"2.0",result:{token_accounts:body.params.page===1?[
        {address:"AccountA",owner:"OwnerA",amount:"600000"},{address:"AccountB",owner:"OwnerB",amount:"400000"}
      ]:[]}});
      throw Error("unexpected method");
    }
  });
  const health=await h.getHealth();assert.equal(health.health,"AVAILABLE");assert.equal(health.slot,475);
  const info=await h.getTokenInfo("MintA");assert.equal(info.status,"SUPPORTED");assert.equal(info.supply_raw,"1000000");assert.equal(info.symbol,"TST");
  const holders=await h.getHolders("MintA");assert.equal(holders.status,"SUPPORTED");assert.equal(holders.unique_owner_count,2);
  assert.equal(holders.max_owner_share_observed_pct,60);assert.equal(holders.top_10_owner_share_observed_pct,100);
  assert.deepEqual(await h.getCapabilities(),{token_info:"SUPPORTED",holders:"SUPPORTED"});
  assert.deepEqual(methods,["getSlot","getTokenSupply","getAsset","getTokenAccounts","getTokenAccounts"]);
});
test("Helius marks capped holder pagination as PARTIAL, never as complete",async()=>{
  const h=new HeliusSolanaAdapter({
    apiKey:"test-key",maxHolderPages:1,pageSize:2,clock:()=>new Date("2026-11-30T10:00:00.000Z"),
    fetchImpl:async(url,options)=>{
      const body=JSON.parse(options.body);
      if(body.method==="getTokenSupply")return response({result:{value:{amount:"1000",decimals:0}}});
      if(body.method==="getTokenAccounts")return response({result:{token_accounts:[
        {address:"A",owner:"OwnerA",amount:"600"},{address:"B",owner:"OwnerB",amount:"400"}
      ]}});
      throw Error("unexpected method");
    }
  });
  const holders=await h.getHolders("MintA");
  assert.equal(holders.status,"PARTIAL");
  assert.equal(holders.coverage_complete,false);
  assert.equal(holders.coverage_status,"PARTIAL");
  assert.ok(holders.coverage_reasons.includes("PAGE_LIMIT_REACHED"));
  assert.equal((await h.getCapabilities()).holders,"UNAVAILABLE");
});
test("Helius classifies HTTP rate limiting without exposing the API key",async()=>{
  const h=new HeliusSolanaAdapter({apiKey:"sensitive-test-key",fetchImpl:async()=>response({},429)});
  await assert.rejects(()=>h.getTokenInfo("MintA"),e=>e.code==="RATE_LIMITED"&&!e.message.includes("sensitive-test-key"));
});

test("Helius applies a shared 12-per-hour token-analysis budget once per mint check",async()=>{
  const counts=new Map();
  const limiter={async acquire(sourceId,limit,windowMs){
    const used=counts.get(sourceId)??0;counts.set(sourceId,used+1);
    if(sourceId==="helius:token-check"&&used>=limit){const e=new Error("budget");e.code="RATE_LIMITED";e.quota={source_id:sourceId,limit,used,remaining:0,window_ms:windowMs};throw e;}
    return{source_id:sourceId,limit,used:used+1,remaining:limit-used-1,window_ms:windowMs};
  }};
  const h=new HeliusSolanaAdapter({apiKey:"test-key",rateLimiter:limiter,tokenChecksPerHour:1,
    fetchImpl:async(url,options)=>{
      const method=JSON.parse(options.body).method;
      if(method==="getTokenSupply")return response({result:{value:{amount:"1000",decimals:0}}});
      if(method==="getAsset")return response({result:{content:{metadata:{name:"T",symbol:"T"}}}});
      if(method==="getTokenAccounts")return response({result:{token_accounts:JSON.parse(options.body).params.page===1?[{address:"A",owner:"OwnerA",amount:"1000"}]:[]}});
      throw Error("unexpected method");
    }});
  assert.equal((await h.getTokenInfo("MintA")).status,"SUPPORTED");
  assert.equal((await h.getHolders("MintA")).status,"SUPPORTED");
  assert.equal(counts.get("helius:token-check"),1);
  await assert.rejects(()=>h.getTokenInfo("MintB"),e=>e.code==="RATE_LIMITED");
  assert.equal((await h.getHolders("MintB")).status,"RATE_LIMITED");
  assert.equal(counts.get("helius:token-check"),2);
});
