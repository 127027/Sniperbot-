import test from 'node:test';
import assert from 'node:assert/strict';
import {Scanner,extract,upsert,nextBatch,prune,normalize,TTL,sources,retryAfterUntil} from './scanner.mjs';
const a='A'.repeat(32), b='B'.repeat(32), p='C'.repeat(32);
const t=1795876980000;
const lead=(address,kind='new_pool')=>({address,kind,source:'fixture'});
const pair={chainId:'solana',baseToken:{address:a,symbol:'FIXTURE'},pairAddress:p,priceUsd:'0.01',liquidity:{usd:null}};
test('first observation persists, promotion labeled, case sensitive',()=>{
  const u=new Map(); upsert(u,lead(a),t);upsert(u,lead(a,'boost'),t+1000);upsert(u,lead(a.toLowerCase()),t+1000);
  assert.equal(u.get(a).first_seen,t);assert.equal(u.get(a).promoted,true);assert.equal(u.size,2);
});
test('rotation prioritizes unattempted; age from last actual sighting',()=>{
  const u=new Map();upsert(u,lead(a),t);upsert(u,lead(b),t+1);u.get(a).last_attempt=t+2;
  assert.equal(nextBatch(u,1)[0].address,b);prune(u,t+TTL+1);assert.equal(u.has(a),false);assert.equal(u.has(b),true);
});
test('pool extraction uses base token not pool ID',()=>{
  const j={data:[{id:'solana_'+p,relationships:{base_token:{data:{id:'solana_'+a}}}}]};
  assert.deepEqual(extract(j,sources[0]).map(x=>x.address),[a]);
  assert.equal(normalize(b,[pair],t),null);assert.equal(normalize(a,[pair],t).liquidity_usd,null);
});
test('full discovery to exact quote observation, no trading approval',async()=>{
  const f=async url=>({ok:true,status:200,json:async()=>url.includes('geckoterminal')?
    {data:[{relationships:{base_token:{data:{id:'solana_'+a}}}}]}:url.includes('/tokens/v1/')?[pair]:[]});
  const s=new Scanner({fetcher:f,clock:()=>t});const r=await s.cycle();
  assert.equal(r.coverage.identities,1);assert.equal(r.coverage.fresh_market,1);
  assert.equal(r.candidates[0].market.risk,'UNKNOWN');assert.equal(r.candidates[0].market.sellability,'UNKNOWN');
});
test('429 backoff, keep last data but mark stale after failure',async()=>{
  let fail=false,now=t;
  const f=async url=>url.includes('/tokens/v1/')&&fail?{ok:false,status:429,headers:{get:()=> '120'}}:
    {ok:true,status:200,json:async()=>url.includes('geckoterminal')?
    {data:[{relationships:{base_token:{data:{id:'solana_'+a}}}}]}:url.includes('/tokens/v1/')?[pair]:[]};
  const s=new Scanner({fetcher:f,clock:()=>now});await s.cycle();fail=true;now+=60000;
  const r=await s.cycle();assert.equal(r.candidates[0].market.price_usd,0.01);
  assert.equal(r.candidates[0].market_stale,true);assert.equal(r.backoff['api.dexscreener.com'],now+120000);
});

test('fresh Dot discoveries have bounded priority without starving rotation',()=>{
 const u=new Map();upsert(u,lead(a),t);upsert(u,lead(b),t+1);u.get(b).dot_priority_until=t+100000;
 assert.equal(nextBatch(u,3,t)[0].address,b);assert.equal(nextBatch(u,3,t).length,2);
});

test('discovery liquidity stays a hint when exact pool lookup has no result',async()=>{
 const f=async url=>({ok:true,status:200,json:async()=>url.includes('/pools/multi/')?{data:[]}:url.includes('geckoterminal')?
  {data:[{id:'solana_'+p,relationships:{base_token:{data:{id:'solana_'+a}}},
  attributes:{address:p,base_token_price_usd:'0.01',reserve_in_usd:'25000',volume_usd:{h1:'30000'}}}]}:
  url.includes('/tokens/v1/')?[pair]:[]});
 const scanner=new Scanner({fetcher:f,clock:()=>t});const r=await scanner.cycle();
 assert.equal(r.candidates[0].market.liquidity_usd,null);assert.equal(r.candidates[0].seed_liquidity_usd,25000);
 assert.equal(r.candidates[0].market.pool,p);
 assert.equal(r.candidates[0].market.risk,'UNKNOWN');
 assert.equal(r.candidates[0].market_stale,false);
});
test('discovery never borrows liquidity from a different pool',async()=>{
 const f=async url=>({ok:true,status:200,json:async()=>url.includes('geckoterminal')?
  {data:[{id:'solana_'+b,relationships:{base_token:{data:{id:'solana_'+a}}},
  attributes:{address:b,base_token_price_usd:'0.01',reserve_in_usd:'25000'}}]}:
  url.includes('/tokens/v1/')?[pair]:[]});
 const scanner=new Scanner({fetcher:f,clock:()=>t});const r=await scanner.cycle();
 assert.equal(r.candidates[0].market.pool,p);
 assert.equal(r.candidates[0].market.liquidity_usd,null);
});
test('refresh budget increases after full successful cycle and reduces after 429',async()=>{
 const u=new Map();
 for(let i=0;i<400;i++){const address='A'.repeat(30)+'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Math.floor(i/58)]+'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[i%58];upsert(u,lead(address),t);}
 let fail=false,calls=0;
 const f=async url=>{if(url.includes('/tokens/v1/')){calls++;if(fail)return {ok:false,status:429,headers:{get:()=> '60'}};}
 return {ok:true,status:200,json:async()=>url.includes('geckoterminal')?{data:[]}:[]};};
 const scanner=new Scanner({fetcher:f,clock:()=>t,universe:u});
 await scanner.cycle();assert.equal(calls,10);assert.equal(scanner.batchBudget,15);
 fail=true;calls=0;await scanner.cycle();assert.equal(calls,1);assert.equal(scanner.batchBudget,7);
});

test('secondary liquidity lookup requires exact mint and exact pool',async()=>{
 const u=new Map();upsert(u,lead(a),t);
 const gtRow={id:'solana_'+p,relationships:{base_token:{data:{id:'solana_'+a}}},attributes:{address:p,base_token_price_usd:'0.01',reserve_in_usd:'24000',volume_usd:{h1:'30000'}}};
 let matched=false;
 const f=async url=>({ok:true,status:200,json:async()=>url.includes('/pools/multi/')?(matched?{data:[gtRow]}:{data:[{...gtRow,relationships:{base_token:{data:{id:'solana_'+b}}}}]}):url.includes('geckoterminal')?{data:[]}:url.includes('/tokens/v1/')?[pair]:[]});
 const scanner=new Scanner({fetcher:f,clock:()=>t,universe:u});
 let r=await scanner.cycle();assert.equal(r.candidates[0].market.liquidity_usd,null);
 matched=true;r=await scanner.cycle();assert.equal(r.candidates[0].market.liquidity_usd,24000);
 assert.equal(r.candidates[0].market.pool,p);assert.equal(r.candidates[0].market.risk,'UNKNOWN');assert.equal(r.candidates[0].market.observation_kind,'GECKO_EXACT_POOL');
});

test('seed only never refreshes market and legacy rows are invalidated',()=>{
 const u=new Map(),j={data:[{id:'solana_'+p,relationships:{base_token:{data:{id:'solana_'+a}}},attributes:{address:p,base_token_price_usd:'1',reserve_in_usd:'50000'}}]};
 const x=extract(j,sources[0],t)[0];assert.equal(x.market,undefined);assert.equal(x.seed.observed_at,null);assert.equal(x.seed.executable,false);assert.equal(x.seed.fetched_at,new Date(t).toISOString());
 upsert(u,x,t);assert.equal(u.get(a).last_refresh,0);assert.equal(u.get(a).market,undefined);
 u.get(a).market={liquidity_usd:50000,retrieved_at:new Date(t).toISOString()};u.get(a).last_refresh=t;
 const scanner=new Scanner({universe:u,clock:()=>t});assert.equal(scanner.snapshot().candidates[0].market_stale,true);assert.equal(u.get(a).last_refresh,0);
});

test('429 backoff starts at delayed response, not request start',async()=>{
 let clock=t;
 const s=new Scanner({clock:()=>clock,fetcher:async()=>{clock+=3000;return {ok:false,status:429,headers:{get:()=> '60'}};}});
 await assert.rejects(s.request(sources[0].url),/HTTP 429/);
 assert.equal(s.backoff['api.geckoterminal.com'],t+63000);
 assert.notEqual(s.backoff['api.geckoterminal.com'],t+60000);
});
test('Retry-After seconds, HTTP date, past, missing and invalid have safe minimum',()=>{
 assert.equal(retryAfterUntil('120',t),t+120000);
 assert.equal(retryAfterUntil('0',t),t+60000);
 assert.equal(retryAfterUntil(new Date(t+180000).toUTCString(),t),t+180000);
 for(const raw of [new Date(t-60000).toUTCString(),null,'','invalid'])assert.equal(retryAfterUntil(raw,t),t+60000);
});
test('pending exact pool uses DEX during Gecko backoff without borrowing another pool',async()=>{
 const u=new Map();upsert(u,lead(a),t);u.get(a).market=normalize(a,[pair],t);u.get(a).last_refresh=t;
 const calls=[],other={...pair,pairAddress:b,liquidity:{usd:99999}};
 const scanner=new Scanner({universe:u,clock:()=>t,backoff:{'api.geckoterminal.com':t+60000},fetcher:async(url,opts,priority)=>{
 calls.push({url,priority});
 return {ok:true,status:200,json:async()=>url.includes('/tokens/v1/')?(priority===5?[other,{...pair,liquidity:{usd:24000}}]:[pair]):[]};
 }});
 const r=await scanner.cycle();
 assert.ok(calls.every(x=>!x.url.includes('geckoterminal')));
 assert.equal(calls[0].priority,5);assert.equal(r.candidates[0].market.pool,p);
 assert.equal(r.candidates[0].market.liquidity_usd,24000);assert.equal(r.candidates[0].market.observation_kind,'DEX_SCREENER_EXACT');
 assert.equal(r.pending_liquidity.length,0);
});
test('liquidity retry survives repeated 429 and snapshot restart, ahead of discovery',async()=>{
 let now=t;const u=new Map();upsert(u,lead(a),now);u.get(a).market=normalize(a,[pair],now);u.get(a).last_refresh=now;
 const calls=[];let deny=true;
 const fetcher=async(url,opts,priority)=>{
 calls.push({url,priority});
 if(url.includes('/pools/multi/')&&deny)return {ok:false,status:429,headers:{get:()=> '60'}};
 return {ok:true,status:200,json:async()=>url.includes('/pools/multi/')?{data:[{id:'solana_'+p,relationships:{base_token:{data:{id:'solana_'+a}}},attributes:{address:p,base_token_price_usd:'0.01',reserve_in_usd:'24000'}}]}:url.includes('geckoterminal')?{data:[]}:url.includes('/tokens/v1/')?[pair]:[]};
 };
 let scanner=new Scanner({universe:u,clock:()=>now,fetcher});
 let snap=await scanner.cycle();assert.equal(calls[0].priority,5);assert.equal(snap.pending_liquidity.length,1);
 assert.equal(snap.candidates[0].market.liquidity_usd,null);
 now+=60001;calls.length=0;
 scanner=new Scanner({universe:new Map(snap.candidates.map(c=>[c.address,c])),backoff:snap.backoff,pending_liquidity:snap.pending_liquidity,clock:()=>now,fetcher});
 snap=await scanner.cycle();assert.ok(calls[0].url.includes('/pools/multi/'));assert.equal(snap.pending_liquidity.length,1);
 assert.equal(snap.candidates[0].market.liquidity_usd,null);
 now+=60001;calls.length=0;deny=false;snap=await scanner.cycle();
 assert.ok(calls[0].url.includes('/pools/multi/'));assert.equal(snap.pending_liquidity.length,0);
 assert.equal(snap.candidates[0].market.liquidity_usd,24000);assert.equal(snap.candidates[0].market.observation_kind,'GECKO_EXACT_POOL');
});
test('pending pool identities remain separate and missing exact reply never confirms liquidity',async()=>{
 const u=new Map();upsert(u,lead(a),t);u.get(a).market=normalize(a,[pair],t);u.get(a).last_refresh=t;
 const pending_liquidity=[p,b].map(pool=>({chain:'solana',address:a,pool,created_at:t}));
 const s=new Scanner({universe:u,pending_liquidity,clock:()=>t,backoff:{'api.geckoterminal.com':t+60000},fetcher:async(url,opts,priority)=>({ok:true,status:200,json:async()=>url.includes('/tokens/v1/')?(priority===5?[{...pair,pairAddress:b,liquidity:{usd:99999}}]:[pair]):[]})});
 const r=await s.cycle();assert.equal(r.candidates[0].market.pool,p);assert.equal(r.candidates[0].market.liquidity_usd,null);
 assert.deepEqual(r.pending_liquidity.map(x=>x.pool),[p]);
});
