import test from "node:test";
import assert from "node:assert/strict";
import {TargetedMarketRefresh} from "../src/adapters/targeted-market-refresh.mjs";
const target={asset_id:"solana:mainnet-beta:MintA",chain_id:"solana:mainnet-beta",contract_address:"MintA",pool_address:"PoolA"};
const dex={chainId:"solana",baseToken:{address:"MintA"},pairAddress:"PoolA",dexId:"Raydium",priceUsd:"0.001",liquidity:{usd:12000},volume:{m5:500,h1:3000},txns:{m5:{buys:15,sells:4}}};
const gecko={data:[{id:"solana_PoolA",attributes:{address:"PoolA",base_token_price_usd:"0.0011",reserve_in_usd:"11000",volume_usd:{m5:"510"},transactions:{m5:{buys:16,sells:5,buyers:10,sellers:4}}},relationships:{network:{data:{id:"solana"}},base_token:{data:{id:"solana_MintA"}},dex:{data:{id:"raydium_clmm",type:"dex"}}}}],included:[{id:"solana_MintA",attributes:{address:"MintA"}}]};
const response=(data,status=200)=>({ok:status===200,status,headers:{get:()=>null},json:async()=>structuredClone(data)});
const clock=()=>new Date("2026-12-01T12:00:00.000Z");
test("both providers bind exact chain asset and pool with original data and shared quota buckets",async()=>{
 const requests=[],quota=[];
 const r=await new TargetedMarketRefresh({clock,rateLimiter:{async acquire(id,n){quota.push([id,n]);return {source_id:id};}},fetchImpl:async url=>{requests.push(url);return url.includes("dexscreener")?response([{...dex,pairAddress:"OtherPool",dexId:"orca"},dex]):response(gecko);}}).refresh([target]);
 assert.equal(r.status,"SUCCESS");assert.equal(r.counts.fresh_quotes,2);assert.equal(r.candidates[0].source_independence,"UNVERIFIED");assert.equal(r.no_trade,true);assert.equal(requests.length,2);
 assert.deepEqual(quota.sort(),[["dexscreener:tokens",250],["geckoterminal:public",8]]);
 const [a,b]=r.candidates[0].attempts;assert.equal(a.observation.pool_address,"PoolA");assert.equal(a.observation.unique_buyers_5m,undefined);assert.equal(b.observation.unique_buyers_5m,10);assert.equal(a.observation.transactions_5m,19);
 assert.equal(a.observation.dex_id,"raydium");assert.equal(b.observation.dex_id,"raydium_clmm");
});
test("absent or malformed venue labels do not discard otherwise valid exact prices",async()=>{
 const g=structuredClone(gecko);g.data[0].relationships.dex={data:{id:"solana",type:"network"}};
 for(const dexId of [undefined,"unknown","https://example.test/venue","raydium\n","R".repeat(65)]){
  const r=await new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([{...dex,dexId}]):response(g)}).refresh([target]);
  assert.equal(r.status,"SUCCESS");
  for(const a of r.candidates[0].attempts)assert.equal(Object.hasOwn(a.observation,"dex_id"),false);
 }
});
test("wrong pool or wrong token never accepted and other source remains usable",async()=>{
 const r=await new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([{...dex,pairAddress:"PoolB"}]):response(gecko)}).refresh([target]);
 assert.equal(r.status,"PARTIAL");assert.equal(r.candidates[0].attempts[0].status,"NO_MATCH");assert.equal(r.candidates[0].attempts[0].observation,null);assert.equal(r.counts.fresh_quotes,1);
});
test("rate limit and bad source data are not success",async()=>{
 const r=await new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([],429):response({...gecko,included:[]})}).refresh([target]);
 assert.equal(r.status,"UNAVAILABLE");assert.equal(r.counts.fresh_quotes,0);assert.equal(r.candidates[0].attempts[0].status,"RATE_LIMITED");assert.equal(r.candidates[0].attempts[1].status,"NO_MATCH");
});
test("ambiguous pool records and invalid prices fail closed",async()=>{
 const g=structuredClone(gecko);g.data[0].attributes.base_token_price_usd="0";
 const r=await new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([dex,dex]):response(g)}).refresh([target]);
 assert.equal(r.status,"UNAVAILABLE");assert.equal(r.candidates[0].attempts[0].status,"CONFLICT");assert.equal(r.candidates[0].attempts[1].status,"INVALID_RESPONSE");
});
test("reject unsafe and duplicate targets before any network call; unknown chain not queried",async()=>{
 let n=0;const r=new TargetedMarketRefresh({clock,fetchImpl:async()=>{n++;throw Error("unexpected");}});
 await assert.rejects(r.refresh([{...target,pool_address:"../evil"}]),/IDENTITY/);await assert.rejects(r.refresh([target,target]),/IDENTITY/);await assert.rejects(r.refresh([target,target,target,target]),/COUNT/);
 const u=await r.refresh([{...target,chain_id:"unknown:mainnet",asset_id:"unknown:mainnet:MintA"}]);assert.equal(u.status,"UNAVAILABLE");assert.equal(n,0);assert.ok(u.candidates[0].attempts.every(x=>x.status==="UNSUPPORTED_CHAIN"));
});

test("discovery with unknown pool resolved from exact chain and base token; alternative pools not mixed",async()=>{
 const unknown={...target,pool_address:null};
 const g=structuredClone(gecko);g.data[0].attributes.address="PoolB";g.data[0].attributes.reserve_in_usd="5000";
 const r=await new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([{...dex,baseToken:{address:"Other"},liquidity:{usd:999999}},dex]):response(g)}).resolveAndRefresh([unknown]);
 assert.equal(r.candidates[0].pool_address,"PoolA");assert.equal(r.counts.fresh_quotes,1);assert.equal(r.candidates[0].attempts[1].status,"ALTERNATE_POOL");assert.equal(r.candidates[0].attempts[1].observation,null);
});
test("no pool match stays unresolved, normal exact refresh still rejects null",async()=>{
 const r=new TargetedMarketRefresh({clock,fetchImpl:async url=>url.includes("dexscreener")?response([]):response({data:[],included:[]})});
 await assert.rejects(r.refresh([{...target,pool_address:null}]),/IDENTITY/);
 const u=await r.resolveAndRefresh([{...target,pool_address:null}]);assert.equal(u.candidates[0].pool_address,null);assert.equal(u.status,"UNAVAILABLE");
});

test("configured ten targets are accepted in bounded waves and provider buckets stay unchanged",async()=>{
 const targets=Array.from({length:10},(_,i)=>({...target,asset_id:"solana:mainnet-beta:Mint"+i,contract_address:"Mint"+i,pool_address:"Pool"+i}));
 let active=0,peak=0,calls=0;const quota=[];
 const r=await new TargetedMarketRefresh({clock,maxTargets:10,rateLimiter:{async acquire(id,n){quota.push([id,n]);return {}; }},fetchImpl:async url=>{
  active++;peak=Math.max(peak,active);calls++;await new Promise(r=>setImmediate(r));active--;
  const i=Number(url.match(/Mint(\d+)/)[1]);if(url.includes("dexscreener"))return response([{...dex,baseToken:{address:"Mint"+i},pairAddress:"Pool"+i}]);
  const g=structuredClone(gecko);g.data[0].attributes.address="Pool"+i;g.included[0].attributes.address="Mint"+i;return response(g);
 }}).refresh(targets);
 assert.equal(calls,20);assert.ok(peak<=6);assert.equal(r.candidates.length,10);assert.equal(r.counts.fresh_quotes,20);assert.ok(quota.every(([id,n])=>n===(id==="dexscreener:tokens"?250:8)));
});
