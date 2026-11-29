import test from 'node:test';
import assert from 'node:assert/strict';
import {Transport} from './transport.mjs';

test('signal receipts preserve real GitHub SHA across 200 and 304 and expose errors',async()=>{
 const sha='a'.repeat(40), feed={version:1,mode:'PAPER_ONLY',dot:1,run_at:'2026-11-28T19:26:26.246Z'};
 let tick=0;
 const transport=new Transport({tokenProvider:async()=> 'fixture',fetcher:async(url,opts)=>{
  if(!url.includes('dot-1.json'))return new Response(null,{status:404});
  if(tick===0)return new Response(JSON.stringify({sha,content:Buffer.from(JSON.stringify(feed)).toString('base64')}),{status:200,headers:{etag:'"fixture"'}});
  assert.equal(opts.headers['if-none-match'],'"fixture"');
  return new Response(null,{status:tick===1?304:503});
 }});
 const check=(row,expected)=>{const {read_at,...rest}=row;assert.deepEqual(rest,expected);assert.equal(typeof read_at,'string');assert.ok(Number.isFinite(Date.parse(read_at)));assert.ok(Date.parse(read_at)>=started&&Date.parse(read_at)<=Date.now());};
 const started=Date.now();
 let rows=await transport.readSignals();
 check(rows[0],{expected_dot:1,feed,sha,transport_status:'FETCHED'});
 check(rows[1],{expected_dot:2,feed:null,sha:null,transport_status:'ERROR',error:'HTTP 404'});
 tick=1; rows=await transport.readSignals();
 check(rows[0],{expected_dot:1,feed,sha,transport_status:'NOT_MODIFIED'});
 tick=2; rows=await transport.readSignals();
 check(rows[0],{expected_dot:1,feed:null,sha:null,transport_status:'ERROR',error:'HTTP 503'});
});

test('missing GitHub SHA is never manufactured',async()=>{
 const transport=new Transport({tokenProvider:async()=> 'fixture',fetcher:async()=>new Response(JSON.stringify({content:Buffer.from('{}').toString('base64')}),{status:200})});
 const rows=await transport.readSignals();
 assert.equal(rows.length,4);
 assert.ok(rows.every(r=>r.sha===null&&r.transport_status==='FETCHED'));
});

test('304 without cached feed fails explicitly',async()=>{
 const transport=new Transport({tokenProvider:async()=> 'fixture',fetcher:async()=>new Response(null,{status:304})});
 const rows=await transport.readSignals();
 assert.equal(rows.length,4);
 assert.ok(rows.every(r=>r.feed===null&&r.sha===null&&r.transport_status==='ERROR'&&r.error==='HTTP 304'));
});

test('transport success does not imply valid dot identity',async()=>{
 const {mergeSignals}=await import('./signals.mjs');
 const now=Date.parse('2026-11-28T19:26:30Z');
 const feed={version:1,mode:'PAPER_ONLY',dot:3,run_at:'2026-11-28T19:26:26Z',advisories:[]};
 const transport=new Transport({tokenProvider:async()=> 'fixture',fetcher:async(url)=>url.includes('dot-2.json')?new Response(JSON.stringify({sha:'b'.repeat(40),content:Buffer.from(JSON.stringify(feed)).toString('base64')}),{status:200}):new Response(null,{status:404})});
 const rows=await transport.readSignals();
 assert.equal(rows[1].transport_status,'FETCHED');
 assert.equal(rows[1].sha,'b'.repeat(40));
 const merged=mergeSignals(rows,now);
 assert.ok(!merged.fresh_dots.includes(2));
 assert.ok(merged.rejected.some(r=>r.dot===2&&r.reason==='INVALID_OR_STALE_FEED'));
});
