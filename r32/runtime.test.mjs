import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Pilot,narrativeMap,gatedFetch,feedReceipt} from './runtime.mjs';
import {USDC} from './providers.mjs';
import {RISK_SCOPE} from './risk.mjs';
import {readRecords,replay} from './recorder.mjs';
const now=Date.parse('2026-11-28T14:00:00Z'),at=new Date(now).toISOString(),a='A'.repeat(32);
const fx={status:'DAILY_REFERENCE_NOT_LIVE_FX',usd_per_eur:1,reference_date:'2026-11-27',retrieved_at:at};
const route=(i,o,amount,out)=>({input_mint:i,output_mint:o,in_raw:amount,out_raw:out,retrieved_at:at,status:'QUOTED_NOT_EXECUTED'});
const feed={mode:'PAPER_ONLY',leads:[{chain:'solana',address:a,meme_classification:'MEME',classification_source:'https://example.org/token/'+a,classification_reason:'fixture parody',observed_at:at}]};
test('explicit sourced narrative only; expired and old generic leads rejected',()=>{
 assert.equal(narrativeMap(feed,now).size,1);
 assert.equal(narrativeMap(feed,now+3600001).size,0);
 assert.equal(narrativeMap({mode:'PAPER_ONLY',leads:[{chain:'solana',address:a,reason:'DATA_GAP',observed_at:at}]},now).size,0);
});
test('fixture discovery -> narrative -> risk -> route -> buy -> pause -> exit -> restart',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-pilot-'));
 try{
 const p='C'.repeat(32);
 const pair={chainId:'solana',baseToken:{address:a,symbol:'FIXTURE'},pairAddress:p,priceUsd:'0.01',
 liquidity:{usd:50000},volume:{h1:90000},pairCreatedAt:now-3600000,txns:{m5:{buys:30,sells:10}},priceChange:{h1:40}};
 const f=async url=>({ok:true,status:200,json:async()=>url.includes('geckoterminal')?
 {data:[{relationships:{base_token:{data:{id:'solana_'+a}}}}]}:url.includes('/tokens/v1/')?[pair]:[]});
 // Inject direct fixture Scanner to avoid wall-clock provider throttles in tests.
 const {Scanner}=await import('./scanner.mjs');
 const opts={dir,clock:()=>now,scanner:new Scanner({fetcher:f,clock:()=>now}),readNarratives:async()=>feed,
 getFx:async()=>fx,inspect:async()=>({chain:'solana',address:a,risk:'PASS',scope:RISK_SCOPE,observed_at:at}),
 quoteRoundtrip:async(addr,raw)=>({chain:'solana',address:addr,mode:'PAPER_ONLY',route_evidence:'BIDIRECTIONAL_QUOTED',
 buy:route(USDC,addr,raw,'1000000'),sell:route(addr,USDC,'1000000','49000000')}),
 quoteExit:async()=>route(a,USDC,'1000000','35000000')};
 opts.readSignals=async()=>[{expected_dot:1,feed:{version:1,mode:'PAPER_ONLY',dot:1,run_at:at,advisories:[{mode:'PAPER_ONLY',chain:'solana',address:a,action:'BUY',observed_at:at,expires_at:new Date(now+3600000).toISOString(),rank:1,address_confirmation_strength:'TWO_INDEPENDENT',thesis:'fixture',sources:['https://example.org/source'],risks:[]}]}}];
 const b=new Pilot(opts);await b.init();await b.context();await b.scan();await b.signals();b.toggle();await b.entries();
 assert.equal(b.state.cash,45000);assert.equal(b.state.positions.length,1);
 await b.entries();assert.equal(b.state.positions.length,1);assert.equal(b.buys.length,1);
 b.toggle();await b.entries();assert.equal(b.buys.length,1);assert.equal(b.state.positions.length,1);await b.exits();assert.equal(b.state.cash,48490);assert.equal(b.state.positions.length,0);
 const records=readRecords(path.join(dir,'records'));
 const replayed=replay(records,{start:now,end:now+1,initial:records[0].data.initial});
 assert.equal(replayed.state.cash,b.state.cash);assert.deepEqual(replayed.state.history,b.state.history);
 assert.equal(replayed.counts.buy,1);assert.equal(replayed.counts.sell,1);
 const c=new Pilot(opts);assert.equal(c.state.cash,48490);assert.equal(c.state.history[1].action,'SELL');
 assert.equal(c.state.enabled,false);c.toggle();await c.signals();await c.entries();assert.equal(c.state.positions.length,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('holder diagnostic reflects fresh actual Helius PASS, not key presence or identity probe',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-holder-'));
 try{
 const p=new Pilot({dir,clock:()=>now});
 const initial=p.diag.holder_provider;
 const proof={holder_provider:'HELIUS',source:'https://mainnet.helius-rpc.com/',risk:'PASS',holder_slot:100,scope:RISK_SCOPE,observed_at:at};
 p.noteHolderCheck({...proof,risk:'UNKNOWN'});assert.equal(p.diag.holder_provider,initial);
 p.noteHolderCheck({...proof,holder_slot:0});assert.equal(p.diag.holder_provider,initial);
 p.noteHolderCheck({...proof,observed_at:new Date(now-300001).toISOString()});assert.equal(p.diag.holder_provider,initial);
 p.noteHolderCheck(proof);assert.equal(p.diag.holder_provider,'HELIUS_VERIFIED');
 assert.equal(p.diag.holder_verified_at,at);assert.equal(p.diag.holder_last_slot,100);
 assert.equal(p.diag.holder_last_scope,RISK_SCOPE);
 assert.equal(p.state.cash,50000);assert.deepEqual(p.state.history,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('quality migration persists across restart and supports explicit rollback',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-policy-'));
 try{
 const p=new Pilot({dir,clock:()=>now});
 assert.equal(p.qualityPolicy.quality_parts_enforced,false);
 const policy={version:1,mode:'PAPER_ONLY',quality_parts_enforced:true};
 assert.equal(p.setQualityPolicy(policy),true);
 assert.equal(p.setQualityPolicy({...policy,quality_parts_enforced:'false'}),false);
 assert.equal(new Pilot({dir,clock:()=>now}).qualityPolicy.quality_parts_enforced,true);
 assert.equal(p.setQualityPolicy({...policy,quality_parts_enforced:false}),true);
 assert.equal(new Pilot({dir,clock:()=>now}).qualityPolicy.quality_parts_enforced,false);
 fs.writeFileSync(path.join(dir,'quality-policy-local.json'),'bad');
 assert.equal(new Pilot({dir,clock:()=>now}).qualityPolicy.quality_parts_enforced,true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('scheduler serves waiting exit, entry, liquidity, discovery and worker in priority order',async()=>{
 let time=now;let release;const calls=[];
 const fetcher=async url=>{calls.push(new URL(url).pathname);if(url.endsWith('/running'))await new Promise(r=>{release=r;});return {ok:true,status:200};};
 const limited=gatedFetch(fetcher,{clock:()=>time,sleep:async ms=>{time+=ms;}});
 const base='https://api.dexscreener.com/';
 const running=limited(base+'running',{},0);
 await Promise.resolve();assert.equal(typeof release,'function');
 const pending=[limited(base+'discovery',{},0),limited(base+'worker',{},-10),limited(base+'entry',{},10),limited(base+'liquidity',{},5),limited(base+'exit',{},20)];
 release();await Promise.all([running,...pending]);
 assert.deepEqual(calls,['/running','/exit','/entry','/liquidity','/discovery','/worker']);
});
test('Gecko response backoff does not impede DEX entry or exit checks',async()=>{
 let time=now;const calls=[];
 const limited=gatedFetch(async url=>{calls.push(url);if(url.includes('geckoterminal')){time+=3000;return {ok:false,status:429,headers:{get:()=> '60'}};}return {ok:true,status:200};},{clock:()=>time,sleep:async ms=>{time+=ms;}});
 const gecko='https://api.geckoterminal.com/test',dex='https://api.dexscreener.com/test';
 assert.equal((await limited(gecko,{},5)).status,429);
 time=now+60000;await assert.rejects(limited(gecko,{},5),/RATE_BACKOFF/);
 assert.equal((await limited(dex,{},10)).status,200);
 assert.equal((await limited(dex,{},20)).status,200);
 assert.equal(calls.filter(x=>x===gecko).length,1);
 time=now+63000;assert.equal((await limited(gecko,{},5)).status,429);
});

test('archive captures five dots, errors and source SHAs, hourly report survives restart',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-archive-'));
 let clock=now+60000;const sha='a'.repeat(40),queue='b'.repeat(40);
 try{
 const opts={dir,clock:()=>clock,readSignals:async()=>[{expected_dot:1,sha,transport_status:'FETCHED',read_at:new Date(clock-1000).toISOString(),feed:{version:1,mode:'PAPER_ONLY',dot:1,run_at:at,queue_sha:queue,advisories:[]}},
 {expected_dot:2,sha,transport_status:'ERROR',error:'fixture'}]};
 let bot=new Pilot(opts);await bot.init();await bot.signals();
 bot.recordReceipts([feedReceipt(5,{sha,transport_status:'FETCHED',feed:{queue_sha:queue,run_at:at}},new Date(clock).toISOString(),true)],clock);
 const rows=()=>readRecords(path.join(dir,'records'));
 const receipts=rows().filter(r=>r.kind==='feed_receipts');
 assert.equal(receipts.length,2);assert.equal(receipts[0].at,clock);
 assert.deepEqual(receipts.flatMap(r=>r.data.receipts).map(r=>r.dot),[1,2,3,4,5]);
 assert.equal(receipts[0].data.receipts[0].read_at,new Date(clock-1000).toISOString());
 assert.equal(receipts[0].data.receipts[0].queue_sha,queue);
 assert.equal(receipts[0].data.receipts[1].sha,null);
 assert.equal(receipts[0].data.receipts[1].error,'fixture');
 clock=now+3600000;const report=await bot.hourlyReport();assert.ok(report);
 assert.equal(report.data.hour_start,now);assert.equal(report.data.dots[4].last.sha,sha);
 assert.equal(report.data.dots[1].status,'INVALID_OR_STALE');assert.equal(report.data.market,null);
 assert.equal(await bot.hourlyReport(),null);
 bot=new Pilot(opts);await bot.init();assert.equal(await bot.hourlyReport(),null);
 assert.equal(rows().filter(r=>r.kind==='feed_receipts').length,2);
 assert.equal(rows().filter(r=>r.kind==='hourly_report').length,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('hourly archive retains received advice, recorded decisions and paper sales without inventing missing marks',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-hour-'));let clock=now+1000;
 try{
 const bot=new Pilot({dir,clock:()=>clock});await bot.init();
 bot.record('signals',{feeds:[{expected_dot:1,sha:'a'.repeat(40),feed:{advisories:[{chain:'solana',address:a,action:'BUY',rank:1},{chain:'solana',address:a,action:'SELL',rank:2}]}}],merged:{buys:[],sells:[],rejected:[]}});
 bot.record('entry_summary',{buys:[],blocked:[{address:a,reasons:['RISK']}]});
 bot.state.history.push({action:'SELL',id:'solana:'+a,at:new Date(clock).toISOString(),pnl:12});
 bot.state.positions.push({id:'fixture',amount:5000});
 clock=now+3600000;const r=(await bot.hourlyReport()).data;
 assert.deepEqual(r.received_advisories.map(x=>x.action),['BUY','SELL']);
 assert.equal(r.entry_decisions[0].blocked[0].reasons[0],'RISK');
 assert.equal(r.pnl.realized_eur,12);assert.equal(r.pnl.unrealized_eur,null);
 assert.equal(r.dots[0].status,'MISSING');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('pilot scanner writes fresh fixture observations with no extra provider calls or portfolio changes',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-market-wire-'));
 let clock=now,calls=0,liquidity=50000;
 const {Scanner}=await import('./scanner.mjs'),p='C'.repeat(32);
 const fetcher=async url=>{calls++;return {ok:true,status:200,json:async()=>url.includes('/pools/multi/')?{data:[]}:url.includes('geckoterminal')?{data:[{relationships:{base_token:{data:{id:'solana_'+a}}}}]}:url.includes('/tokens/v1/')?[{chainId:'solana',baseToken:{address:a},pairAddress:p,priceUsd:'1',liquidity:{usd:liquidity}}]:[]};};
 try{
 const baseline=new Scanner({fetcher,clock:()=>clock});await baseline.cycle();const expectedCalls=calls;calls=0;
 const bot=new Pilot({dir,clock:()=>clock,scanner:new Scanner({fetcher,clock:()=>clock})});await bot.init();
 const initial=structuredClone(bot.state);
 await bot.scan();assert.equal(calls,expectedCalls);
 const rows=()=>readRecords(path.join(dir,'records'));
 assert.equal(rows().filter(r=>r.kind==='market').length,1);
 assert.equal(rows().filter(r=>r.kind==='first_seen').length,1);
 clock+=60000;liquidity=null;await bot.scan();
 const m=rows().filter(r=>r.kind==='market');
 assert.equal(m.length,2);assert.equal(m[1].data.liquidity_usd,null);
 assert.equal(m[1].data.retrieved_at,new Date(clock).toISOString());
 assert.equal(bot.scanner.universe.get(a).market.liquidity_usd,50000);
 assert.deepEqual(bot.state,initial);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('hourly report counts observed scans across sessions independently of chain completeness',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-coverage-'));let clock=now+1000;
 try{
  const opts={dir,clock:()=>clock};let bot=new Pilot(opts);await bot.init();
  const snapshot={mode:'PAPER_ONLY',ts:1,candidates:[],coverage:{identities:0}};
  for(let i=0;i<20;i++){clock=now+1000+i*60000;bot.recorder.appendScan({...snapshot,ts:i+1});}
  clock=now+30*60000;bot=new Pilot(opts);await bot.init();
  for(let i=0;i<20;i++){clock=now+(30+i)*60000;bot.recorder.appendScan({...snapshot,ts:21+i});}
  const checkpoints=readRecords(bot.recorder.dir).filter(r=>r.kind==='scan_checkpoint');
  assert.equal(checkpoints.length,2);assert.ok(checkpoints.every(r=>!Object.hasOwn(r.data,'observed_scan_count')));
  clock=now+3600000;const report=(await bot.hourlyReport()).data;
  assert.equal(report.observed_scan_count,40);
  assert.equal(report.observed_span_ms,49*60000-1000);
  assert.equal(report.market.ts,40);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
