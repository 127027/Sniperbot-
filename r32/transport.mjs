// Approved public market-only return channel. Fixed destination, no portfolio or credentials in payload.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);
const BASE='https://api.github.com/repos/127027/Sniperbot-/contents/';
export const DATA_BRANCH='r32-data';
import {verifyEvidence} from './mint-evidence.mjs';
import {POLICY} from './decision.mjs';
const num=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const mint=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
export function buildQueue(snapshot,now,evidence=new Map(),attempts=new Map()){
 const fields=c=>{const ev=verifyEvidence(evidence,{chain:c.chain,address:c.address,now});const attempt=attempts.get(c.chain+':'+c.address);return {mint_identity:ev.reason==='OK'?ev.identity:attempt||evidence.has(c.chain+':'+c.address)?'UNKNOWN':null,mint_identity_source:ev.source??null,mint_identity_checked_at:ev.observed_at??(attempt?new Date(attempt.at).toISOString():null),mint_identity_slot:ev.slot??null,mint_identity_ttl_until:ev.ttl_until??null,mint_identity_reason:ev.reason==='OK'?'OK':attempt?.reason??ev.reason};};
 const confirmed=c=>['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(c.market?.observation_kind);
 const candidates=(snapshot.candidates??[]).filter(c=>c.chain==='solana'&&mint(c.address)&&!c.market_stale&&c.market&&confirmed(c)&&
   Number.isFinite(Date.parse(c.market.retrieved_at))&&Date.parse(c.market.retrieved_at)<=now&&now-Date.parse(c.market.retrieved_at)<=300000)
 .map(c=>({chain:'solana',address:c.address,first_seen:num(c.first_seen),promoted:c.promoted===true,
   market:{symbol:typeof c.market.symbol==='string'?c.market.symbol.slice(0,80):null,
   pool:mint(c.market.pool)?c.market.pool:null,
   source:typeof c.market.market_source==='string'?c.market.market_source:null,
   observation_kind:c.market.observation_kind,liquidity_hint_usd:num(c.seed_liquidity_usd),
   liquidity_hint_source:typeof c.seed_source==='string'?c.seed_source:null,
   liquidity_confirmed:Number.isFinite(c.market.liquidity_usd),
   retrieved_at:c.market.retrieved_at,pair_created_at:num(c.market.pair_created_at),
   price_usd:num(c.market.price_usd),liquidity_usd:num(c.market.liquidity_usd),volume_1h_usd:num(c.market.volume_1h_usd),
   change_5m_pct:num(c.market.change_5m_pct),change_1h_pct:num(c.market.change_1h_pct),
   buys_5m:num(c.market.buys_5m),sells_5m:num(c.market.sells_5m)}}));
 // Research priority is NOT a trade recommendation. Unknown/zero liquidity never boosts rank.
 const ready=[],early=[],unknown=[],low=[];
 for(const c of candidates){
  const m=c.market;
  if(!m.liquidity_confirmed){unknown.push({...c,research_lane:'UNKNOWN_LIQUIDITY'});continue;}
  if(m.liquidity_usd<5000){low.push(c);continue;}
  const gate=m.liquidity_usd>=POLICY.minLiquidity&&m.volume_1h_usd>=POLICY.minVolume&&
    m.pair_created_at>0&&now-m.pair_created_at>=POLICY.minPairAge&&m.sells_5m>0&&m.buys_5m/m.sells_5m>=1.2;
  const turnover=Math.min(30,Math.max(0,m.volume_1h_usd??0)/m.liquidity_usd);
  const score=Math.log10(1+turnover)+Math.log10(1+m.liquidity_usd)/5+
    Math.min(3,Math.max(0,m.buys_5m??0)/Math.max(1,m.sells_5m??0))/5;
  (gate?ready:early).push({...c,research_lane:gate?'MARKET_GATES_MET':'EARLY_RESEARCH',queue_score:Math.round(score*10000)/10000});
 }
 for(const c of snapshot.candidates??[]){
  if(c.chain!=='solana'||!mint(c.address)||!c.seed||candidates.some(x=>x.address===c.address))continue;
  unknown.push({chain:'solana',address:c.address,first_seen:num(c.first_seen),promoted:c.promoted===true,
   market:{liquidity_usd:null,liquidity_confirmed:false,liquidity_hint_usd:num(c.seed_liquidity_usd),liquidity_hint_source:c.seed_source??null,retrieved_at:null},research_lane:'UNKNOWN_LIQUIDITY'});
 }
 const order=(a,b)=>b.queue_score-a.queue_score||a.address.localeCompare(b.address);
 ready.sort(order);early.sort(order);unknown.sort((a,b)=>(b.first_seen??0)-(a.first_seen??0)||a.address.localeCompare(b.address));
 // Reserve a limited research lane for early/unknown candidates without displacing actionable market observations.
 const selected=ready.slice(0,50);
 selected.push(...early.slice(0,Math.min(60-selected.length,Math.max(10,50-selected.length))));
 selected.push(...unknown.slice(0,Math.min(8,60-selected.length)));
 if(selected.length<60){
  const ids=new Set(selected.map(c=>c.address));
  selected.push(...[...ready,...early].filter(c=>!ids.has(c.address)).slice(0,60-selected.length));
 }
 const laneOrder={MARKET_GATES_MET:0,EARLY_RESEARCH:1,UNKNOWN_LIQUIDITY:2};
 selected.sort((a,b)=>laneOrder[a.research_lane]-laneOrder[b.research_lane]||(b.queue_score??0)-(a.queue_score??0)||a.address.localeCompare(b.address));
 return {version:1,mode:'PAPER_ONLY',generated_at:new Date(now).toISOString(),
 coverage:{identities:num(snapshot.coverage?.identities),fresh_market:num(snapshot.coverage?.fresh_market),
  // Safety invariant: seed-only liquidity must never qualify a market gate; this counter must remain zero.
  gate_from_seed_only:ready.filter(c=>!c.market.liquidity_confirmed).length,
  market_gates_met:ready.length,early_research:early.length,unknown_liquidity:unknown.length,below_research_liquidity:low.length,
  published_market_gates_met:selected.filter(c=>c.research_lane==='MARKET_GATES_MET').length},
 candidates:selected.map(c=>({...c,...fields(c)})),
 evidence_only:[...new Set([...evidence.keys(),...attempts.keys()])].filter(k=>k.startsWith('solana:')).map(k=>({chain:'solana',address:k.slice(7)})).filter(c=>mint(c.address)&&!selected.some(s=>s.address===c.address)).map(c=>({...c,...fields(c),market:null,lane:'EVIDENCE_ONLY'})).sort((a,b)=>Date.parse(b.mint_identity_checked_at??'1970-01-01')-Date.parse(a.mint_identity_checked_at??'1970-01-01')).slice(0,120),status:'MARKET_OBSERVATIONS_NOT_TRADE_SIGNALS'};
}
export class Transport{
 constructor({fetcher=fetch,tokenProvider=async()=>process.env.R32_GH_TOKEN||(await exec('gh',['auth','token'],{timeout:10000,windowsHide:true})).stdout.trim()}={}){
  this.fetcher=fetcher;this.tokenProvider=tokenProvider;this.cache=new Map();
 }
 async request(path,opts={}){
  const token=await this.tokenProvider();
  if(!token)throw Error('GITHUB_AUTH_REQUIRED');
  const url=BASE+path+(opts.method==='PUT'?'':'?ref='+DATA_BRANCH);
  return this.fetcher(url,{...opts,redirect:'error',signal:AbortSignal.timeout(15000),headers:{
   accept:'application/vnd.github+json',authorization:'Bearer '+token,'content-type':'application/json',...opts.headers}});
 }
 async readSignals(){
  const feeds=[];
  for(let dot=1;dot<=4;dot++){
   const path='r32/signals/dot-'+dot+'.json',cached=this.cache.get(path);
   try{
    const r=await this.request(path,{headers:cached?.etag?{'if-none-match':cached.etag}:{}});
    if(r.status===304&&cached){feeds.push({expected_dot:dot,feed:cached.feed,sha:cached.sha??null,transport_status:'NOT_MODIFIED',read_at:new Date().toISOString()});continue;}
    if(!r.ok)throw Error('HTTP '+r.status);
    const j=await r.json();
    const feed=JSON.parse(Buffer.from(j.content,'base64').toString('utf8'));
    const sha=typeof j.sha==='string'&&/^[a-f0-9]{40}$/i.test(j.sha)?j.sha:null;
    this.cache.set(path,{feed,sha,etag:r.headers.get('etag')});feeds.push({expected_dot:dot,feed,sha,transport_status:'FETCHED',read_at:new Date().toISOString()});
   }catch(e){feeds.push({expected_dot:dot,feed:null,sha:null,transport_status:'ERROR',read_at:new Date().toISOString(),error:String(e.message).slice(0,120)});}
  }
  return feeds;
 }
 // Separate diagnostic channel: never pass control files into mergeSignals.
 async readControl(){
  const read=async path=>{
   const cached=this.cache.get(path);
   try{
    const r=await this.request(path,{headers:cached?.etag?{'if-none-match':cached.etag}:{}});
    if(r.status===304&&cached)return {feed:cached.feed,sha:cached.sha,transport_status:'NOT_MODIFIED',read_at:new Date().toISOString(),error:null};
    if(!r.ok)throw Error('HTTP '+r.status);
    const j=await r.json(),feed=JSON.parse(Buffer.from(j.content,'base64').toString('utf8'));
    const sha=typeof j.sha==='string'&&/^[a-f0-9]{40}$/i.test(j.sha)?j.sha:null;
    this.cache.set(path,{feed,sha,etag:r.headers.get('etag')});
    return {feed,sha,transport_status:'FETCHED',read_at:new Date().toISOString(),error:null};
   }catch(e){return {feed:null,sha:null,transport_status:'ERROR',read_at:new Date().toISOString(),error:String(e.message).slice(0,120)};}
  };
  const [manifest,scorecard,qualityPolicy]=await Promise.all([read('r32/control/dot-schedule.json'),read('r32/signals/scorecard.json'),read('r32/control/quality-policy.json')]);
  return {manifest,scorecard,qualityPolicy};
 }
 async publish(snapshot,now,evidence,attempts){
  const path='r32/local/queue.json',payload=buildQueue(snapshot,now,evidence,attempts);
  for(let attempt=0;attempt<2;attempt++){
   const old=await this.request(path);
   if(!old.ok&&old.status!==404)throw Error('QUEUE_READ_HTTP_'+old.status);
   const sha=old.ok?(await old.json()).sha:undefined;
   const r=await this.request(path,{method:'PUT',body:JSON.stringify({branch:DATA_BRANCH,sha,
    message:'R32 public market queue',content:Buffer.from(JSON.stringify(payload)).toString('base64')})});
   if(r.status===409)continue;
   if(!r.ok)throw Error('QUEUE_WRITE_HTTP_'+r.status);
   const verify=await this.request(path);
   if(!verify.ok)throw Error('QUEUE_READBACK_HTTP_'+verify.status);
   const j=await verify.json();
   if(Buffer.from(j.content,'base64').toString('utf8')!==JSON.stringify(payload))throw Error('QUEUE_READBACK_MISMATCH');
   return {status:'PUBLISHED',sha:j.sha,count:payload.candidates.length};
  }
  throw Error('QUEUE_CONFLICT');
 }
}
