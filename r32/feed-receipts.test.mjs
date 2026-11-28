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
 let rows=await transport.readSignals();
 assert.deepEqual(rows[0],{expected_dot:1,feed,sha,transport_status:'FETCHED'});
 assert.deepEqual(rows[1],{expected_dot:2,feed:null,sha:null,transport_status:'ERROR',error:'HTTP 404'});
 tick=1; rows=await transport.readSignals();
 assert.deepEqual(rows[0],{expected_dot:1,feed,sha,transport_status:'NOT_MODIFIED'});
 tick=2; rows=await transport.readSignals();
 assert.deepEqual(rows[0],{expected_dot:1,feed:null,sha:null,transport_status:'ERROR',error:'HTTP 503'});
});

test('missing GitHub SHA is never manufactured',async()=>{
 const transport=new Transport({tokenProvider:async()=> 'fixture',fetcher:async()=>new Response(JSON.stringify({content:Buffer.from('{}').toString('base64')}),{status:200})});
 const rows=await transport.readSignals();
 assert.equal(rows.length,4);
 assert.ok(rows.every(r=>r.sha===null&&r.transport_status==='FETCHED'));
});
