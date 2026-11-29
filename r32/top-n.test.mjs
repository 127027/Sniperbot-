import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Pilot} from './runtime.mjs';
import {buildTopN,rankVerdict,TOP_N_EXIT_ENABLED} from './top-n.mjs';
import {readRecords} from './recorder.mjs';
const t=Date.parse('2026-11-29T12:00:00Z');
const addresses=[...'123456789ABCDEFGHJKLMNPQRSTUVWXYZ'].slice(0,20).map(c=>c.repeat(32));
const pool='z'.repeat(32);
function fixture(now,version=1,count=11){
 const iso=new Date(now).toISOString();
 const candidates=addresses.map(address=>({chain:'solana',address,market_stale:false,market:{pool,observation_kind:'DEX_SCREENER_EXACT',retrieved_at:iso,price_usd:1,liquidity_usd:50000,volume_1h_usd:50000,buys_5m:30,sells_5m:10}}));
 candidates[19].market.volume_1h_usd=1e12;
 const feeds=[1,2,3].map(dot=>({expected_dot:dot,sha:String(version*3+dot).padStart(40,'0'),transport_status:'FETCHED',read_at:iso,feed:{version:1,mode:'PAPER_ONLY',dot,run_at:iso,advisories:addresses.slice(0,count).filter((_,i)=>i%3===dot-1).map(address=>({chain:'solana',address,mode:'PAPER_ONLY',action:'BUY',rank:1,observed_at:iso,expires_at:new Date(now+3600000).toISOString(),thesis:'fixture',sources:['https://example.org/source'],risks:[],address_confirmation_strength:'TWO_INDEPENDENT',quality_score:address===addresses[10]?1:90}))}}));
 return {candidates,feeds,now};
}
test('shadow ranking completeness, priority, freshness, and disabled execution',()=>{
 const f=fixture(t),s=buildTopN(f);
 assert.equal(TOP_N_EXIT_ENABLED,false);assert.equal(s.complete,true);assert.equal(s.entries.length,20);assert.equal(s.judged_candidates,11);
 assert.equal(s.entries[10].address,addresses[10]);assert.equal(s.entries[10].rank,11);
 assert.equal(s.entries.find(e=>e.address===addresses[19]).judged,false);
 assert.equal(rankVerdict(s,{chain:'solana',address:s.entries[0].address},t).verdict,'IN');
 assert.equal(rankVerdict(s,{chain:'solana',address:'y'.repeat(32)},t).verdict,'UNKNOWN');
 assert.equal(rankVerdict(s,{chain:'solana',address:addresses[10]},t+300001).verdict,'UNKNOWN');
 assert.equal(buildTopN(fixture(t,1,7)).complete,false);
 assert.equal(buildTopN({...f,feeds:f.feeds.slice(0,2)}).complete,false);
 assert.equal(buildTopN({...f,candidates:f.candidates.slice(0,19)}).complete,false);
 assert.notEqual(buildTopN(fixture(t+60000,2)).snapshot_id,s.snapshot_id);
});
test('shadow confirmation persists, same feeds cannot confirm, fresh second snapshot journals price without a trade',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-shadow-'));let now=t;
 try{
 let f=fixture(now),bot;
 const opts={dir,clock:()=>now,readSignals:async()=>f.feeds};
 const address=addresses[10],position={id:'solana:'+address,chain:'solana',address,at:new Date(t).toISOString(),amount:5000,model:'QUOTED_PAPER_USDC_USD_PARITY'};
 function market(){for(const c of f.candidates)bot.scanner.universe.set(c.address,{...c,last_refresh:now});bot.recorder.appendMarket('solana',address,f.candidates[10].market,{priority:true});}
 const events=()=>readRecords(path.join(dir,'records')).filter(r=>r.kind==='shadow_exit');
 bot=new Pilot(opts);await bot.init();bot.save({...bot.state,cash:45000,positions:[position]});market();await bot.signals();
 const first=bot.topNTick();assert.equal(first.complete,true);assert.equal(bot.state.positions[0].left_topn_id,first.snapshot_id);assert.equal(events().length,0);
 bot=new Pilot(opts);await bot.init();assert.equal(bot.state.positions[0].left_topn_id,first.snapshot_id);
 now+=60000;f={...fixture(now),feeds:f.feeds};market();await bot.signals();
 assert.equal(bot.topNTick().snapshot_id,first.snapshot_id);assert.equal(events().length,0);
 now+=60000;f=fixture(now,2);market();await bot.signals();
 const before=structuredClone(bot.state);const second=bot.topNTick();assert.notEqual(second.snapshot_id,first.snapshot_id);
 assert.equal(events().length,1);assert.equal(events()[0].data.executed,false);assert.equal(events()[0].data.price_usd,1);
 assert.equal(events()[0].data.market_retrieved_at,new Date(now).toISOString());assert.deepEqual(bot.state,before);
 bot.topNTick();assert.equal(events().length,1);
 now+=60000;f=fixture(now,3);f.feeds.find(x=>x.feed.advisories.some(a=>a.address===address)).feed.advisories.find(a=>a.address===address).quality_score=100;
 market();await bot.signals();bot.topNTick();assert.equal(bot.state.positions[0].left_topn_id,undefined);
 assert.equal(bot.state.cash,45000);assert.deepEqual(bot.state.history,[]);assert.equal(events().length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
