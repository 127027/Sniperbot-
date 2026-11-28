import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeSignals,MAX_TTL} from './signals.mjs';
const now=1795876980000,at=new Date(now).toISOString(),a='A'.repeat(32);
const advisory=(action='BUY',o={})=>({mode:'PAPER_ONLY',chain:'solana',address:a,action,observed_at:at,expires_at:new Date(now+MAX_TTL).toISOString(),rank:1,address_confirmation_strength:'TWO_INDEPENDENT',thesis:'fixture thesis',sources:['https://example.org/source'],risks:[],...o});
const wrap=(id,advisories,extra={})=>({expected_dot:id,feed:{version:1,mode:'PAPER_ONLY',dot:id,run_at:at,advisories,...extra}});
test('repeat BUY independent of portfolio, SELL wins until expiry',()=>{
 assert.equal(mergeSignals([wrap(1,[advisory()])],now).buys.length,1);
 const r=mergeSignals([wrap(1,[advisory()]),wrap(2,[advisory('SELL')])],now);
 assert.equal(r.buys.length,0);assert.equal(r.sells.length,1);
});
test('stale, malformed, spoofed and future evidence fail closed',()=>{
 for(const x of [wrap(1,[advisory()],{dot:2}),wrap(1,[advisory('BUY',{sources:[]})]),wrap(1,[advisory('BUY',{observed_at:new Date(now+1).toISOString()})]),wrap(1,[advisory('HOLD')]),wrap(1,[advisory()],{run_at:new Date(now-MAX_TTL-1).toISOString()})]){
 assert.equal(mergeSignals([x],now).buys.length,0);
 }
});
test('targeted cross-dot objection vetoes, unrelated or same-dot objection does not',()=>{
 const o={chain:'solana',address:a,target_dot:1,reason:'fixture objection',observed_at:at};
 assert.equal(mergeSignals([wrap(1,[advisory()]),wrap(2,[],{objections:[o]})],now).buys.length,0);
 assert.equal(mergeSignals([wrap(1,[advisory()],{objections:[o]})],now).buys.length,1);
 assert.equal(mergeSignals([wrap(1,[advisory()]),wrap(2,[],{objections:[{...o,target_dot:3}]})],now).buys.length,1);
});

test('new identities accepted from fresh correct envelope, source and time checked',()=>{
 const n={chain:'solana',address:a,source:'https://example.org/token',observed_at:at};
 const r=mergeSignals([wrap(1,[],{new_identities:[n,{...n,address:'B'.repeat(32),source:'http://invalid.test'},{...n,address:'C'.repeat(32),observed_at:new Date(now+1).toISOString()}]})],now);
 assert.equal(r.new_identities.length,1);assert.equal(r.new_identities[0].address,a);
});

test('score tiers, legacy rank and duplicate mint selection',()=>{
 const b='B'.repeat(32),c='C'.repeat(32);
 const r=mergeSignals([wrap(1,[advisory('BUY',{quality_score:40}),advisory('BUY',{address:b,rank:1})]),wrap(2,[advisory('BUY',{quality_score:80,rank:5}),advisory('BUY',{address:c,quality_score:50})])],now);
 assert.deepEqual(r.buys.map(x=>[x.address,x.quality_score]),[[a,80],[c,50],[b,undefined]]);
 assert.deepEqual(mergeSignals([wrap(1,[advisory('BUY',{rank:5}),advisory('BUY',{address:b,rank:2})])],now).buys.map(x=>x.address),[b,a]);
});
test('declared address evidence required for BUY but never SELL',()=>{
 for(const strength of [undefined,'SINGLE_SOURCE','UNKNOWN']){
  const r=mergeSignals([wrap(1,[advisory('BUY',{address_confirmation_strength:strength})])],now);
  assert.equal(r.buys.length,0);
  assert.ok(r.rejected[0].reason.startsWith('ADDRESS_CONFIRMATION_'));
 }
 assert.equal(mergeSignals([wrap(1,[advisory('BUY',{address_confirmation_strength:'ONE_PLUS_MIRROR'})])],now).buys.length,1);
 assert.equal(mergeSignals([wrap(1,[advisory('SELL',{address_confirmation_strength:'SINGLE_SOURCE'})])],now).sells.length,1);
});
test('out of range scores rejected and SELL or veto still wins',()=>{
 for(const q of [-1,101,'80',null])assert.equal(mergeSignals([wrap(1,[advisory('BUY',{quality_score:q})])],now).buys.length,0);
 const r=mergeSignals([wrap(1,[advisory('BUY',{quality_score:99})]),wrap(2,[advisory('SELL')])],now);
 assert.equal(r.sells.length,1);assert.equal(r.buys.length,0);
});

test('same mint selection is invariant across all six permutations of three feeds',()=>{
 const feeds=[wrap(1,[advisory('BUY',{quality_score:40})]),wrap(2,[advisory('BUY',{quality_score:80,rank:5})]),wrap(3,[advisory('BUY',{quality_score:60})])];
 for(const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]){
  const r=mergeSignals(order.map(i=>feeds[i]),now);
  assert.equal(r.buys.length,1);assert.equal(r.buys[0].dot,2);assert.equal(r.buys[0].quality_score,80);
 }
});
test('discovery metadata neither authorizes nor disqualifies a separate advisory',()=>{
 const n={chain:'solana',address:a,source:'https://example.org/token',observed_at:at,address_confirmation_strength:'SINGLE_SOURCE'};
 const r=mergeSignals([wrap(1,[advisory('BUY',{address_confirmation_strength:undefined})],{new_identities:[n]})],now);
 assert.equal(r.new_identities.length,1);assert.equal(r.buys.length,0);
 assert.equal(mergeSignals([wrap(1,[advisory()],{new_identities:[n]})],now).buys.length,1);
});

test('equal scores resolve deterministically by rank, observation time and dot',()=>{
 const older=new Date(now-1000).toISOString();
 const cases=[
  [advisory('BUY',{quality_score:80,rank:3}),advisory('BUY',{quality_score:80,rank:2}),2],
  [advisory('BUY',{quality_score:80,observed_at:older}),advisory('BUY',{quality_score:80}),2],
  [advisory('BUY',{quality_score:80}),advisory('BUY',{quality_score:80}),1]
 ];
 for(const [first,second,winner] of cases){
  const feeds=[wrap(1,[first]),wrap(2,[second])];
  for(const order of [feeds,[...feeds].reverse()]){
   const r=mergeSignals(order,now);
   assert.equal(r.buys.length,1);assert.equal(r.buys[0].dot,winner);
  }
 }
});
test('SELL beats multiple scored BUYs in either feed order',()=>{
 const feeds=[wrap(1,[advisory('BUY',{quality_score:100})]),wrap(2,[advisory('BUY',{quality_score:95})]),wrap(3,[advisory('SELL',{address_confirmation_strength:undefined})])];
 for(const order of [feeds,[...feeds].reverse()]){
  const r=mergeSignals(order,now);assert.equal(r.buys.length,0);assert.equal(r.sells.length,1);
 }
});

test('legacy duplicate BUYs retain newest-observation precedence across feed orders',()=>{
 const older=new Date(now-2000).toISOString(),middle=new Date(now-1000).toISOString();
 const feeds=[wrap(1,[advisory('BUY',{rank:1,observed_at:older})]),wrap(2,[advisory('BUY',{rank:5,observed_at:middle})]),wrap(3,[advisory('BUY',{rank:9})])];
 for(const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]){
  const r=mergeSignals(order.map(i=>feeds[i]),now);
  assert.equal(r.buys.length,1);assert.equal(r.buys[0].dot,3);assert.equal(r.buys[0].rank,9);
 }
});
