import test from "node:test";
import assert from "node:assert/strict";
import {GeckoTerminalProvider} from "../src/adapters/geckoterminal-provider.mjs";

function jsonResponse(data,status=200){
  return{ok:status>=200&&status<300,status,headers:{get:()=>null},async json(){return data;}};
}
const fixture={
  data:[{
    id:"solana_PoolA",type:"pool",
    attributes:{address:"PoolA",base_token_price_usd:"0.125",reserve_in_usd:"42000",volume_usd:{m5:"3400",h1:"19000"},
      transactions:{m5:{buys:17,sells:6,buyers:11,sellers:4}},market_cap_usd:"1250000"},
    relationships:{network:{data:{id:"solana",type:"network"}},base_token:{data:{id:"solana_MintA",type:"token"}},dex:{data:{id:"raydium_clmm",type:"dex"}}}
  }],
  included:[{id:"solana_MintA",type:"token",attributes:{address:"MintA",name:"Test",symbol:"TST"}}]
};
test("GeckoTerminal new pools maps price, liquidity, volume, transactions and distinct buyer/seller counts",async()=>{
  let calledUrl="",calledAccept="";
  const p=new GeckoTerminalProvider({
    fetchImpl:async(url,options)=>{calledUrl=String(url);calledAccept=options.headers.accept;return jsonResponse(fixture);},
    rateLimiter:{async acquire(sourceId,limit){return{source_id:sourceId,limit,remaining:limit-1};}},
    clock:()=>new Date("2026-11-30T10:00:08.000Z")
  });
  const snapshots=await p.getMarketSnapshots({requested_at:"2026-11-30T10:00:00.000Z"});
  assert.equal(snapshots.length,1);
  const s=snapshots[0];
  assert.equal(s.chain_id,"solana:mainnet-beta");
  assert.equal(s.contract_address,"MintA");
  assert.equal(s.dex_id,"raydium_clmm");
  assert.equal(s.price_usd,0.125);
  assert.equal(s.liquidity_usd,42000);
  assert.equal(s.volume_5m_usd,3400);
  assert.equal(s.buys_5m,17);
  assert.equal(s.sells_5m,6);
  assert.equal(s.unique_buyers_5m,11);
  assert.equal(s.unique_sellers_5m,4);
  assert.equal(s.data_quality.unique_addresses_5m,"DATENFELD_FEHLT");
  assert.equal(p.getLastReport().status,"AVAILABLE");
  assert.ok(calledUrl.includes("/networks/new_pools?page=1"));
  assert.equal(calledAccept,"application/json;version=20230203");
});
test("GeckoTerminal reports unmapped networks and missing included base-token addresses",async()=>{
  const data={data:[
    {id:"unknown_Pool",attributes:{base_token_price_usd:"1"},relationships:{network:{data:{id:"unknown"}},base_token:{data:{id:"unknown_Mint"}}}},
    {id:"solana_Pool",attributes:{base_token_price_usd:"1"},relationships:{network:{data:{id:"solana"}},base_token:{data:{id:"solana_Missing"}}}}
  ],included:[]};
  const p=new GeckoTerminalProvider({fetchImpl:async()=>jsonResponse(data)});
  assert.deepEqual(await p.getMarketSnapshots(),[]);
  assert.deepEqual(p.getLastReport().unmapped_network_ids,["unknown"]);
  assert.equal(p.getLastReport().missing_base_token_count,1);
  assert.equal(p.getLastReport().status,"PARTIAL");
});
test("GeckoTerminal propagates public API rate limits",async()=>{
  const p=new GeckoTerminalProvider({fetchImpl:async()=>jsonResponse({},429)});
  await assert.rejects(()=>p.getMarketSnapshots(),e=>e.code==="RATE_LIMITED");
});
