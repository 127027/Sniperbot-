import test from 'node:test';
import assert from 'node:assert/strict';
import {watchFeeds,GRACE_MS,EARLY_MS} from './feed-watchdog.mjs';
import {Transport} from './transport.mjs';
const slot=Date.parse('2026-11-28T20:00:00Z'),min=60000,iso=t=>new Date(t).toISOString();
const schedule=(dots=[{dot:1,active:true,first_expected_at:iso(slot),interval_minutes:60}])=>({version:1,mode:'PAPER_ONLY',generated_at:iso(slot-min),valid_until:iso(slot+120*min),dots});
const receipt=(now,run=slot+min,extra={})=>({dot:1,sha:'a'.repeat(40),run_at:iso(run),read_at:iso(now),transport_status:'NOT_MODIFIED',fresh_valid:true,error:null,...extra});
const check=(manifest,rows,now)=>watchFeeds(manifest,rows,now)[0];
test('unknown expired duplicate and paused schedules never alarm',()=>{
 for(const m of [null,schedule([]),{...schedule(),valid_until:iso(slot)},schedule([{dot:1,active:true},{dot:1,active:false}])]){
  assert.equal(check(m,[],slot+30*min).status,'SCHEDULE_UNKNOWN');assert.equal(check(m,[],slot+30*min).alarm,false);
 }
 const rows=watchFeeds(schedule([1,2,3,4,5].map(dot=>({dot,active:false}))),[],slot+30*min);
 assert.equal(rows.length,5);assert.ok(rows.every(x=>x.status==='PAUSED'&&!x.alarm));
});
test('not due and ten-minute grace boundary',()=>{
 assert.equal(check(schedule(),[],slot-min).status,'NOT_DUE');
 const now=slot+GRACE_MS-1,old=slot-EARLY_MS-1;
 assert.equal(check(schedule(),[receipt(now,old)],now).status,'PENDING');
 const deadline=slot+GRACE_MS,r=check(schedule(),[receipt(deadline,old)],deadline);
 assert.equal(r.status,'MISSED_RUN');assert.equal(r.alarm,true);
});
test('changed current feed and cached SHA are accepted; stale feed is not a new run',()=>{
 const now=slot+12*min;
 for(const transport_status of ['FETCHED','NOT_MODIFIED']){
  const r=check(schedule(),[receipt(now,slot+min,{transport_status})],now);
  assert.equal(r.status,'OK');assert.equal(r.alarm,false);assert.equal(r.sha,'a'.repeat(40));
 }
 const stale=check(schedule(),[receipt(now,slot-90*min,{fresh_valid:false})],now);
 assert.equal(stale.status,'MISSED_RUN');assert.equal(stale.fresh_valid,false);
});
test('invalid new feed and transport errors stay distinct, grace applies',()=>{
 const now=slot+12*min;
 const invalid=check(schedule(),[receipt(now,slot+min,{fresh_valid:false,transport_status:'FETCHED'})],now);
 assert.equal(invalid.status,'INVALID_FEED');assert.equal(invalid.alarm,true);assert.equal(invalid.transport_status,'FETCHED');
 assert.equal(check(schedule(),[receipt(now,slot+min,{run_at:null,fresh_valid:false})],now).status,'INVALID_FEED');
 const error=check(schedule(),[receipt(now,slot+min,{transport_status:'ERROR',error:'HTTP 503'})],now);
 assert.equal(error.status,'TRANSPORT_ERROR');assert.equal(error.error,'HTTP 503');assert.equal(error.alarm,true);
 const early=slot+2*min;
 assert.equal(check(schedule(),[],early).alarm,false);
 assert.equal(check(schedule(),[receipt(now-6*min)],now).status,'TRANSPORT_ERROR');
});
test('prior missed slot stays visible during next grace and one-shot does not repeat',()=>{
 const now=slot+62*min;
 const r=check(schedule(),[receipt(now,slot-EARLY_MS-1)],now);
 assert.equal(r.status,'MISSED_RUN');assert.equal(r.expected_at,iso(slot));
 const one=schedule([{dot:1,active:true,first_expected_at:iso(slot),interval_minutes:null}]);
 assert.equal(check(one,[receipt(now)],now).expected_at,iso(slot));
 assert.equal(check(one,[receipt(now)],now).status,'OK');
});
test('control transport reads fixed diagnostic paths with cache and error handling',async()=>{
 let tick=0;
 const t=new Transport({tokenProvider:async()=> 'fixture',fetcher:async(url,opts)=>{
  assert.ok(url.includes('r32/control/dot-schedule.json?ref=r32-data')||url.includes('r32/signals/scorecard.json?ref=r32-data')||url.includes('r32/control/quality-policy.json?ref=r32-data'));
  if(tick===2)return new Response(null,{status:503});
  if(tick===1){assert.equal(opts.headers['if-none-match'],'fixture');return new Response(null,{status:304});}
  return new Response(JSON.stringify({sha:'b'.repeat(40),content:Buffer.from('{}').toString('base64')}),{status:200,headers:{etag:'fixture'}});
 }});
 for(const status of ['FETCHED','NOT_MODIFIED','ERROR']){
  const r=await t.readControl();assert.equal(r.manifest.transport_status,status);assert.equal(r.scorecard.transport_status,status);assert.equal(r.qualityPolicy.transport_status,status);
  assert.equal(r.manifest.sha,status==='ERROR'?null:'b'.repeat(40));tick++;
 }
});

test('bounded early receipt is accepted after due time for first, recurring and one-shot slots',()=>{
 for(const interval_minutes of [60,null]){
  const m=schedule([{dot:1,active:true,first_expected_at:iso(slot),interval_minutes}]);
  const early=slot-EARLY_MS,now=slot+GRACE_MS;
  assert.equal(check(m,[receipt(slot-min,early)],slot-min).status,'NOT_DUE');
  assert.equal(check(m,[receipt(now,early)],now).status,'OK');
  assert.equal(check(m,[receipt(now,early-1)],now).status,'MISSED_RUN');
 }
 const next=slot+60*min,now=next+GRACE_MS;
 assert.equal(check(schedule(),[receipt(now,next-EARLY_MS)],now).status,'OK');
 assert.equal(check(schedule(),[receipt(now,next-EARLY_MS-1)],now).status,'MISSED_RUN');
});
test('early tolerance cannot accept invalid, future, stale transport or previous regular slot',()=>{
 const next=slot+60*min,now=next+GRACE_MS,early=next-EARLY_MS;
 assert.equal(check(schedule(),[receipt(now,early,{fresh_valid:false})],now).status,'INVALID_FEED');
 assert.equal(check(schedule(),[receipt(now,now+1)],now).status,'INVALID_FEED');
 assert.equal(check(schedule(),[receipt(now-6*min,early)],now).status,'TRANSPORT_ERROR');
 assert.equal(check(schedule(),[receipt(now,slot+min)],now).status,'MISSED_RUN');
});
