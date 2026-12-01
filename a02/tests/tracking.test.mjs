import test from "node:test";
import assert from "node:assert/strict";
import {DexScreenerProvider} from "../src/adapters/dexscreener-provider.mjs";
import {GeckoTerminalProvider} from "../src/adapters/geckoterminal-provider.mjs";
import {selectTracking} from "../src/adapters/tracking.mjs";
const old={chain_id:"solana:mainnet-beta",contract_address:"OldMint"};
const resp=data=>new Response(JSON.stringify(data));
test("DexScreener polls a known coin after it leaves discovery profiles",async()=>{
 const p=new DexScreenerProvider({fetchImpl:async url=>{
  if(url.includes("/token-profiles/"))return resp([]);
  assert.ok(url.endsWith("/solana/OldMint"));
  return resp([{chainId:"solana",baseToken:{address:"OldMint"},pairAddress:"Pool",priceUsd:"2",txns:{m5:{buys:3,sells:1}}}]);
 }});
 const snapshots=await p.getMarketSnapshots({tracked_candidates:[old]});
 assert.equal(snapshots[0].contract_address,"OldMint");assert.equal(snapshots[0].pool_address,"Pool");
 assert.equal(p.getLastReport().tracking.attempted.length,1);
 assert.deepEqual(p.getLastReport().tracking.covered,["solana:mainnet-beta:OldMint"]);
});
test("GeckoTerminal follows a known token independently of new-pools discovery",async()=>{
 const p=new GeckoTerminalProvider({fetchImpl:async url=>{
  if(url.includes("/new_pools?"))return resp({data:[]});
  assert.ok(url.includes("/tokens/OldMint/pools?"));
  return resp({data:[{id:"solana_Pool",attributes:{address:"Pool",base_token_price_usd:"2"},relationships:{base_token:{data:{id:"solana_OldMint"}}}},{id:"solana_Other",attributes:{base_token_price_usd:"99"},relationships:{base_token:{data:{id:"solana_OtherMint"}}}}],included:[{id:"solana_OldMint",attributes:{address:"OldMint"}},{id:"solana_OtherMint",attributes:{address:"OtherMint"}}]});
 }});
 const snapshots=await p.getMarketSnapshots({tracked_candidates:[old]});
 assert.equal(snapshots.length,1);assert.equal(snapshots[0].contract_address,"OldMint");
 assert.equal(p.getLastReport().tracking.attempted.length,1);
});
test("tracking rotates previously attempted candidates behind never-attempted candidates",()=>{
 const a={...old,contract_address:"A",tracking:{dexscreener:{last_attempt_at:"2026-11-30T10:00:00Z"}}},b={...old,contract_address:"B"};
 const x=selectTracking({candidates:[a,b],providerId:"dexscreener",limit:1});
 assert.equal(x.selected[0].address,"B");assert.equal(x.deferred,1);
});
test("discovery failure does not discard usable tracking results",async()=>{
 const p=new DexScreenerProvider({fetchImpl:async url=>url.includes("/token-profiles/")?new Response("{}",{status:503}):resp([{chainId:"solana",baseToken:{address:"OldMint"},priceUsd:"1"}])});
 assert.equal((await p.getMarketSnapshots({tracked_candidates:[old]})).length,1);assert.equal(p.getLastReport().status,"PARTIAL");
});

test("momentum priority reserves rotation slots, not BUY",()=>{
 const now=Date.parse("2026-12-01T12:05:00Z");
 const pt=(address,seconds,price,volume,buys)=>({chain_id:old.chain_id,contract_address:address,source_id:"dexscreener",pool_address:"Pool-"+address,observed_at:new Date(now-seconds*1000).toISOString(),received_at:new Date(now-seconds*1000+100).toISOString(),price_usd:price,volume_5m_usd:volume,buys_5m:buys,sells_5m:2,liquidity_usd:10000});
 const candidate=(address,points)=>({...old,contract_address:address,market_history:points,tracking:{dexscreener:{last_attempt_at:"2026-12-01T12:04:59Z"}}});
 const hot=candidate("Hot",[pt("Hot",180,1,100,10),pt("Hot",60,1.05,200,30)]);
 const jump=candidate("Jump",[pt("Jump",180,1,100,10),pt("Jump",60,20,100,10)]);
 const cold={...old,contract_address:"Cold"};
 const x=selectTracking({candidates:[hot,jump,cold],providerId:"dexscreener",limit:2,nowMs:now});
 assert.deepEqual(x.selected.map(x=>x.address),["Hot","Cold"]);
 assert.equal(x.priority_selected,1);assert.equal(x.rotation_selected,1);
 assert.equal(selectTracking({candidates:[hot,cold],providerId:"dexscreener",limit:1,nowMs:now}).selected[0].address,"Cold");
 for(const mutation of [p=>p[1].pool_address="Other",p=>p[1].source_id="Other",p=>p[1].received_at=new Date(now+1000).toISOString(),p=>p[1].liquidity_usd=1]){
  const h=structuredClone(hot);mutation(h.market_history);
  assert.equal(selectTracking({candidates:[h,cold],providerId:"dexscreener",limit:2,nowMs:now}).priority_selected,0);
 }
 assert.equal(selectTracking({candidates:[hot,cold],providerId:"dexscreener",limit:2,nowMs:now+601000}).priority_selected,0);
});
