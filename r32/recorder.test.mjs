import test from 'node:test';
import assert from 'node:assert/strict';
import {replay,Recorder,readRecords,shouldWrite} from './recorder.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fresh} from './paper.mjs';
const t=1795876980000;
const row=(seq,at,kind='scan',data={})=>({version:1,mode:'PAPER_ONLY',session:'test',seq,at,kind,data});
test('window excludes future records, rejects gaps and reverse ordering',()=>{
 const args={start:t,end:t+1000,initial:fresh()};
 assert.equal(replay([row(1,t),row(2,t+1000,'toggle',{enabled:true})],args).state.enabled,false);
 assert.throws(()=>replay([row(1,t),row(3,t+1)],args),/SEQUENCE_GAP/);
 assert.throws(()=>replay([row(1,t+2),row(2,t+1)],args),/OUT_OF_ORDER/);
});

test('recorder respects explicit event time and deduplicates delayed hourly reports across midnight',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-recorder-'));
 try{
 const hour=Date.parse('2026-11-28T23:00:00Z'),at=hour+3600000+1000;
 const recorder=new Recorder(dir,{clock:()=>at+1000});await recorder.init();
 const receipt=recorder.append('feed_receipts',{at,receipts:[]});
 assert.equal(receipt.at,at);
 assert.throws(()=>recorder.append('feed_receipts',{at:'invalid'}),/INVALID_RECORD_TIME/);
 assert.throws(()=>recorder.appendHourly({at:hour+1000,hour_start:hour}),/INVALID_HOURLY_WINDOW/);
 assert.ok(recorder.appendHourly({at,hour_start:hour}));
 const restarted=new Recorder(dir,{clock:()=>at+86400000});await restarted.init();
 assert.equal(restarted.appendHourly({at:at+86400000,hour_start:hour}),null);
 assert.equal(readRecords(path.join(dir,'records')).filter(r=>r.kind==='hourly_report').length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

const mintA='A'.repeat(32),poolA='B'.repeat(32);
const market=(at,extra={})=>({pool:poolA,price_usd:100,liquidity_usd:20000,volume_1h_usd:30000,observation_kind:'DEX_SCREENER_EXACT',retrieved_at:new Date(at).toISOString(),...extra});
test('market journal thresholds, nulls, priority and restart dedup',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-market-'));let clock=t;
 try{
 let r=new Recorder(dir,{clock:()=>clock});await r.init();
 assert.ok(r.appendMarket('solana',mintA,market(clock)));
 clock+=60000;assert.equal(r.appendMarket('solana',mintA,market(clock,{price_usd:100.4})),null);
 r=new Recorder(dir,{clock:()=>clock});await r.init();assert.equal(r.appendMarket('solana',mintA,market(clock,{price_usd:100.4})),null);
 clock+=60000;assert.ok(r.appendMarket('solana',mintA,market(clock,{price_usd:100.6})));
 clock+=300000;assert.ok(r.appendMarket('solana',mintA,market(clock,{price_usd:100.6})));
 clock+=60000;const unknown=r.appendMarket('solana',mintA,market(clock,{liquidity_usd:null}));
 assert.equal(unknown.data.liquidity_usd,null);assert.equal(unknown.data.buys_5m,null);
 clock+=60000;assert.equal(r.appendMarket('solana',mintA,market(clock,{liquidity_usd:null,price_usd:200})),null);
 assert.ok(r.appendMarket('solana',mintA,market(clock,{liquidity_usd:null}),{priority:true}));
 assert.equal(r.appendMarket('solana',mintA,market(clock,{liquidity_usd:null}),{priority:true}),null);
 clock+=900000;assert.ok(r.appendMarket('solana',mintA,market(clock,{liquidity_usd:null})));
 assert.equal(r.appendMarket('solana',mintA,{...market(clock),retrieved_at:undefined}),null);
 assert.equal(r.appendMarket('solana',mintA,market(clock+1)),null);
 assert.equal(readRecords(r.dir).filter(x=>x.kind==='market').length,6);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('first discovery and judgment immutable across restart; replay counts observational events only',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-first-'));let clock=t;
 try{
 let r=new Recorder(dir,{clock:()=>clock});await r.init();
 const c={chain:'solana',address:mintA,first_seen:t,discovery_kinds:['profile']};
 const a={chain:'solana',address:mintA,action:'BUY',observed_at:new Date(t).toISOString(),quality_score:35,rank:1};
 assert.ok(r.appendFirstSeen(c));assert.ok(r.appendJudgment(2,a,null));
 clock+=1000;r=new Recorder(dir,{clock:()=>clock});await r.init();
 assert.equal(r.appendFirstSeen(c),null);assert.equal(r.appendJudgment(2,a,null),null);
 assert.ok(r.appendJudgment(3,{...a,quality_score:45},null));
 assert.ok(r.appendMarket('solana',mintA,market(clock)));
 r.append('shadow_exit',{executed:false});r.append('unknown_future_kind',{});
 const rows=readRecords(r.dir),result=replay(rows,{start:t,end:clock+1,initial:fresh()});
 assert.equal(result.counts.first_seen,1);assert.equal(result.counts.first_judged,1);
 assert.equal(result.counts.dot_judged,1);assert.equal(result.counts.market,1);assert.equal(result.counts.shadow_exit,1);
 assert.deepEqual(result.state,fresh());assert.equal(rows.find(x=>x.kind==='first_judged').data.quality_score,35);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('writer without init refuses synchronous history reconstruction',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-no-init-'));
 try{
  const r=new Recorder(dir,{clock:()=>t});
  assert.throws(()=>r.appendMarket('solana',mintA,market(t)),/INDEX_NOT_INITIALIZED_USE_INIT/);
  assert.equal(r.marketLast,null);
  assert.equal(fs.readdirSync(r.dir).length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('append before init is recovered into the shadow event index',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-pre-init-'));
 try{
  const r=new Recorder(dir,{clock:()=>t});
  const key=JSON.stringify(['position',t,'first-snapshot']);
  const row=r.append('shadow_exit',{event_key:key,executed:false});
  assert.equal(row.data.event_key,key);
  assert.equal(r.shadowKeys,undefined);
  assert.equal(readRecords(r.dir).length,1);
  await r.init();
  assert.equal(r.indexReady,true);
  assert.equal(r.hasShadowExit(key),true);
  // Remove access to journal paths: index-backed lookup must not read them.
  const original=r.dir;r.dir=path.join(dir,'nonexistent');
  assert.equal(r.hasShadowExit(key),true);
  r.dir=original;
  const restarted=new Recorder(dir,{clock:()=>t});
  await restarted.init();
  assert.equal(restarted.hasShadowExit(key),true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
