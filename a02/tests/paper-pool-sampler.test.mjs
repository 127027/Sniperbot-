import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import {mkdtemp,rm} from "node:fs/promises";
import {createPaperPoolSampler,readPaperPoolSamples,writePaperPoolWatch} from "../src/runtime/paper-pool-sampler.mjs";
import {persistPoolLead} from "../src/runtime/pool-event-inbox.mjs";
import {MarketCollector} from "../src/runtime/index.mjs";
import {readMarketCoverage} from "../src/runtime/market-coverage.mjs";
import {readJsonl} from "../src/storage/index.mjs";

const start=Date.parse("2026-12-06T16:00:00.000Z");
const iso=ms=>new Date(ms).toISOString();
const chain="solana:mainnet-beta";
const quote="So11111111111111111111111111111111111111112";
const mint="A".repeat(43),pool="B".repeat(43),otherMint="C".repeat(43),otherPool="D".repeat(43);
const pair=(base= mint,address=pool,price=1,chainId="solana")=>({
 chainId,baseToken:{address:base},pairAddress:address,priceUsd:String(price),liquidity:{usd:40_000},
 volume:{m5:20_000},txns:{m5:{buys:40,sells:10}},
});
const event={
 event_type:"CreatePoolEvent",stream:"new_pools",evidence:"SCOPED_PROGRAM_LOG",signature:"x".repeat(87),slot:42,
 pool_address:pool,base_mint:mint,quote_mint:quote,received_at:iso(start-1_000),parsed_at:iso(start-999),
};
async function inData(run){
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-paper-sampler-"));
 try {await run(dir);}finally{await rm(dir,{recursive:true,force:true});}
}

test("local PumpSwap targets obtain repeated exact-pool samples without catalog or GitHub",()=>inData(async dataDir=>{
 let now=start,requests=0;
 await persistPoolLead(dataDir,event,now);
 const sampler=createPaperPoolSampler({dataDir,clock:()=>now,rateLimiter:{async acquire(key,limit){
  assert.equal(key,"dexscreener:tokens");assert.equal(limit,250);
 }},fetchImpl:async url=>{
  assert.equal(url,`https://api.dexscreener.com/tokens/v1/solana/${mint}`);
  requests++;
  return Response.json([pair(mint,otherPool,10),pair(mint,pool,requests)]);
 }});
 const first=await sampler();
 assert.equal(first.status,"OBSERVED");assert.equal(first.pumpswap_targets,1);assert.equal(first.repeat_observations,0);
 now+=20_000;
 assert.deepEqual(await sampler(),first);assert.equal(requests,1);
 now+=20_000;
 const second=await sampler();
 assert.equal(second.observed,1);assert.equal(second.repeat_observations,1);assert.equal(second.mean_repeat_gap_ms,40_000);
 const [candidate]=await readPaperPoolSamples(dataDir,now);
 assert.equal(candidate.current_market.pool_address,pool);assert.equal(candidate.current_market.price_usd,2);
 assert.deepEqual(candidate.market_history.map(p=>p.price_usd),[1,2]);
 const ledger=await readJsonl(path.join(dataDir,"strategy","pool-observations","2026-12-06.jsonl"));
 assert.equal(ledger.length,2);assert.equal(ledger[0].targets[0].origin,"PUMPSWAP");
 assert.deepEqual(ledger.map(p=>p.observations[0].pool_address),[pool,pool]);
 assert.deepEqual(await readPaperPoolSamples(dataDir,now+90_001),[]);
}));

test("one request batches known exact pools and reports absent or conflicting prices",()=>inData(async dataDir=>{
 await persistPoolLead(dataDir,event,start);
 await persistPoolLead(dataDir,{...event,signature:"y".repeat(87),base_mint:otherMint,pool_address:otherPool},start);
 let requests=0;
 const sampler=createPaperPoolSampler({dataDir,clock:()=>start,fetchImpl:async url=>{
  requests++;
  assert.deepEqual(new Set(url.split("/").at(-1).split(",")),new Set([mint,otherMint]));
  return Response.json([pair(mint,pool),pair(mint,pool,10),pair(otherMint,otherPool,1,"ethereum")]);
 }});
 const report=await sampler();
 assert.equal(requests,1);assert.equal(report.targets,2);assert.equal(report.observed,0);
 assert.deepEqual(report.gaps,{CONFLICT:1,NO_MATCH:1});
 assert.deepEqual(await readPaperPoolSamples(dataDir,start),[]);
}));

test("unused new-pool capacity tracks more ranked watch assets in the same request",()=>inData(async dataDir=>{
 await persistPoolLead(dataDir,event,start);
 const watch=[..."EFGHJKLMNPQRSTUVWXYZabcd"].map(symbol=>{
  const contract=symbol.repeat(43),address="e"+symbol.repeat(42);
  return {asset_id:chain+":"+contract,chain_id:chain,contract_address:contract,current_market:{
   chain_id:chain,contract_address:contract,pool_address:address,observed_at:iso(start),received_at:iso(start),
   price_usd:1,liquidity_usd:40_000,volume_5m_usd:20_000,buys_5m:40,sells_5m:10,
  }};
 });
 assert.equal(await writePaperPoolWatch(dataDir,watch,start),24);
 let calls=0;
 const sampler=createPaperPoolSampler({dataDir,clock:()=>start,fetchImpl:async url=>{
  calls++;
  const addresses=url.split("/").at(-1).split(",");
  assert.equal(addresses.length,24);
  assert.equal(addresses[0],mint);
  return Response.json([pair(),...watch.map(t=>pair(t.contract_address,t.current_market.pool_address))]);
 }});
 const status=await sampler();
 assert.equal(calls,1);
 assert.equal(status.targets,24);
 assert.equal(status.observed,24);
 assert.equal(status.pumpswap_targets,1);
}));

test("collector publishes a local watch list and coverage before a slow remote catalog write",()=>inData(async dataDir=>{
 const enter=Promise.withResolvers(),release=Promise.withResolvers();
 const catalog={schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:iso(start),candidates:[]};
 const transport={async readFile(){return {content:JSON.stringify(catalog),blobSha:"before"};},
  async writeLocalFile(){enter.resolve();await release.promise;return {readbackVerified:true};}};
 const provider={providerId:"dexscreener",async getHealth(){return {status:"AVAILABLE"};},async getMarketSnapshots(){
  return [{chain_id:chain,contract_address:mint,pool_address:pool,dex_id:"pumpswap",observed_at:iso(start),received_at:iso(start),
   price_usd:1,liquidity_usd:40_000,volume_5m_usd:20_000,buys_5m:40,sells_5m:10}];
 }};
 const collector=new MarketCollector({dataDir,transport,providerRegistry:{list:()=>[provider]},
  config:{runtime:{integration_stage:"PAPER_LOCAL"}},clock:()=>new Date(start)});
 const run=collector.runOnce();
 try {
  await Promise.race([enter.promise,run.then(()=>assert.fail("Collector returned before publishing"))]);
  const coverage=await readMarketCoverage(dataDir,start);
  assert.equal(coverage.status,"READY");
  assert.equal(coverage.global_market_coverage,"UNKNOWN");
  assert.equal(coverage.catalog.known_assets,1);
  assert.equal(coverage.catalog.by_chain[0].fresh_90s,1);
  assert.equal(coverage.observations.by_venue[0].dex_id,"pumpswap");
  assert.equal(coverage.observations.unique_pools,1);
  const journal=await readJsonl(path.join(dataDir,"coverage","2026-12-06.jsonl"));
  assert.equal(journal.length,1);
  assert.equal(journal[0].observations.accepted,1);
  const sampler=createPaperPoolSampler({dataDir,clock:()=>start,fetchImpl:async()=>Response.json([pair()])});
  const output=await sampler();
  assert.equal(output.targets,1);assert.equal(output.observed,1);assert.equal(output.pumpswap_targets,0);
 }finally{release.resolve();await run;}
 assert.deepEqual((await run).paper_pool_watch,{status:"READY",targets:1});
}));
