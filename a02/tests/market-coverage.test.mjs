import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile,mkdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {test} from "node:test";
import {readJsonl} from "../src/storage/index.mjs";
import {buildMarketCoverage,persistMarketCoverage,readMarketCoverage} from "../src/runtime/market-coverage.mjs";

const NOW=Date.parse("2026-12-07T07:04:00.000Z");
const SOL="solana:mainnet-beta";
const ETH="eip155:1";
const iso=ms=>new Date(ms).toISOString();
const atAge=ms=>iso(NOW-ms);
const scanStartedAt=atAge(240_000);

function point(contract,age,overrides={}){
 return {chain_id:SOL,contract_address:contract,pool_address:"Pool-"+contract,source_id:"dexscreener",
  observed_at:atAge(age),received_at:atAge(age-10),price_usd:1,...overrides};
}
function candidate(contract,current,marketHistory=[]){
 const chain=current.chain_id,normalized=chain===ETH?contract.toLowerCase():contract;
 return {asset_id:chain+":"+normalized,chain_id:chain,contract_address:contract,current_market:current,market_history:marketHistory};
}
function coverage({catalogCandidates=[],acceptedObservations=[],providerReports=[]}={}){
 return buildMarketCoverage({now:NOW,scanStartedAt,catalogCandidates,acceptedObservations,providerReports});
}

test("catalog freshness uses the latest causal point of each exact asset and pool",()=>{
 const eth=point("0xAb",10,{chain_id:ETH,pool_address:undefined});
 const catalogCandidates=[
  candidate("Alpha",point("Alpha",90_000)),
  candidate("Beta",point("Beta",300_000)),
  candidate("Gamma",point("Gamma",300_001)),
  candidate("Delta",point("Delta",-1)),
  candidate("Epsilon",point("Epsilon",5,{pool_address:undefined})),
  candidate("0xAb",eth,[point("0xab",2_000,{chain_id:ETH}),point("Different",10,{chain_id:ETH})]),
  candidate("0xAb",point("0xAb",400_000,{chain_id:ETH})),
  {...candidate("Bogus",point("Bogus",10)),asset_id:"solana:not-the-asset"}
 ].values();
 const row=coverage({catalogCandidates});
 assert.equal(row.global_market_coverage,"UNKNOWN");
 assert.deepEqual(row.catalog,{
  scope:"UNIQUE_ASSETS_KNOWN_TO_LOCAL_COLLECTOR",
  freshness_basis:"LATEST_CAUSAL_EXACT_POOL_OBSERVATION",
  freshness_windows_ms:[90000,300000],freshness_windows_are_cumulative:true,
  known_assets:6,with_exact_pool:5,without_exact_pool:1,fresh_90s:2,fresh_300s:3,stale:1,
  missing_or_invalid_time:1,unusable_identity_rows:1,
  by_chain:[
   {chain_id:SOL,known_assets:5,with_exact_pool:4,without_exact_pool:1,fresh_90s:1,fresh_300s:2,stale:1,missing_or_invalid_time:1},
   {chain_id:ETH,known_assets:1,with_exact_pool:1,without_exact_pool:0,fresh_90s:1,fresh_300s:1,stale:0,missing_or_invalid_time:0}
  ],omitted_chain_groups:0
 });
});

test("accepted deliveries retain separate chain, provider and venue denominators",()=>{
 const rows=[
  point("Alpha",70_000,{dex_id:"pumpswap",pool_address:"SamePool"}),
  point("Alpha",120_000,{dex_id:"pumpswap",pool_address:"SamePool"}),
  point("Alpha",30_000,{provider_id:"geckoterminal",dex_id:"pump-fun",pool_address:"SamePool"}),
  point("0xAb",2_000,{chain_id:ETH,pool_address:"SamePool"}),
  point("0xab",-1,{chain_id:ETH,pool_address:"samepool",dex_id:" improper "}),
  point("Beta",40_000,{observed_at:undefined,pool_address:undefined}),
 ];
 const o=coverage({acceptedObservations:rows}).observations;
 assert.equal(o.scope,"ACCEPTED_LOCAL_COLLECTOR_DELIVERIES_THIS_SCAN");
 assert.equal(o.accepted,6);
 assert.equal(o.unique_assets,3);
 assert.equal(o.unique_pools,2);
 assert.equal(o.missing_pool,1);
 assert.equal(o.missing_dex,3);
 assert.equal(o.missing_or_invalid_time,2);
 assert.deepEqual(o.age,{p50_ms:30000,p95_ms:120000,max_ms:120000,valid_count:4});
 assert.equal(o.by_provider.find(row=>row.provider_id==="geckoterminal").accepted,1);
 assert.equal(o.by_chain.find(row=>row.chain_id===ETH).unique_pools,1);
 assert.deepEqual(o.by_venue.find(row=>row.provider_id==="geckoterminal"),{
  chain_id:SOL,provider_id:"geckoterminal",dex_id:"pump-fun",accepted:1,missing_pool:0,missing_dex:0,
  unusable_identity_rows:0,missing_provider:0,missing_or_invalid_time:0,unique_assets:1,unique_pools:1,
  age:{p50_ms:30000,p95_ms:30000,max_ms:30000,valid_count:1}
 });
 assert.equal(o.by_venue.find(row=>row.chain_id===ETH).dex_id,null);
});

test("provider tracking uses only attempted identities from the scan and intersects coverage",()=>{
 const a=SOL+":Alpha",b=SOL+":Beta",c=SOL+":Different",d=ETH+":0xa";
 const attempt=(asset_id,attempted_at)=>({asset_id,attempted_at});
 const row=coverage({providerReports:[
  {provider_id:"dexscreener",provider_report:{tracking:{eligible:100,deferred:97,
   attempted:[attempt(a,atAge(30_000)),attempt(a,atAge(35_000)),attempt(b,atAge(20_000)),attempt(d,atAge(240_001))],
   covered:[a,c,d,a]
  }}},
  {provider_id:"geckoterminal",tracking:{attempted:[attempt(c,atAge(10_000))]}},
  {provider_id:"stale",tracking:{attempted:[attempt(d,atAge(240_001))],covered:[d]}},
  {provider_id:"not-reported"},
 ]});
 assert.deepEqual(row.provider_tracking,[
  {provider_id:"dexscreener",scope:"PROVIDER_REPORTED_ATTEMPTED_ASSETS_THIS_SCAN",attempted_assets:2,
   covered_attempted_assets:1,unmatched_attempted_assets:1,eligible_assets:100,deferred_assets:97},
  {provider_id:"geckoterminal",scope:"PROVIDER_REPORTED_ATTEMPTED_ASSETS_THIS_SCAN",attempted_assets:1,
   covered_attempted_assets:null,unmatched_attempted_assets:null,eligible_assets:null,deferred_assets:null}
 ]);
});

test("bounded venue output retains the full known delivery count and labels omitted groups",()=>{
 const rows=Array.from({length:140},(_,i)=>point("Alpha",100,{dex_id:"dex-"+i}));
 const {observations}=coverage({acceptedObservations:rows});
 assert.equal(observations.accepted,140);
 assert.equal(observations.unique_assets,1);
 assert.equal(observations.unique_pools,1);
 assert.equal(observations.by_venue.length,128);
 assert.equal(observations.omitted_venue_groups,12);
});

test("coverage persists a compact UTC journal and reports stale or invalid status explicitly",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-market-coverage-"));
 try{
  assert.equal((await readMarketCoverage(dir,NOW)).status,"MISSING");
  const report=coverage({acceptedObservations:[point("Alpha",100)]});
  await persistMarketCoverage(dir,report);
  assert.deepEqual(await readMarketCoverage(dir,NOW),report);
  assert.deepEqual(await readJsonl(path.join(dir,"coverage","2026-12-07.jsonl")),[report]);
  assert.equal((await readMarketCoverage(dir,NOW+600_001)).status,"STALE");
  assert.equal((await readMarketCoverage(dir,NOW-1)).status,"INVALID");
  await assert.rejects(persistMarketCoverage(dir,{...report,global_market_coverage:"KNOWN"}),/MARKET_COVERAGE_INVALID_REPORT/);
  await mkdir(path.join(dir,"status"),{recursive:true});
  await writeFile(path.join(dir,"status","market-coverage.json"),"{broken");
  assert.equal((await readMarketCoverage(dir,NOW)).status,"UNAVAILABLE");
 }finally{await rm(dir,{recursive:true,force:true});}
});
