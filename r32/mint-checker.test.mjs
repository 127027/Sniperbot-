import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ProbeBudget,MintWorker} from './mint-checker.mjs';
import {verifyEvidence,loadEvidence} from './mint-evidence.mjs';
import {buildQueue} from './transport.mjs';
import {Pilot} from './runtime.mjs';
const address='GXjSWDoMQkDEbhon9ALxz8chUUsVKg3x8V3NajjDpump',other='11111111111111111111111111111111',third='So11111111111111111111111111111111111111112';
const start=Date.parse('2026-11-29T08:00:00Z');
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'r32-worker-'));
const row=(address,prio=4)=>({chain:'solana',address,prio});
const proof=(address,now)=>({chain:'solana',address,identity:'VERIFIED',source:'HELIUS_RPC',slot:100,observed_at:new Date(now).toISOString()});
test('budget reserves persistently before request, survives restart and resets monthly',()=>{
 const dir=temp();try{
 let b=new ProbeBudget(dir,{monthly:2,minute:1});assert.equal(b.reserve(start),true);
 b=new ProbeBudget(dir,{monthly:2,minute:1});assert.equal(b.reserve(start+1),false);assert.equal(b.reserve(start+60000),true);
 assert.equal(b.reserve(start+120000),false);assert.equal(new ProbeBudget(dir,{monthly:2,minute:1}).reserve(Date.parse('2026-12-01T00:00:00Z')),true);
 fs.writeFileSync(path.join(dir,'mint-budget.json'),'broken');assert.equal(new ProbeBudget(dir).reserve(start),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('worker serially drains, respects priority, dedup, cache and trade gate',async()=>{
 const dir=temp();try{
 const evidence=new Map(),calls=[];let allowed=false,active=0,peak=0;
 const w=new MintWorker({dir,evidence,budget:new ProbeBudget(dir),clock:()=>start,canRun:()=>allowed,inspect:async a=>{active++;peak=Math.max(peak,active);calls.push(a);await Promise.resolve();active--;return proof(a,start);}});
 w.enqueue([row(address,4),row(other,2),row(third,1),row(address,3)]);
 await w.tick();assert.equal(calls.length,0);allowed=true;await Promise.all([w.tick(),w.tick()]);
 assert.deepEqual(calls,[third,other,address]);assert.equal(peak,1);
 w.enqueue([row(address,1)]);await w.tick();assert.equal(calls.length,3);
 assert.equal(loadEvidence(dir,start).size,3);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('transient response stays UNKNOWN and backs off',async()=>{
 const dir=temp();try{
 const w=new MintWorker({dir,evidence:new Map(),budget:new ProbeBudget(dir),clock:()=>start,inspect:async a=>({...proof(a,start),identity:'UNKNOWN',error:'RPC_RATE_LIMIT',retryable:true})});
 w.enqueue([row(address,1),row(other,4)]);await w.tick();
 assert.equal(w.attempts.get('solana:'+address).identity,'UNKNOWN');assert.equal(w.diagnostics().never_checked,1);assert.equal(w.diagnostics().queued,1);assert.equal(w.backoffUntil,start+60000);
 const q=buildQueue({candidates:[]},start,w.evidence,w.attempts);assert.equal(q.evidence_only[0].mint_identity,'UNKNOWN');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('no BUY discovery flows through Pilot to separate evidence-only queue',async()=>{
 const dir=temp();try{
 const p=new Pilot({dir,clock:()=>start,inspectIdentity:async a=>proof(a,start),readSignals:async()=>[{expected_dot:2,feed:{version:1,mode:'PAPER_ONLY',dot:2,run_at:new Date(start).toISOString(),advisories:[],new_identities:[{chain:'solana',address,source:'https://example.org/token',observed_at:new Date(start).toISOString()}]}}]});
 await p.signals();await p.identityTick();assert.equal(p.currentSignals().buys.length,0);
 const q=buildQueue(p.scanner.snapshot(),start,p.mintEvidence,p.mintWorker.attempts);
 const r=q.evidence_only.find(x=>x.address===address);assert.equal(r.mint_identity,'VERIFIED');assert.equal(r.market,null);assert.equal(r.lane,'EVIDENCE_ONLY');
 assert.equal(verifyEvidence(p.mintEvidence,{chain:'solana',address,now:start}).identity,'VERIFIED');
 assert.equal(p.state.cash,50000);assert.deepEqual(p.state.history,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('no-BUY discovery followed by technical advisory requires actual local evidence',async()=>{
 const dir=temp();try{
 const at=new Date(start).toISOString(),source='https://example.org/meme/'+address;
 const p=new Pilot({dir,clock:()=>start,inspectIdentity:async a=>proof(a,start)});
 const wrap=(dot,advisories,extra={})=>({expected_dot:dot,feed:{version:1,mode:'PAPER_ONLY',dot,run_at:at,advisories,...extra}});
 const a={chain:'solana',address,mode:'PAPER_ONLY',action:'BUY',rank:1,observed_at:at,expires_at:new Date(start+3600000).toISOString(),address_confirmation_strength:'TECHNICAL_CONFIRMED',mint_identity:'VERIFIED',thesis:'fixture thesis',sources:[source],risks:['fixture risk'],quality_parts:{evidence:12,novelty:10,liquidity:10,narrative:10,risk:5},quality_score:47,meme_evidence:{chain:'solana',address,classification:'MEME',source,reason:'fixture meme',observed_at:at}};
 p.signalFeeds=[wrap(3,[a])];assert.equal(p.currentSignals().buys.length,0);
 p.signalFeeds=[wrap(2,[],{new_identities:[{chain:'solana',address,source,observed_at:at}]})];
 await p.identityTick();assert.equal(p.currentSignals().buys.length,0);
 assert.equal(buildQueue(p.scanner.snapshot(),start,p.mintEvidence,p.mintWorker.attempts).evidence_only[0].mint_identity,'VERIFIED');
 p.signalFeeds=[wrap(3,[a])];assert.equal(p.currentSignals().buys.length,1);
 assert.equal(p.state.cash,50000);assert.deepEqual(p.state.history,[]);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
