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

const realMint='GXjSWDoMQkDEbhon9ALxz8chUUsVKg3x8V3NajjDpump';
const parts={evidence:12,novelty:10,liquidity:10,narrative:10,risk:5};
const source='https://example.org/meme/'+realMint;
const technical=()=>advisory('BUY',{address:realMint,address_confirmation_strength:'TECHNICAL_CONFIRMED',mint_identity:'VERIFIED',quality_parts:parts,quality_score:47,sources:[source],risks:['fixture manipulation risk'],meme_evidence:{chain:'solana',address:realMint,classification:'MEME',source,reason:'fixture meme classification',observed_at:at}});
const mergeTech=(a,verifyEvidence)=>mergeSignals([wrap(1,[a])],now,{verifyEvidence});
test('technical claims cannot self verify; absent, expired and mismatched proof fail closed',async()=>{
 const {recordEvidence,verifyEvidence}=await import('./mint-evidence.mjs');const m=new Map(),a=technical();
 const verify=q=>verifyEvidence(m,q);
 assert.equal(mergeTech(a).rejected[0].reason,'TECHNICAL_CONFIRMED_REJECTED:NO_VERIFIER');
 assert.equal(mergeTech(a,verify).rejected[0].reason,'TECHNICAL_CONFIRMED_REJECTED:NO_LOCAL_EVIDENCE');
 const proof={chain:'solana',address:realMint,identity:'VERIFIED',source:'HELIUS_RPC',slot:100,observed_at:at};
 recordEvidence(m,proof,now);assert.equal(mergeTech(a,verify).buys.length,1);
 assert.equal(mergeTech(a,q=>verifyEvidence(m,{...q,now:now+3600000})).rejected[0].reason,'TECHNICAL_CONFIRMED_REJECTED:EVIDENCE_EXPIRED');
 m.set('solana:'+realMint,{...m.get('solana:'+realMint),address:'11111111111111111111111111111111'});
 assert.equal(mergeTech(a,verify).rejected[0].reason,'TECHNICAL_CONFIRMED_REJECTED:KEY_MISMATCH');
});
test('technical proof requires explicit external meme assertion, risk and complete quality',()=>{
 const a=technical(),verify=()=>({identity:'VERIFIED',reason:'OK',chain:'solana',address:realMint});
 for(const bad of [{meme_evidence:undefined},{meme_evidence:{...a.meme_evidence,address:'other'}},{meme_evidence:{...a.meme_evidence,source:'https://github.com/127027/Sniperbot-'}},{quality_parts:undefined},{risks:[]},{quality_parts:{...parts,evidence:13},quality_score:48}]){
  assert.equal(mergeTech({...a,...bad},verify).buys.length,0);
 }
 assert.equal(mergeTech(a,verify).buys.length,1);
});
test('quality policy preserves absent legacy parts until enabled and validates supplied parts',()=>{
 const a=advisory(),f=x=>[wrap(1,[x])],policy={quality_parts_enforced:true};
 assert.equal(mergeSignals(f(a),now).legacy_buys_without_parts.length,1);
 assert.equal(mergeSignals(f(a),now,{policy}).rejected[0].reason,'QUALITY_PARTS_MISSING');
 const good={...a,quality_parts:parts,quality_score:47};
 assert.equal(mergeSignals(f(good),now,{policy}).buys.length,1);
 assert.equal(mergeSignals(f({...good,quality_score:46}),now,{policy}).rejected[0].reason,'QUALITY_SCORE_NOT_SUM');
 for(const v of [null,'12',-1,26])assert.equal(mergeSignals(f({...good,quality_parts:{...parts,evidence:v}}),now,{policy}).buys.length,0);
 assert.equal(mergeSignals(f(advisory('SELL',{quality_parts:null,address_confirmation_strength:'TECHNICAL_CONFIRMED'})),now,{policy}).sells.length,1);
});
test('market context is diagnostic only',()=>{
 const a=advisory();assert.equal(mergeSignals([wrap(1,[a])],now).thesis_context_missing.length,1);
 const r=mergeSignals([wrap(1,[{...a,pool_address:realMint,market_observed_at:at,market_source:source}])],now);
 assert.equal(r.buys.length,1);assert.equal(r.thesis_context_missing.length,0);
});

test('mirrored evidence is capped after validation in both migration modes without mutating feed',()=>{
 const original=advisory('BUY',{address_confirmation_strength:'ONE_PLUS_MIRROR',quality_parts:{evidence:20,novelty:15,liquidity:15,narrative:20,risk:10},quality_score:80});
 const before=JSON.stringify(original);
 for(const quality_parts_enforced of [false,true]){
  const r=mergeSignals([wrap(1,[original])],now,{policy:{quality_parts_enforced}});
  assert.equal(r.buys.length,1);assert.equal(r.buys[0].quality_score,72);
  assert.equal(r.buys[0].quality_parts.evidence,12);
  assert.deepEqual(r.buys[0].quality_adjustment,{reason:'MIRROR_EVIDENCE_CAP',original_score:80,original_evidence:20});
  assert.equal(JSON.stringify(original),before);
  for(const score of [78,84,undefined]){
   const bad=mergeSignals([wrap(1,[{...original,quality_score:score}])],now,{policy:{quality_parts_enforced}});
   assert.equal(bad.buys.length,0);assert.equal(bad.rejected[0].reason,'QUALITY_SCORE_NOT_SUM');
  }
  for(const evidence of [0,11,12]){
   const low={...original,quality_parts:{...original.quality_parts,evidence},quality_score:60+evidence};
   const result=mergeSignals([wrap(1,[low])],now,{policy:{quality_parts_enforced}});
   assert.equal(result.buys[0].quality_score,60+evidence);assert.equal(result.buys[0].quality_parts.evidence,evidence);
   assert.equal(Object.hasOwn(result.buys[0],'quality_adjustment'),false);
  }
 }
});
test('corrected mirror score governs ranking and duplicate choice; independent and SELL unaffected',()=>{
 const mirror=advisory('BUY',{address_confirmation_strength:'ONE_PLUS_MIRROR',quality_parts:{evidence:20,novelty:15,liquidity:15,narrative:20,risk:10},quality_score:80});
 const independent=advisory('BUY',{quality_parts:{evidence:15,novelty:15,liquidity:15,narrative:20,risk:10},quality_score:75});
 for(const feeds of [[wrap(1,[mirror]),wrap(2,[independent])],[wrap(2,[independent]),wrap(1,[mirror])]]){
  const r=mergeSignals(feeds,now);assert.equal(r.buys[0].dot,2);assert.equal(r.buys[0].quality_score,75);
 }
 const r=mergeSignals([wrap(1,[mirror]),wrap(2,[{...independent,address:'B'.repeat(32)}])],now);
 assert.deepEqual(r.buys.map(x=>x.quality_score),[75,72]);
 const sell=mergeSignals([wrap(1,[{...mirror,action:'SELL'}])],now);
 assert.equal(sell.sells[0].quality_score,80);assert.equal(Object.hasOwn(sell.sells[0],'quality_adjustment'),false);
});

test('feed cannot forge locally owned quality adjustment metadata',()=>{
 const forged={reason:'FAKE',original_score:100,original_evidence:25};
 const a=advisory('BUY',{address_confirmation_strength:'ONE_PLUS_MIRROR',quality_parts:{evidence:20,novelty:15,liquidity:15,narrative:20,risk:10},quality_score:80,quality_adjustment:forged});
 const capped=mergeSignals([wrap(1,[a])],now).buys[0];
 assert.deepEqual(capped.quality_adjustment,{reason:'MIRROR_EVIDENCE_CAP',original_score:80,original_evidence:20});
 for(const x of [{...a,quality_parts:{...a.quality_parts,evidence:12},quality_score:72},advisory('BUY',{quality_adjustment:forged}),{...a,action:'SELL'}]){
  const result=mergeSignals([wrap(1,[x])],now);
  const row=(x.action==='SELL'?result.sells:result.buys)[0];
  assert.ok(row);assert.equal(Object.hasOwn(row,'quality_adjustment'),false);
 }
 assert.deepEqual(a.quality_adjustment,forged);
});
