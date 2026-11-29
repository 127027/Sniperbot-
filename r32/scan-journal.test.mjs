import test from 'node:test';
import assert from 'node:assert/strict';
import {ScanEncoder,ScanDecoder} from './scan-journal.mjs';
import {prune} from './scanner.mjs';
const t=1795874400000;
const coin=(address,extra={})=>({chain:'solana',address,first_seen:t,last_seen:t,market:{pool:'P',price_usd:1,liquidity_usd:2,volume_1h_usd:3},...extra});
const snap=(candidates,ts)=>({mode:'PAPER_ONLY',ts,candidates,coverage:{identities:candidates.length}});
function writer(){const e=new ScanEncoder();return (s,at,removed)=>{const n=e.prepare(s,at,removed);n.commit();return {kind:n.kind,data:n.data,at,session:'fixture'};};}
test('scan checkpoint and deltas reconstruct full snapshots with additions deletions and stale state',()=>{
 const write=writer(),d=new ScanDecoder(),a=coin('A'),b=coin('B');
 const states=[snap([a],0),snap([a,b],1),snap([{...a,market_stale:true},b],2),snap([a],3),snap([coin('C')],4)];
 for(let i=0;i<states.length;i++){const row=write(states[i],t+i*60000,new Map(i===3?[['B','TTL']]:i===4?[['A','LIMIT']]:[]));assert.deepEqual(d.accept(row),states[i]);if(i===2){assert.equal(row.data.removed.length,0);assert.equal(row.data.changed.length,1);}if(i===3)assert.equal(row.data.removed[0].reason,'TTL');if(i===4)assert.equal(row.data.removed[0].reason,'LIMIT');}
});
test('scan chain rejects missing delta and corrupt checkpoint count',()=>{
 const write=writer(),a=coin('A'),r0=write(snap([a],0),t),r1=write(snap([a],1),t+60000),r2=write(snap([],2),t+120000,new Map([['A','TTL']])),r3=write(snap([],3),t+3600000);
 let d=new ScanDecoder();d.accept(r0);assert.throws(()=>d.accept(r2),/CHECKPOINT_CHAIN_BROKEN/);
 d=new ScanDecoder();d.accept(r0);d.accept(r1);assert.throws(()=>d.accept(r3),/CHECKPOINT_CHAIN_BROKEN/);
 d=new ScanDecoder();assert.throws(()=>d.accept({...r3,data:{...r3.data,delta_count_present:0}}),/CHECKPOINT_CHAIN_BROKEN/);
});
test('prune records actual TTL and LIMIT reasons',()=>{
 const a=coin('A',{last_seen:0}),b=coin('B',{last_seen:t-1}),c=coin('C');
 const m=new Map([['A',a],['B',b],['C',c]]);
 assert.deepEqual([...prune(m,t,1)],[['A','TTL'],['B','LIMIT']]);assert.deepEqual([...m.keys()],['C']);
});
test('checkpoint boundary and restart are independent; key deletion and order lossless',()=>{
 const write=writer(),d=new ScanDecoder(),a=coin('A'),b=coin('B');
 const r0=write(snap([a,b],0),t);d.accept(r0);
 const {market,...noMarket}=a;const target={coverage:{identities:2},candidates:[b,noMarket],ts:1,mode:'PAPER_ONLY',extra:true};
 assert.deepEqual(d.accept(write(target,t+60000)),target);
 const r=write(target,t+3600000);assert.equal(r.kind,'scan_checkpoint');assert.deepEqual(d.accept(r),target);
 const restart=writer()(target,t+3660000);assert.deepEqual(d.accept({...restart,session:'restart'}),target);
});

test('15 observed scans do not break a complete delta chain; coverage is separate',()=>{
 const write=writer(),d=new ScanDecoder(),a=coin('A');
 for(let i=0;i<15;i++)assert.deepEqual(d.accept(write(snap([a],i),t+i*60000)),snap([a],i));
 const boundary=write(snap([a],15),t+3600000);
 assert.equal(boundary.kind,'scan_checkpoint');
 assert.equal(boundary.data.delta_count_present,14);
 assert.equal(Object.hasOwn(boundary.data,'observed_scan_count'),false);
 assert.equal(Object.hasOwn(boundary.data,'observed_span_ms'),false);
 assert.equal(boundary.data.complete,true);
 assert.deepEqual(d.accept(boundary),snap([a],15));
});
test('mid-hour restart starts a new independent checkpoint without inventing coverage',()=>{
 const write=writer(),d=new ScanDecoder(),a=coin('A'),b=coin('B');
 d.accept(write(snap([a],0),t));d.accept(write(snap([a,b],1),t+60000));
 const row=writer()(snap([b],2),t+20*60000);row.session='new-session';
 assert.equal(row.kind,'scan_checkpoint');assert.equal(row.data.number,1);
 assert.equal(row.data.prev_checkpoint_at,null);assert.equal(row.data.previous_digest,null);
 assert.equal(Object.hasOwn(row.data,'observed_scan_count'),false);
 assert.deepEqual(d.accept(row),snap([b],2));
});
test('a missing delta with renumbered sequence still fails the previous digest check',()=>{
 const write=writer(),d=new ScanDecoder(),a=coin('A'),b=coin('B');
 const r0=write(snap([a],0),t);write(snap([a,b],1),t+60000);
 const r2=write(snap([b],2),t+120000);d.accept(r0);
 assert.throws(()=>d.accept({...r2,data:{...r2.data,number:2,delta_number:1}}),/CHECKPOINT_CHAIN_BROKEN/);
});
