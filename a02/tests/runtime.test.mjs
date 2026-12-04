import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {MarketProviderRegistry} from "../src/adapters/provider-registry.mjs";
import {MarketCollector,PaperEngine} from "../src/runtime/index.mjs";
async function temp(){return mkdtemp(path.join(os.tmpdir(),"a02-runtime-"));}
const catalog=()=>({schema_version:"1.0.0",generated_at:"2026-11-30T09:00:00.000Z",mode:"PAPER_ONLY",candidates:[]});
const holdings=(at="2026-11-30T10:00:00.000Z")=>({schema_version:"1.0.0",generated_at:at,mode:"PAPER_ONLY",initialization_status:"INITIALIZED",positions:[]});
function fakeTransport(cat=catalog(),hold=holdings()){
 let catText=JSON.stringify(cat,null,2)+"\n",holdText=JSON.stringify(hold,null,2)+"\n";const writes=[];
 return{writes,
  async readFile(p){if(p==="catalog/candidates.json")return{path:p,content:catText,blobSha:"catalog-blob"};if(p==="portfolio/holdings.json")return{path:p,content:holdText,blobSha:"holdings-blob"};return null;},
  async writeLocalFile(p,content,options){writes.push({path:p,content,options});if(p==="catalog/candidates.json")catText=content;if(p==="portfolio/holdings.json")holdText=content;return{path:p,commitSha:"commit-test",blobSha:"blob-test",contentSha256:"hash-test",readbackVerified:true};}
 };
}
test("provider registry rejects incomplete and duplicate providers",()=>{
 const r=new MarketProviderRegistry(),p={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[];}};
 assert.equal(r.register(p),"fixture");assert.deepEqual(r.ids(),["fixture"]);assert.throws(()=>r.register(p),/already registered/i);assert.throws(()=>r.register({providerId:"broken"}),/missing/i);
});
test("collector with no providers reports UNAVAILABLE and never writes fabricated data",async()=>{
 const dir=await temp();try{
  const transport={async readFile(){throw Error("unexpected read");},async writeLocalFile(){throw Error("unexpected write");}};
  const c=new MarketCollector({providerRegistry:new MarketProviderRegistry(),transport,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:00.000Z")});
  const r=await c.runOnce();assert.equal(r.status,"UNAVAILABLE");assert.equal(r.reason,"NO_MARKET_DATA_PROVIDERS_REGISTERED");assert.equal(r.snapshots_accepted,0);assert.equal(r.publication_status,"NOT_ATTEMPTED");
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("collector records history and restores first discovery after local journal loss",async()=>{
 const d1=await temp(),d2=await temp();try{
  let remote=catalog(),blob="catalog-0",now="2026-11-30T10:00:05.000Z",observed="2026-11-30T10:00:00.000Z",price=1;
  const transport={async readFile(p){return{path:p,content:JSON.stringify(remote,null,2)+"\n",blobSha:blob};},async writeLocalFile(p,content){assert.equal(p,"catalog/candidates.json");remote=JSON.parse(content);blob="catalog-"+(Number(blob.split("-")[1])+1);return{path:p,commitSha:"commit",blobSha:blob,contentSha256:"hash",readbackVerified:true};}};
  const r=new MarketProviderRegistry();r.register({providerId:"fixture-market",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"MintA",observed_at:observed,price_usd:price,source_id:"fixture-market"}];}});
  const first=new MarketCollector({providerRegistry:r,transport,dataDir:d1,clock:()=>new Date(now)});
  assert.equal((await first.runOnce()).status,"SUCCESS");const firstSeen=remote.candidates[0].first_discovered_at;assert.equal(firstSeen,"2026-11-30T10:00:00.000Z");
  now="2026-11-30T10:02:05.000Z";observed="2026-11-30T10:02:00.000Z";price=1.2;
  const restarted=new MarketCollector({providerRegistry:r,transport,dataDir:d2,clock:()=>new Date(now)});
  assert.equal((await restarted.runOnce()).status,"SUCCESS");assert.equal(remote.candidates[0].first_discovered_at,firstSeen);assert.equal(remote.candidates[0].market_history.length,2);
  assert.equal(remote.candidates[0].market_history[1].received_at,"2026-11-30T10:02:05.000Z");
 }finally{await rm(d1,{recursive:true,force:true});await rm(d2,{recursive:true,force:true});}
});
test("engine refreshes holdings before the 300-second freshness limit and does not invent decisions",async()=>{
 const dir=await temp();try{
  const t=fakeTransport(catalog(),holdings("2026-11-30T10:00:00.000Z"));
  const e=new PaperEngine({transport:t,dataDir:dir,config:{holdings_publish_interval_seconds:240,holdings_max_age_seconds:300,max_future_clock_skew_seconds:60},clock:()=>new Date("2026-11-30T10:04:30.000Z")});
  const r=await e.runOnce();assert.equal(r.status,"MONITORING_ONLY");assert.equal(r.holdings.publication_status,"VERIFIED");assert.equal(t.writes.length,1);assert.equal(t.writes[0].path,"portfolio/holdings.json");
  const updated=JSON.parse(t.writes[0].content);assert.equal(updated.generated_at,"2026-11-30T10:04:30.000Z");assert.deepEqual(updated.positions,[]);assert.equal(updated.mode,"PAPER_ONLY");
  assert.equal("run_id" in updated,false);assert.equal("cycle_id" in updated,false);assert.equal(r.decision_mapping_status,"NOT_CONFIGURED");assert.equal(r.decisions_created,0);assert.ok(r.holdings.fresh);assert.equal(r.holdings.age_seconds,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("engine rejects Dot-4 feed whose holdings input hash does not match the current snapshot",async()=>{
 const dir=await temp();try{
  const t=fakeTransport(catalog(),holdings("2026-11-30T10:00:00.000Z"));
  const feed={schema_version:"1.0.0",run_id:"dot-4-12345678",cycle_id:"2026-11-30T10:00:00.000Z",dot_id:"dot-4",run_status:"SUCCESS",feed_content_status:"EMPTY",generated_at:"2026-11-30T10:00:10.000Z",observed_at:"2026-11-30T10:00:00.000Z",expires_at:"2026-11-30T11:30:10.000Z",input_hashes:[{path:"catalog/candidates.json",sha256:"a".repeat(64)}],sources:[],risks:[],results:{empty:true},self_report:{}};
  const read=t.readFile.bind(t);t.readFile=async p=>p==="signals/dot-4.json"?{path:p,content:JSON.stringify(feed),blobSha:"dot4"}:read(p);
  const e=new PaperEngine({transport:t,dataDir:dir,config:{holdings_publish_interval_seconds:240,holdings_max_age_seconds:300,max_future_clock_skew_seconds:60},clock:()=>new Date("2026-11-30T10:00:30.000Z")});
  const r=await e.runOnce();assert.equal(r.dot_feeds.find(x=>x.dot_id==="dot-4").status,"HOLDINGS_INPUT_MISMATCH");assert.equal(r.decisions_created,0);assert.equal(t.writes.length,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("engine rechecks Dot 4 after a holdings heartbeat changes the snapshot hash",async()=>{
 const dir=await temp();try{
  const initial=holdings("2026-11-30T10:00:00.000Z");
  const oldContent=JSON.stringify(initial,null,2)+"\n";
  const oldHash=createHash("sha256").update(oldContent,"utf8").digest("hex");
  const t=fakeTransport(catalog(),initial);
  const feed={schema_version:"1.0.0",run_id:"dot-4-12345678",cycle_id:"2026-11-30T10:00:00.000Z",dot_id:"dot-4",run_status:"SUCCESS",feed_content_status:"EMPTY",generated_at:"2026-11-30T10:03:00.000Z",observed_at:"2026-11-30T10:03:00.000Z",expires_at:"2026-11-30T11:33:00.000Z",input_hashes:[{path:"portfolio/holdings.json",sha256:oldHash}],sources:[],risks:[],results:{empty:true},self_report:{}};
  const read=t.readFile.bind(t);
  t.readFile=async p=>p==="signals/dot-4.json"?{path:p,content:JSON.stringify(feed),blobSha:"dot4-blob"}:read(p);
  const e=new PaperEngine({transport:t,dataDir:dir,config:{holdings_publish_interval_seconds:240,holdings_max_age_seconds:300,max_future_clock_skew_seconds:60},clock:()=>new Date("2026-11-30T10:04:30.000Z")});
  const result=await e.runOnce();
  assert.equal(result.holdings.publication_status,"VERIFIED");
  assert.equal(result.dot_feeds.find(x=>x.dot_id==="dot-4").status,"HOLDINGS_INPUT_MISMATCH");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector preserves provider field coverage and bounded chain evidence without a false NOT_CONFIGURED run status",async()=>{
 const dir=await temp();try{
  let remote=catalog();
  const transport={async readFile(p){return p==="catalog/candidates.json"?{path:p,content:JSON.stringify(remote,null,2)+String.fromCharCode(10),blobSha:"catalog-0"}:null;},
   async writeLocalFile(p,content){remote=JSON.parse(content);return{path:p,commitSha:"commit",blobSha:"blob",contentSha256:"hash",readbackVerified:true};}};
  const provider={providerId:"fixture-provider",async getHealth(){return{status:"AVAILABLE"};},
   async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"MintCoverage",observed_at:"2026-11-30T10:00:00.000Z",received_at:"2026-11-30T10:00:03.000Z",price_usd:1,buys_5m:8,sells_5m:3,unique_buyers_5m:6,unique_sellers_5m:2,data_quality:{observation_time_basis:"REQUEST_STARTED_AT",unique_addresses_5m:"DATENFELD_FEHLT",unique_sellers_5m:"DATENFELD_FEHLT"}}];},
   getLastReport(){return{status:"PARTIAL",data_fields:{unique_addresses_5m:"DATENFELD_FEHLT"},issues:[],quota:[{source_id:"fixture",remaining:9}]};}};
  const chain={chainId:"solana:mainnet-beta",providerId:"fixture-chain",async getHealth(){return{health:"AVAILABLE",status:"AVAILABLE",slot:42};},
   async getCapabilities(){return{token_info:"UNAVAILABLE",holders:"UNAVAILABLE"};},async getTokenInfo(){return{status:"SUPPORTED",supply_raw:"1000",decimals:0};},
   async getHolders(){return{status:"PARTIAL",unique_owner_count:3,coverage_complete:false};},getQuotaReport(){return[{source_id:"fixture-chain",remaining:8}];}};
  const collector=new MarketCollector({providerRegistry:{list:()=>[provider]},chainRegistry:{get:id=>id===chain.chainId?chain:null},
   transport,dataDir:dir,config:{runtime:{chain_checks_per_run:1,chain_evidence_refresh_seconds:900}},clock:()=>new Date("2026-11-30T10:00:05.000Z")});
  const result=await collector.runOnce();
  assert.equal(result.status,"PARTIAL");assert.notEqual(result.status,"NOT_CONFIGURED");
  assert.ok(result.data_field_gaps.some(x=>x.field==="unique_addresses_5m"&&x.status==="DATENFELD_FEHLT"));
  assert.ok(result.data_field_gaps.some(x=>x.field==="unique_sellers_5m"&&x.status==="DATENFELD_FEHLT"));
  assert.equal(remote.candidates[0].market_history[0].received_at,"2026-11-30T10:00:03.000Z");
  assert.equal(remote.candidates[0].market_history[0].unique_buyers_5m,6);
  assert.equal(remote.candidates[0].chain_evidence.status,"PARTIAL");
  assert.equal(remote.candidates[0].identity_status,"TECHNICALLY_VERIFIED");
  assert.equal(remote.candidates[0].capabilities.holders,"UNAVAILABLE");
  assert.equal(remote.candidates[0].chain_evidence.holders.risk_input_status,"UNAVAILABLE");
  assert.equal(remote.candidates[0].chain_evidence.holders.data_fields.concentration,"UNVERWERTBAR");
  assert.equal(remote.candidates[0].chain_evidence.holders.coverage_complete,false);
  assert.ok(result.source_quotas.some(q=>q.source_id==="fixture-chain"));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector strips legacy false COMPLETE and stale concentration from untouched catalog entries",async()=>{
 const dir=await temp();try{
  const time="2026-11-30T10:00:00.000Z";
  const old=(id,verified)=>({schema_version:"1.0.0",chain_id:"solana:mainnet-beta",contract_address:id,asset_id:"solana:mainnet-beta:"+id,first_discovered_at:time,last_seen_at:time,identity_status:"TECHNICALLY_VERIFIED",chain_health:"AVAILABLE",capabilities:{holders:"SUPPORTED",token_info:"SUPPORTED"},lifecycle_status:"DISCOVERED",market_history:[],sources:[],chain_evidence:{status:"SUPPORTED",checked_at:time,holders:{status:"SUPPORTED",coverage_complete:true,coverage_status:"COMPLETE",checked_at:time,max_owner_share_observed_pct:0.01,top_10_owner_share_observed_pct:0.1,data_fields:{concentration:"SUPPORTED"},...(verified?{coverage_contract:"HELIUS_EMPTY_PAGE_RECONCILED_V1",pagination_end_observed:true,supply_reconciled:true,risk_input_status:"AVAILABLE"}:{})}}});
  const transport=fakeTransport({...catalog(),candidates:[old("LegacyMint",false),old("StaleMint",true)]});
  const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"FreshMint",price_usd:1,observed_at:"2026-11-30T10:20:00.000Z"}];}};
  const collector=new MarketCollector({providerRegistry:{list:()=>[provider]},transport,dataDir:dir,clock:()=>new Date("2026-11-30T10:20:00.000Z")});
  await collector.runOnce();
  const out=JSON.parse(transport.writes[0].content);
  for(const id of ["LegacyMint","StaleMint"]){
   const c=out.candidates.find(x=>x.contract_address===id);
   assert.equal(c.capabilities.holders,"UNAVAILABLE");
   assert.equal(c.chain_evidence.holders.risk_input_status,"UNAVAILABLE");
   assert.equal(c.chain_evidence.holders.max_owner_share_observed_pct,undefined);
   assert.equal(c.chain_evidence.holders.data_fields.concentration,"UNVERWERTBAR");
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector persists tracking attempts without inventing price history and passes known candidates to providers",async()=>{
 const dir=await temp();try{
  let stage=0,now="2026-11-30T10:00:00.000Z";
  const t=fakeTransport();const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots({tracked_candidates}){if(stage===0)return[{chain_id:"solana:mainnet-beta",contract_address:"MintTracking",observed_at:now,price_usd:1,buys_5m:2,sells_5m:3,pool_address:"Pool"}];assert.equal(tracked_candidates[0].contract_address,"MintTracking");return[];},getLastReport(){return stage===0?{}:{tracking:{attempted:[{asset_id:"solana:mainnet-beta:MintTracking",attempted_at:now}],covered:[],deferred:0}};}};
  const collector=new MarketCollector({providerRegistry:{list:()=>[provider]},transport:t,dataDir:dir,clock:()=>new Date(now)});
  await collector.runOnce();stage=1;now="2026-11-30T10:01:00.000Z";const result=await collector.runOnce();
  const out=JSON.parse(t.writes.at(-1).content).candidates[0];
  assert.equal(result.snapshots_accepted,0);assert.equal(result.tracking_updates,1);assert.equal(out.market_history.length,1);assert.equal(out.last_seen_at,"2026-11-30T10:00:00.000Z");assert.equal(out.tracking.fixture.last_attempt_at,now);assert.equal(out.current_market.transactions_5m,5);assert.equal(out.current_market.pool_address,"Pool");
 }finally{await rm(dir,{recursive:true,force:true});}
});

import {readFile as readScreenFile} from "node:fs/promises";
test("collector writes a full local opportunity screen and never dispatches a preview",async()=>{
 const dir=await temp();try{
  const tr=fakeTransport(),registry=new MarketProviderRegistry();
  registry.register({providerId:"fixture-market",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"MintA",source_id:"fixture-market",pool_address:"pool-a",observed_at:"2026-11-30T10:00:00.000Z",price_usd:1,liquidity_usd:1000,volume_5m_usd:50,buys_5m:4,sells_5m:1}];}});
  const r=await new MarketCollector({providerRegistry:registry,transport:tr,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:05.000Z")}).runOnce();
  assert.equal(r.opportunity_screen.status,"SCREENED");assert.equal(r.opportunity_screen.counts.screened,1);
  const preview=JSON.parse(await readScreenFile(path.join(dir,"opportunities","preview.json"),"utf8"));
  assert.equal(preview.dispatch_status,"NOT_DISPATCHED");assert.equal(preview.no_trade,true);assert.equal(preview.candidate_count,1);assert.equal(tr.writes.length,1);assert.equal(tr.writes[0].path,"catalog/candidates.json");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("targeted refresh is isolated from canonical writes and failure is visible",async()=>{
 const dir=await temp();try{
  const tr=fakeTransport(),registry=new MarketProviderRegistry();
  registry.register({providerId:"fixture-market",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"MintA",source_id:"fixture-market",pool_address:"PoolA",observed_at:"2026-11-30T10:00:00.000Z",price_usd:1,liquidity_usd:1000,volume_5m_usd:50,buys_5m:4,sells_5m:1}];}});
  let seen;
  const refresher={maxTargets:3,async refresh(targets){seen=targets;throw Error("fixture unavailable");}};
  const r=await new MarketCollector({providerRegistry:registry,transport:tr,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:05.000Z"),opportunityRefresher:refresher}).runOnce();
  assert.equal(seen.length,1);assert.equal(seen[0].pool_address,"PoolA");assert.equal(r.opportunity_screen.status,"SCREENED");assert.equal(r.opportunity_screen.live_refresh.status,"ERROR");assert.equal(tr.writes.length,1);
  const f=JSON.parse(await readScreenFile(path.join(dir,"opportunities","live-evidence.json"),"utf8"));
  assert.equal(f.status,"ERROR");assert.equal(f.no_trade,true);assert.deepEqual(f.candidates,[]);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector preserves local evidence and reports failed publication without claiming verified GitHub write",async()=>{
 const dir=await temp();try{
  const time="2026-11-30T10:00:00.000Z";
  const tr=fakeTransport();
  const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return[{chain_id:"solana:mainnet-beta",contract_address:"MintA",pool_address:"PoolA",observed_at:time,price_usd:1,liquidity_usd:50000,volume_5m_usd:1000,buys_5m:20,sells_5m:5}];}};
  const opts={providerRegistry:{list:()=>[provider]},transport:tr,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:05.000Z")};
  await new MarketCollector(opts).runOnce();
  const old=JSON.parse((await tr.readFile("catalog/candidates.json")).content);
  const remoteBytes=tr.writes[0].content;
  assert.equal(remoteBytes,JSON.stringify(old)+"\n");
  tr.writeLocalFile=async()=>{throw Object.assign(Error("GITHUB_API_ERROR:422"),{code:"GITHUB_API_ERROR",status:422,details:{method:"PUT"}});};
  let targets=null;
  const refresher={maxTargets:3,async refresh(t){targets=t;return{status:"PARTIAL",generated_at:time,counts:{},candidates:[]};}};
  const out=await new MarketCollector({...opts,opportunityRefresher:refresher}).runOnce();
  assert.equal(out.status,"PARTIAL");assert.equal(out.publication_status,"FAILED");assert.equal(out.last_error.http_status,422);assert.equal(out.last_error.details.method,"PUT");
  assert.ok(Array.isArray(targets));assert.equal(targets[0].asset_id,"solana:mainnet-beta:MintA");
  assert.equal(out.opportunity_screen.live_refresh.status,"PARTIAL");assert.equal((await tr.readFile("catalog/candidates.json")).content,remoteBytes);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector recovers candidates from local index after a failed catalog write and restart",async()=>{
 const dir=await temp();try{
  const time="2026-11-30T10:00:00.000Z",tr=fakeTransport();
  const write=tr.writeLocalFile.bind(tr);tr.writeLocalFile=async()=>{throw Object.assign(Error("GITHUB_API_ERROR:422"),{status:422});};
  let active=true;
  const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){return active?[{chain_id:"solana:mainnet-beta",contract_address:"RecoveredMint",pool_address:"PoolA",observed_at:time,price_usd:1,liquidity_usd:50000}]:[];}};
  const opts={providerRegistry:{list:()=>[provider]},transport:tr,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:05.000Z")};
  const first=await new MarketCollector(opts).runOnce();assert.equal(first.publication_status,"FAILED");
  assert.equal(JSON.parse((await tr.readFile("catalog/candidates.json")).content).candidates.length,0);
  await rm(path.join(dir,"catalog","candidates.json"),{force:true});active=false;tr.writeLocalFile=write;
  const second=await new MarketCollector(opts).runOnce();assert.equal(second.publication_status,"VERIFIED");assert.equal(second.local_catalog_recovered,true);
  assert.equal(JSON.parse((await tr.readFile("catalog/candidates.json")).content).candidates[0].contract_address,"RecoveredMint");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("local market shadow is persisted before GitHub publication and survives upload failure without trade authority",async()=>{
 const dir=await temp();try{
  const time=Date.parse("2026-11-30T10:00:00.000Z"),t=s=>new Date(time+s*1000).toISOString();
  const chain="eip155:1",address="0x000000000000000000000000000000000000000a",id=chain+":"+address;
  const tr=fakeTransport();let verifiedBeforeWrite=false;
  tr.writeLocalFile=async(p)=>{
   assert.equal(p,"catalog/candidates.json");
   const local=JSON.parse(await readScreenFile(path.join(dir,"opportunities","local-market-shadow.json"),"utf8"));
   assert.equal(local.no_trade,true);assert.equal(local.trade_status,"BLOCKED_RESEARCH_PILOT");
   assert.equal(local.counts.lead_assets,1);assert.equal(local.leads[0].asset_id,id);verifiedBeforeWrite=true;
   throw Object.assign(Error("GITHUB_API_ERROR:422"),{code:"GITHUB_API_ERROR",status:422});
  };
  const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){
   return [[-180,10,2,1],[-120,20,5,1.01],[-30,100,20,1.05]].map(([s,v,b,price])=>({chain_id:chain,contract_address:address,pool_address:"PoolA",observed_at:t(s),received_at:t(s+1),source_id:"fixture",price_usd:price,liquidity_usd:10000,volume_5m_usd:v,buys_5m:b,sells_5m:1}));
  }};
  const result=await new MarketCollector({providerRegistry:{list:()=>[provider]},transport:tr,dataDir:dir,clock:()=>new Date(time)}).runOnce();
  assert.equal(verifiedBeforeWrite,true);assert.equal(result.publication_status,"FAILED");assert.equal(result.local_market_shadow.status,"OBSERVATION_ONLY");assert.equal(result.local_market_shadow.no_trade,true);
  assert.equal(JSON.parse((await tr.readFile("catalog/candidates.json")).content).candidates.length,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});


test("collector continues real local sampling during catalog read outage and never dispatches unbound evidence",async()=>{
 const dir=await temp();try{
  let now="2026-11-30T10:00:05.000Z",active=true,outage=true,calls=0,writes=0,seen=[];
  const tr=fakeTransport(),read=tr.readFile.bind(tr),write=tr.writeLocalFile.bind(tr);
  tr.readFile=async p=>{if(outage&&p==="catalog/candidates.json")throw Object.assign(Error("fixture GitHub outage"),{code:"GITHUB_API_ERROR",status:503});return read(p);};
  tr.writeLocalFile=async(...args)=>{writes++;return write(...args);};
  const provider={providerId:"fixture-market",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){calls++;return active?[{chain_id:"solana:mainnet-beta",contract_address:"MintA",source_id:"fixture-market",pool_address:"PoolA",observed_at:now,price_usd:1,liquidity_usd:50000,volume_5m_usd:1000,buys_5m:20,sells_5m:5}]:[];}};
  const refresher={maxTargets:3,async refresh(targets){seen=targets;return{schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,dispatch_status:"NOT_DISPATCHED",status:"PARTIAL",generated_at:now,counts:{},candidates:[]};}};
  const opts={providerRegistry:{list:()=>[provider]},transport:tr,dataDir:dir,clock:()=>new Date(now),opportunityRefresher:refresher};
  const first=await new MarketCollector(opts).runOnce();
  assert.equal(first.status,"PARTIAL");assert.equal(first.catalog_read_status,"FAILED");assert.equal(first.publication_status,"FAILED");assert.equal(first.last_error.http_status,503);
  assert.equal(first.snapshots_accepted,1);assert.equal(calls,1);assert.equal(writes,0);assert.equal(seen[0].asset_id,"solana:mainnet-beta:MintA");
  const local=JSON.parse(await readScreenFile(path.join(dir,"catalog","candidates.json"),"utf8"));
  assert.equal(local.candidates.length,1);assert.equal(local.mode,"PAPER_ONLY");
  const live=JSON.parse(await readScreenFile(path.join(dir,"opportunities","live-evidence.json"),"utf8"));
  assert.equal(live.dispatch_status,"LOCAL_ONLY");assert.equal(live.no_trade,true);
  outage=false;active=false;now="2026-11-30T10:01:05.000Z";
  const second=await new MarketCollector(opts).runOnce();
  assert.equal(second.catalog_read_status,"VERIFIED");assert.equal(second.publication_status,"VERIFIED");assert.equal(calls,2);assert.equal(writes,1);
  assert.equal(JSON.parse((await tr.readFile("catalog/candidates.json")).content).candidates[0].asset_id,"solana:mainnet-beta:MintA");
  assert.notEqual(JSON.parse(await readScreenFile(path.join(dir,"opportunities","live-evidence.json"),"utf8")).dispatch_status,"LOCAL_ONLY");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("collector treats an invalid remote catalog as unavailable without overwriting it",async()=>{
 const dir=await temp();try{
  let called=0,writes=0;
  const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(){called++;return[];}};
  const transport={async readFile(){return{content:'{"mode":"LIVE","candidates":[]}',blobSha:"invalid"};},async writeLocalFile(){writes++;throw Error("unexpected write");}};
  const c=new MarketCollector({providerRegistry:{list:()=>[provider]},transport,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:05.000Z")});
  const result=await c.runOnce();assert.equal(called,1);assert.equal(writes,0);assert.equal(result.catalog_read_status,"FAILED");assert.equal(result.publication_status,"FAILED");assert.equal(result.status,"ERROR");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("holdings heartbeat survives missing or failed catalog; no obsolete feed read before renewal",async()=>{
 for(const failure of ["MISSING","ERROR"]){
  const dir=await temp();try{
   const t=fakeTransport(catalog(),holdings("2026-11-30T09:00:00.000Z")),read=t.readFile.bind(t),calls=[];
   t.readFile=async p=>{calls.push(p);if(p==="catalog/candidates.json"){assert.equal(t.writes.length,1);const status=JSON.parse(await (await import("node:fs/promises")).readFile(path.join(dir,"status","engine.json"),"utf8"));assert.equal(status.holdings.publication_status,"VERIFIED");assert.equal(status.status,"LEGACY_MONITOR_PENDING");if(failure==="ERROR")throw Object.assign(Error("fixture"),{code:"GITHUB_API_ERROR"});return null;}return read(p);};
   const e=new PaperEngine({transport:t,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:00.000Z")});
   const result=await e.runOnce();assert.equal(result.status,"BLOCKED");assert.equal(result.reason,failure==="ERROR"?"GITHUB_API_ERROR":"CANDIDATE_CATALOG_MISSING");assert.equal(result.holdings.publication_status,"VERIFIED");assert.equal(result.candidate_count,null);assert.equal(result.decisions_created,0);assert.deepEqual(calls,["portfolio/holdings.json","catalog/candidates.json"]);assert.equal(JSON.parse(t.writes[0].content).generated_at,"2026-11-30T10:00:00.000Z");
  }finally{await rm(dir,{recursive:true,force:true});}
 }
});
