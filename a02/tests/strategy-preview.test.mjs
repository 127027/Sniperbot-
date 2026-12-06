import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {buildStrategyPreview,inspectStrategyPreview,updateStrategyPreview,readStrategyPreview} from "../src/runtime/strategy-preview.mjs";
import {writeJsonAtomic} from "../src/storage/index.mjs";
import {LocalPaperRuntime} from "../src/runtime/local-paper-runtime.mjs";
const now=Date.parse("2026-12-06T12:00:00Z"),t=x=>new Date(now-x).toISOString();
const chain="solana:mainnet-beta",mint="9xQeWvG816bUx9EPfEzPzQ7P4ak1nvZq2bbZgffA3Lk",pool="11111111111111111111111111111111";
const point=(age,price,buys,sells)=>({chain_id:chain,contract_address:mint,pool_address:pool,source_id:"dexscreener",observed_at:t(age),received_at:t(age-100),price_usd:price,liquidity_usd:100000,volume_5m_usd:50000,buys_5m:buys,sells_5m:sells,data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}});
function fixture(){const cur=point(1000,1.10,70,20),prior=point(361000,1,20,20),hour=point(3661000,0.8,20,20);return {schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:t(100),candidates:[{asset_id:chain+":"+mint,chain_id:chain,contract_address:mint,current_market:cur,market_history:[hour,prior,cur]}]};}
const state={mode:"PAPER_ONLY",no_trade:true,ledger:{mode:"PAPER_ONLY",cash_cents:50000,positions:[],events:[]}};
test("local catalog exact-pool same-provider causal windows invoke Codex ranking but never create BUY or bookings",()=>{
 const f=fixture(),x=buildStrategyPreview(f,state,now);assert.equal(x.status,"OBSERVATION_ONLY");assert.equal(x.market_window_count,1);assert.equal(x.top10.length,1);assert.equal(x.top10[0].decision,"WATCH");assert.ok(x.top10[0].reasons.includes("CLASSIFICATION_UNVERIFIED"));assert.equal(x.paper_bookings,0);assert.equal(inspectStrategyPreview(x,now+121000).status,"STALE");
});
test("missing, mismatched and future anchor receipts or stale current point never synthesize momentum",()=>{
 for(const modify of [f=>f.candidates[0].market_history[1].source_id="geckoterminal",f=>f.candidates[0].market_history[0].pool_address=mint,f=>f.candidates[0].market_history[1].received_at=t(0),f=>f.candidates[0].current_market.observed_at=t(91000),f=>f.candidates[0].market_history[1].data_quality.observation_time_basis="UNKNOWN"]){const f=fixture();modify(f);assert.equal(buildStrategyPreview(f,state,now).top10.length,0);}
 assert.equal(buildStrategyPreview(fixture(),null,now).reason,"LOCAL_PAPER_LEDGER_UNAVAILABLE");
});
test("actual local runtime writes preview without GitHub or provider calls, preserves initialized ledger",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-strategy-"));try{await new LocalPaperRuntime({dataDir:dir,evidence:{}}).initialize();await writeJsonAtomic(path.join(dir,"catalog","candidates.json"),fixture());const x=await updateStrategyPreview(dir,now);assert.equal(x.top10.length,1);assert.deepEqual(await readStrategyPreview(dir,now),x);const invalid={...x,top10:[{...x.top10[0],decision:"ENTRY_SIGNAL"}]};assert.equal(inspectStrategyPreview(invalid,now).reason,"PREVIEW_INVALID");}finally{await rm(dir,{recursive:true,force:true});}
});

test("UI read expires individual market rows without refreshing the original observation timestamp",()=>{
 const f=fixture(),x=buildStrategyPreview(f,state,now);assert.equal(x.top10[0].observed_at,t(1000));const after=inspectStrategyPreview(x,now+90000);assert.equal(after.status,"STALE_MARKET_ROWS");assert.deepEqual(after.top10,[]);assert.equal(after.market_qualified_count,null);
});

import {MarketCollector} from "../src/runtime/index.mjs";
import {MarketProviderRegistry} from "../src/adapters/provider-registry.mjs";
import {readJson} from "../src/storage/index.mjs";
test("collector writes real catalog shape across three causal samples; independent preview reads it even with GitHub unavailable",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-collector-preview-"));
 try{
  let tick=now,points=[];
  const providerRegistry=new MarketProviderRegistry();
  providerRegistry.register({providerId:"dexscreener",async getHealth(){return {status:"AVAILABLE"};},async getMarketSnapshots(){return points;}});
  const transport={async readFile(){throw Object.assign(Error("fixture offline"),{code:"GITHUB_NETWORK_ERROR"});},async writeLocalFile(){assert.fail("unverified remote must not be overwritten");}};
  const collector=new MarketCollector({providerRegistry,transport,dataDir:dir,clock:()=>new Date(tick)});
  await new LocalPaperRuntime({dataDir:dir,evidence:{},clock:()=>tick}).initialize();
  for(const sample of fixture().candidates[0].market_history){
   tick=Date.parse(sample.received_at)+100;points=[sample,{...sample,pool_address:"22222222222222222222222222222222",price_usd:sample.price_usd*2}];
   // Put the qualified pool last so the collector's current_market selects it on timestamp tie.
   points.reverse();const result=await collector.runOnce();assert.equal(result.snapshots_accepted,2);
  }
  const catalog=await readJson(path.join(dir,"catalog","candidates.json"));
  assert.equal(catalog.candidates.length,1);const item=catalog.candidates[0];assert.equal(item.market_history.length,6);
  assert.equal(item.current_market.pool_address,pool);
  const x=await updateStrategyPreview(dir,now);assert.equal(x.status,"OBSERVATION_ONLY");assert.equal(x.top10.length,1);assert.equal(x.top10[0].pool,pool);assert.equal(x.paper_bookings,0);
  assert.equal((await readPaperStateForTest(dir)).ledger.cash_cents,50000);
 }finally{await rm(dir,{recursive:true,force:true});}
});
async function readPaperStateForTest(dir){return readJson(path.join(dir,"portfolio","eur-paper-runtime.json"));}
