import test from "node:test";
import assert from "node:assert/strict";
import {DexScreenerProvider} from "../src/adapters/dexscreener-provider.mjs";

function jsonResponse(data,status=200){
  return{ok:status>=200&&status<300,status,headers:{get:()=>null},async json(){return data;}};
}
test("DexScreener maps profile tokens to real market fields without inventing unique buyers",async()=>{
  const calls=[];
  const fetchImpl=async url=>{
    calls.push(String(url));
    if(String(url).includes("/token-profiles/latest/v1"))return jsonResponse([{chainId:"solana",tokenAddress:"MintA"}]);
    if(String(url).includes("/tokens/v1/solana/"))return jsonResponse([{
      chainId:"solana",pairAddress:"PoolA",dexId:"PumpSwap",url:"https://dexscreener.com/solana/poola",
      baseToken:{address:"MintA"},quoteToken:{address:"USDC"},priceUsd:"0.25",
      txns:{m5:{buys:12,sells:4}},volume:{m5:1200,h1:9000},liquidity:{usd:50000},marketCap:250000
    }]);
    throw Error("unexpected request");
  };
  const limiter={async acquire(sourceId,limit){return{source_id:sourceId,limit,remaining:limit-1};}};
  const p=new DexScreenerProvider({fetchImpl,rateLimiter:limiter,clock:()=>new Date("2026-11-30T10:00:05.000Z")});
  const snapshots=await p.getMarketSnapshots({requested_at:"2026-11-30T10:00:00.000Z"});
  assert.equal(snapshots.length,1);
  assert.equal(snapshots[0].chain_id,"solana:mainnet-beta");
  assert.equal(snapshots[0].contract_address,"MintA");
  assert.equal(snapshots[0].dex_id,"pumpswap");
  assert.equal(snapshots[0].price_usd,0.25);
  assert.equal(snapshots[0].buys_5m,12);
  assert.equal(snapshots[0].sells_5m,4);
  assert.equal(snapshots[0].volume_5m_usd,1200);
  assert.equal(snapshots[0].liquidity_usd,50000);
  assert.equal(snapshots[0].unique_buyers_5m,undefined);
  assert.equal(snapshots[0].data_quality.unique_addresses_5m,"DATENFELD_FEHLT");
  assert.equal(p.getLastReport().status,"AVAILABLE");
  assert.equal(calls.length,2);
});
test("DexScreener records unsupported chains instead of guessing an identity",async()=>{
  const p=new DexScreenerProvider({fetchImpl:async()=>jsonResponse([{chainId:"unknown-chain",tokenAddress:"TokenA"}])});
  const snapshots=await p.getMarketSnapshots();
  assert.deepEqual(snapshots,[]);
  assert.deepEqual(p.getLastReport().unmapped_chain_ids,["unknown-chain"]);
  assert.equal(p.getLastReport().status,"PARTIAL");
});
test("DexScreener propagates provider rate limits",async()=>{
  const p=new DexScreenerProvider({fetchImpl:async()=>jsonResponse({},429)});
  await assert.rejects(()=>p.getMarketSnapshots(),e=>e.code==="RATE_LIMITED");
});
