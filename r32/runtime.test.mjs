import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Pilot,narrativeMap} from './runtime.mjs';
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
 const b=new Pilot(opts);await b.context();await b.scan();await b.signals();b.toggle();await b.entries();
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
