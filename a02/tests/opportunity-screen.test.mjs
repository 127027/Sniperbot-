import test from "node:test";
import assert from "node:assert/strict";
import {screenOpportunityCatalog,selectOpportunityBatch,buildMarketEvidenceBatch} from "../src/core/opportunity-screen.mjs";
const now=Date.parse("2026-12-01T12:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString();
const chain="solana:mainnet-beta";
const point=(id,s,v,b,price=1,source="dexscreener",pool="pool-a")=>({chain_id:chain,contract_address:id,source_id:source,pool_address:pool,observed_at:t(s),received_at:t(s+1),price_usd:price,liquidity_usd:10000,volume_5m_usd:v,buys_5m:b,sells_5m:1});
const c=(id,points)=>({asset_id:chain+":"+id,chain_id:chain,contract_address:id,identity_status:"UNCONFIRMED",first_discovered_at:t(-600),market_history:points});
const cat=(...candidates)=>({mode:"PAPER_ONLY",candidates});
const lead=id=>c(id,[point(id,-180,10,2),point(id,-120,20,5,1.02),point(id,-30,100,20,1.05)]);
test("screens every catalog candidate, no identity gate for discovery leads",()=>{
 const catalog=cat(lead("A"),c("B",[point("B",-600,100,20)]),c("C",[point("C",-20,10,3)]),c("D",[]));
 const s=screenOpportunityCatalog(catalog,{nowMs:now});
 assert.equal(s.counts.total,4);assert.equal(s.counts.screened,4);assert.equal(s.counts.demand_leads,1);assert.equal(s.counts.exploration_leads,1);assert.equal(s.counts.refresh_required,2);assert.equal(s.global_market_coverage,"UNKNOWN");assert.equal(s.no_trade,true);
 assert.ok(s.rows[0].gaps.includes("IDENTITY_UNCONFIRMED"));
});
test("no hindsight from observations received later and no price-only lead",()=>{
 const p=point("A",-5,999,999,3);p.received_at=t(1);
 const s=screenOpportunityCatalog(cat(c("A",[point("A",-120,10,2,1),point("A",-30,10,2,4),p])),{nowMs:now});
 assert.equal(s.rows[0].latest_observed_at,t(-30));assert.equal(s.counts.demand_leads,0);
});
test("rotation reservation and distinct source/pool evidence",()=>{
 const a=lead("A");a.market_history.push(point("A",-15,120,21,1.06,"geckoterminal","pool-a"),point("A",-10,100,10,1.05,"dexscreener","pool-a"));
 const catalog=cat(a,lead("B"),lead("C"),c("D",[point("D",-20,0,0)]),c("E",[point("E",-700,1,1)]));
 const s=screenOpportunityCatalog(catalog,{nowMs:now});
 const batch=selectOpportunityBatch(s,{limit:3,lastDispatched:{[chain+":A"]:t(-1),[chain+":B"]:t(-2),[chain+":C"]:t(-3)}});
 assert.equal(batch.selected.length,3);assert.ok(batch.rotation_selected>=1);assert.ok(batch.selected.includes(chain+":D"));assert.ok(!batch.selected.includes(chain+":E"));
 const evidence=buildMarketEvidenceBatch(catalog,s,{selected:[chain+":A"]});
 assert.equal(evidence.candidates[0].source_series.length,2);assert.equal(evidence.candidates[0].source_independence,"UNVERIFIED");assert.equal(evidence.no_trade,true);
 assert.ok(evidence.candidates[0].source_series.every(x=>x.points.every(p=>p.source_id===x.source_id&&p.pool_address==="pool-a")));
});
test("different pool does not count as corroborating source; stale source remains labeled",()=>{
 const a=lead("A");a.market_history.push(point("A",-500,10,2,1,"geckoterminal"),point("A",-25,10,2,1,"other","pool-b"),point("A",-10,100,20,1.1));
 const catalog=cat(a),s=screenOpportunityCatalog(catalog,{nowMs:now}),e=buildMarketEvidenceBatch(catalog,s,{selected:[chain+":A"]});
 assert.equal(s.rows[0].source_count,1);assert.equal(e.candidates[0].source_series.length,2);assert.equal(e.candidates[0].source_series.find(x=>x.source_id==="geckoterminal").fresh,false);
});
test("reject duplicates and stale evidence selection",()=>{
 const a=lead("A"),catalog=cat(a),s=screenOpportunityCatalog(catalog,{nowMs:now});
 assert.throws(()=>screenOpportunityCatalog(cat(a,a),{nowMs:now}),/IDENTITY/);
 assert.throws(()=>buildMarketEvidenceBatch(catalog,s,{selected:[a.asset_id,a.asset_id]}),/SELECTION/);
 assert.throws(()=>buildMarketEvidenceBatch(cat(c("A",[point("A",-900,10,2)])),s,{selected:[a.asset_id]}),/STALE/);
});

test("thin pools remain visible but cannot consume targeted research slots",()=>{
 const thin=lead("A");for(const p of thin.market_history)p.liquidity_usd=9;
 const healthy=lead("Z"),catalog=cat(thin,healthy),s=screenOpportunityCatalog(catalog,{nowMs:now});
 assert.equal(s.counts.screened,2);assert.equal(s.counts.thin_pool_watch,1);
 assert.equal(s.rows[0].lane,"THIN_POOL_WATCH");assert.deepEqual(selectOpportunityBatch(s,{limit:3}).selected,[healthy.asset_id]);
 assert.throws(()=>buildMarketEvidenceBatch(catalog,s,{selected:[thin.asset_id]}),/EVIDENCE_ASSET_INVALID/);
 thin.market_history.push({...thin.market_history.at(-1),observed_at:t(-5),received_at:t(-4),liquidity_usd:2000});
 assert.notEqual(screenOpportunityCatalog(cat(thin),{nowMs:now}).rows[0].lane,"THIN_POOL_WATCH");
});
test("zero-to-positive volume and buys qualify as lead without fabricated percent",()=>{
 const a=c("Z",[point("Z",-180,0,0),point("Z",-90,0,0),point("Z",-5,200,20,1.02)]);
 const s=screenOpportunityCatalog(cat(a),{nowMs:now});assert.equal(s.rows[0].lane,"DEMAND_LEAD");assert.equal(s.rows[0].priority_features.volume_change_percent,null);
});
test("catalog external verification preserved; technical verification not external",()=>{
 const a=lead("A"),b=lead("B");a.identity_status="EXTERNALLY_VERIFIED";b.identity_status="TECHNICALLY_VERIFIED";
 const s=screenOpportunityCatalog(cat(a,b),{nowMs:now});
 assert.equal(s.rows[0].identity_status,"EXTERNALLY_VERIFIED");assert.ok(!s.rows[0].gaps.includes("IDENTITY_UNCONFIRMED"));
 assert.ok(s.rows[1].gaps.includes("EXTERNAL_IDENTITY_UNCONFIRMED"));
});

test("a fresh one-point second provider does not erase a same-pool demand lead",()=>{
 const a=lead("A");a.market_history.push(point("A",-5,1,1,1.05,"geckoterminal","pool-a"));
 const s=screenOpportunityCatalog(cat(a),{nowMs:now});assert.equal(s.rows[0].lane,"DEMAND_LEAD");assert.equal(s.rows[0].priority_source_id,"dexscreener");assert.equal(s.rows[0].source_count,2);
});
test("stale or different-pool lead is not borrowed for current pool priority",()=>{
 const a=lead("A");a.market_history.push(point("A",-5,1,1,1,"geckoterminal","pool-b"));
 const b=c("B",[point("B",-500,10,2),point("B",-310,100,20,1.02),point("B",-5,1,1,1.02,"geckoterminal","pool-a")]);
 const s=screenOpportunityCatalog(cat(a,b),{nowMs:now});assert.ok(s.rows.every(r=>r.lane!=="DEMAND_LEAD"));
});
test("zero-to-positive flags survive the screening report",()=>{
 const a=c("Z",[point("Z",-180,0,0),point("Z",-90,0,0),point("Z",-5,200,20,1.02)]);
 const r=screenOpportunityCatalog(cat(a),{nowMs:now}).rows[0];assert.equal(r.priority_features.volume_zero_to_positive,true);assert.equal(r.priority_features.buys_zero_to_positive,true);assert.equal(r.priority_features.volume_change_percent,null);
});
