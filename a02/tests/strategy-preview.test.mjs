import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {buildStrategyPreview,inspectStrategyPreview,updateStrategyPreview,readStrategyPreview,readStrategyCandidateInput} from "../src/runtime/strategy-preview.mjs";
import {MarketHistoryStore,writeJsonAtomic} from "../src/storage/index.mjs";
import {LocalPaperRuntime} from "../src/runtime/local-paper-runtime.mjs";
import {LocalStrategyRuntime} from "../src/runtime/local-strategy-runtime.mjs";
import {persistPoolLead} from "../src/runtime/pool-event-inbox.mjs";
const now=Date.parse("2026-12-06T12:00:00Z"),t=x=>new Date(now-x).toISOString();
const chain="solana:mainnet-beta",mint="9xQeWvG816bUx9EPfEzPzQ7P4ak1nvZq2bbZgffA3Lk",pool="11111111111111111111111111111111";
const point=(age,price,buys,sells)=>({chain_id:chain,contract_address:mint,pool_address:pool,source_id:"dexscreener",observed_at:t(age),received_at:t(age-100),price_usd:price,liquidity_usd:100000,volume_5m_usd:50000,buys_5m:buys,sells_5m:sells,data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}});
function fixture(){const cur=point(1000,1.10,70,20),prior=point(361000,1,20,20),hour=point(3661000,0.8,20,20);return {schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:t(100),candidates:[{asset_id:chain+":"+mint,chain_id:chain,contract_address:mint,current_market:cur,market_history:[hour,prior,cur]}]};}
async function writeSamples(dir,candidate,points){
 const samples=points.map(p=>({source_url:"https://api.dexscreener.com/tokens/v1/solana/"+mint,...p}));
 await writeJsonAtomic(path.join(dir,"strategy","pool-samples.json"),{
  schema_version:"a02.paper-pool-samples.v1",mode:"PAPER_ONLY",no_trade:true,generated_at:t(100),
  entries:[{asset_id:candidate.asset_id,chain_id:chain,contract_address:mint,pool_address:pool,
   origin:"LOCAL_WATCH",tracking_started_at:t(4_000_000),points:samples}],
 });
 return samples;
}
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

test("shared candidate input reads exact market windows without creating a ledger or preview",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-strategy-candidate-input-"));
 try{
  assert.deepEqual(await readStrategyCandidateInput(dir,now),{status:"WAITING",reason:"LOCAL_CATALOG_MISSING",candidates:[],diagnostics:null});
  const catalog=fixture();
  await writeJsonAtomic(path.join(dir,"catalog","candidates.json"),catalog);
  const input=await readStrategyCandidateInput(dir,now);
  assert.equal(input.status,"READY");
  assert.equal(input.diagnostics.market_window_count,1);
  const [candidate]=input.candidates;
  assert.deepEqual([candidate.chain,candidate.mint,candidate.pool,candidate.classification,candidate.risk,candidate.roundTrip],
   [chain,mint,pool,null,null,null]);
  assert.equal(candidate.market.receivedAt,Date.parse(catalog.candidates[0].current_market.received_at));
  assert.equal(candidate.market.sourceId,"dexscreener");
  assert.equal(await readPaperStateForTest(dir).catch(error=>error.code),"ENOENT");
  assert.equal(await readJson(path.join(dir,"status","strategy-preview.json"),null),null);
  assert.equal((await readStrategyCandidateInput(dir,now+301000)).reason,"LOCAL_CATALOG_STALE_OR_INVALID");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("a locally verified PumpSwap creation permits a causal early baseline without claiming an hour return",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-early-pool-"));
 try{
  const catalog=fixture(),candidate=catalog.candidates[0],baseline=point(690_000,0.9,18,12);
  candidate.market_history=[baseline,...candidate.market_history.slice(1)];
  const file=path.join(dir,"catalog","candidates.json");
  await writeJsonAtomic(file,catalog);
  const lead={event_type:"CreatePoolEvent",stream:"new_pools",evidence:"SCOPED_PROGRAM_LOG",signature:"5".repeat(64),
   slot:1,pool_address:pool,base_mint:mint,quote_mint:"So11111111111111111111111111111111111111112",
   received_at:t(720_000),parsed_at:t(719_990)};
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.HOUR_ANCHOR_MISSING,1);
  await persistPoolLead(dir,{...lead,pool_address:"22222222222222222222222222222222"},now);
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.HOUR_ANCHOR_MISSING,1);
  await persistPoolLead(dir,lead,now);
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.EARLY_POOL_SAMPLE_MISSING,1);
  await writeSamples(dir,candidate,candidate.market_history);
  const input=await readStrategyCandidateInput(dir,now);
  const market=input.candidates[0].market;
  assert.equal(input.diagnostics.early_pool_window_count,1);
  assert.equal(input.candidates[0].classification,null);
  assert.equal(market.change1hPct,undefined);
  assert.equal(market.earlyPool.baselineObservedAt,Date.parse(baseline.observed_at));
  assert.equal(market.earlyPool.changeFromBaselinePct,(candidate.current_market.price_usd/baseline.price_usd-1)*100);
  await new LocalPaperRuntime({dataDir:dir,evidence:{}}).initialize();
  const preview=await updateStrategyPreview(dir,now);
  assert.equal(preview.top10[0].marketWindow,"EARLY_PUMPSWAP");
  assert.equal(preview.top10[0].decision,"WATCH");
  assert.equal(preview.paper_bookings,0);
  const runtime=new LocalStrategyRuntime({dataDir:dir,clock:()=>now,proofAdapter:{async collect(){
   assert.fail("a verified early pump with no classification must never request a quote or risk proof");
  }}});
  const cycle=await runtime.runOnce(input);
  assert.equal(cycle.shortlisted_memes,0);
  assert.equal(cycle.checked,0);
  assert.equal(cycle.buys,0);
  assert.equal((await readPaperStateForTest(dir)).ledger.events.length,0);

  await writeSamples(dir,candidate,[{...baseline,received_at:t(0)},...candidate.market_history.slice(1)]);
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.EARLY_POOL_BASELINE_MISSING,1);
  await writeSamples(dir,candidate,[{...baseline,source_url:"https://example.test/price"},...candidate.market_history.slice(1)]);
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.EARLY_POOL_SAMPLE_MISSING,1);

  await persistPoolLead(dir,{...lead,signature:"6".repeat(64)},now);
  await writeSamples(dir,candidate,candidate.market_history);
  assert.equal((await readStrategyCandidateInput(dir,now)).diagnostics.rejection_counts.HOUR_ANCHOR_MISSING,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("the bounded local sampler supplies causal exact-pool input while the full catalog is stale",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-local-sample-input-"));
 try{
  const catalog=fixture(),candidate=catalog.candidates[0];
  const file=path.join(dir,"catalog","candidates.json");
  await writeJsonAtomic(file,{...catalog,generated_at:t(310_000)});
  const samples=await writeSamples(dir,candidate,candidate.market_history);
  const local=await readStrategyCandidateInput(dir,now);
  assert.equal(local.status,"READY");
  assert.equal(local.diagnostics.catalog_generated_at,null);
  assert.equal(local.diagnostics.local_sample_count,1);
  assert.equal(local.candidates[0].pool,pool);
  assert.equal(local.candidates[0].market.observedAt,Date.parse(samples.at(-1).observed_at));
  assert.equal((await readStrategyCandidateInput(dir,now+100_000)).reason,"LOCAL_CATALOG_STALE_OR_INVALID");

  const otherPool="22222222222222222222222222222222";
  candidate.current_market={...candidate.current_market,pool_address:otherPool};
  candidate.market_history=[candidate.current_market];
  await writeJsonAtomic(file,catalog);
  const merged=await readStrategyCandidateInput(dir,now);
  assert.deepEqual(merged.candidates.map(c=>c.pool),[pool]);
  // The other pool cannot borrow a sampler anchor from the first pool.
  assert.equal(merged.diagnostics.rejection_counts.PRIOR_5M_ANCHOR_MISSING,1);
 }finally{await rm(dir,{recursive:true,force:true});}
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

test("bounded live preview fills missing anchors from the collector journal for the current pool and provider",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-strategy-journal-"));
 try{
  const source=path.join(dir,"source"), output=path.join(dir,"test-output");
  await new LocalPaperRuntime({dataDir:source,evidence:{}}).initialize();
  const catalog=fixture(),[hour,prior,current]=catalog.candidates[0].market_history;
  catalog.candidates[0].market_history=[current];
  await writeJsonAtomic(path.join(source,"catalog","candidates.json"),catalog);
  const journal=new MarketHistoryStore(path.join(source,"history"));
  await journal.append({...hour,pool_address:mint});
  await journal.append({...prior,source_id:"geckoterminal"});
  await journal.append({...hour,observed_at:t(3660000),received_at:t(0)});
  const incomplete=await updateStrategyPreview(output,now,{sourceDataDir:source});
  assert.equal(incomplete.market_window_count,0);
  assert.equal(incomplete.market_journal.assets_checked,1);
  assert.equal(incomplete.market_journal.assets_recovered,0);
  await journal.append(hour);
  await journal.append(prior);
  const before=await readPaperStateForTest(source);
  const input=await readStrategyCandidateInput(source,now);
  assert.equal(input.diagnostics.market_journal.assets_recovered,1);
  assert.equal(input.candidates[0].pool,pool);
  const recovered=await updateStrategyPreview(output,now,{sourceDataDir:source});
  assert.equal(recovered.market_journal.assets_recovered,1);
  assert.equal(recovered.market_window_count,1);
  assert.deepEqual(recovered.top10.map(row=>[row.pool,row.decision]),[[pool,"WATCH"]]);
  assert.equal(recovered.paper_bookings,0);
  assert.deepEqual(await readPaperStateForTest(source),before);
  assert.equal(await readJson(path.join(source,"status","strategy-preview.json"),null),null);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("temporary CoinGecko classification stays pool-specific WATCH without local risk or route evidence",()=>{
 const ref={schema_version:"a02.coingecko-current-meme-reference.v1",classification:"CURRENT_ONLY_COINGECKO_MEME_TOKEN",category:"meme-token",fetched_at:t(500),
  sources:[{url:"https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=meme-token&order=market_cap_desc&per_page=250&page=1&sparkline=false",requested_at:t(1500),fetched_at:t(1200)},
   {url:"https://api.coingecko.com/api/v3/coins/list?include_platform=true",requested_at:t(1100),fetched_at:t(500)}],
  entries:[{chain_id:chain,mint,name:"Exact name"}]};
 const report=buildStrategyPreview(fixture(),state,now,{classificationEvidence:ref});
 assert.deepEqual(report.classification,{reference_count:1,classified_candidate_count:1});
 assert.equal(report.top10[0].name,"Exact name");
 assert.equal(report.top10[0].classification_evidence.classification,"MEME_VERIFIED");
 assert.equal(report.top10[0].decision,"WATCH");
 assert.ok(report.top10[0].reasons.includes("RISK_EVIDENCE_MISSING"));
 assert.equal(report.paper_bookings,0);
 const different={...ref,entries:[{chain_id:chain,mint:pool,name:"Exact name"}]};
 assert.equal(buildStrategyPreview(fixture(),state,now,{classificationEvidence:different}).top10[0].classification_evidence.classification,"UNKNOWN");
 const future={...ref,fetched_at:t(-500)};
 assert.equal(buildStrategyPreview(fixture(),state,now,{classificationEvidence:future}).classification.reference_count,0);
});

test("the preview uses an independently refreshed current mark only for the exact saved pool and request",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-strategy-targeted-"));
 try{
  await new LocalPaperRuntime({dataDir:dir,evidence:{}}).initialize();
  const catalog=fixture(),[hour,prior,current]=catalog.candidates[0].market_history;
  const candidate=catalog.candidates[0];
  candidate.current_market=point(120000,1.05,40,20);
  candidate.market_history=[hour,prior,candidate.current_market];
  await writeJsonAtomic(path.join(dir,"catalog","candidates.json"),catalog);
  const sourceUrl=`https://api.dexscreener.com/latest/dex/pairs/solana/${pool}`;
  const targeted={schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,status:"PARTIAL",dispatch_status:"NOT_DISPATCHED",generated_at:t(100),
   candidates:[{asset_id:candidate.asset_id,chain_id:chain,contract_address:mint,pool_address:pool,
    attempts:[{provider_id:"dexscreener",status:"OBSERVED",request_url:sourceUrl+"/wrong",observation:{...current,source_url:sourceUrl}}]}]};
  const targetPath=path.join(dir,"opportunities","live-evidence.json");
  await writeJsonAtomic(targetPath,targeted);
  const bad=await updateStrategyPreview(dir,now);
  assert.equal(bad.targeted_updates_applied,0);
  assert.equal(bad.top10.length,0);
  targeted.candidates[0].attempts[0].request_url=sourceUrl;
  await writeJsonAtomic(targetPath,targeted);
  const input=await readStrategyCandidateInput(dir,now);
  assert.equal(input.diagnostics.targeted_updates_applied,1);
  assert.equal(input.candidates[0].market.observedAt,Date.parse(current.observed_at));
  const good=await updateStrategyPreview(dir,now);
  assert.equal(good.targeted_updates_applied,1);
  assert.equal(good.market_window_count,1);
  assert.equal(good.top10[0].decision,"WATCH");
  assert.equal(good.paper_bookings,0);
  assert.deepEqual(await readJson(path.join(dir,"catalog","candidates.json")),catalog);
 }finally{await rm(dir,{recursive:true,force:true});}
});
