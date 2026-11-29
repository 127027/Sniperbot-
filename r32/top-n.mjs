// Observational ranking only. This module has no order or portfolio mutation API.
import {createHash} from 'node:crypto';
import {mergeSignals} from './signals.mjs';
export const TOP_N_EXIT_ENABLED=false; // Hard lock during shadow-only rollout.
export const TOP_N=10;
export const RANK_EXITS_PER_MINUTE=2; // Reserved for a separately approved execution mode.
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const recent=(t,now,age)=>Number.isFinite(Date.parse(t))&&Date.parse(t)<=now&&now-Date.parse(t)<=age;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const mint=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const clamp=x=>Math.max(0,Math.min(1,x));
export function freshInputs(feeds,receipts,now){
 return [1,2,3,4].flatMap(dot=>{
  const f=feeds.find(x=>x.expected_dot===dot),r=receipts.find(x=>x.dot===dot);
  return f&&r?.fresh_valid&&typeof r.sha==='string'&&/^[a-f0-9]{40}$/i.test(r.sha)&&r.sha===f.sha&&
   recent(r.read_at,now,15*60000)&&Math.floor(Date.parse(r.read_at)/3600000)===Math.floor(now/3600000)&&
   recent(f.feed?.run_at,now,3600000)&&f.feed?.dot===dot&&f.feed?.mode==='PAPER_ONLY'&&f.feed?.version===1&&
   Array.isArray(f.feed.advisories)&&f.feed.advisories.length<=20?[f]:[];
 });
}
export const feedKey=feeds=>hash(feeds.map(f=>[f.expected_dot,f.sha]));
export function buildTopN({candidates,feeds,positions=[],now,verifyEvidence,policy}){
 const byAddress=new Map();
 for(const f of feeds)for(const a of f.feed.advisories)
  if(a?.chain==='solana'&&mint(a.address))byAddress.set(a.address,true);
 // Apply the existing validator to each address separately, avoiding the global
 // ten-BUY truncation while retaining cross-feed vetoes and evidence rules.
 const judged=new Map();
 for(const address of byAddress.keys()){
  const subset=feeds.map(f=>({...f,feed:{...f.feed,advisories:f.feed.advisories.filter(a=>a?.address===address)}}));
  const result=mergeSignals(subset,now,{verifyEvidence,policy});
  const a=result.buys[0];
  if(a&&finite(a.quality_score)&&a.quality_score>=0&&a.quality_score<=100)judged.set(address,a);
 }
 const entries=[],seen=new Set();
 for(const c of candidates){
  const m=c.market;
  if(c.chain!=='solana'||!mint(c.address)||seen.has(c.address)||c.market_stale||
    !mint(m?.pool)||!['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(m.observation_kind)||
    !recent(m.retrieved_at,now,5*60000)||!finite(m.price_usd)||m.price_usd<=0||
    !finite(m.liquidity_usd)||m.liquidity_usd<0||!finite(m.volume_1h_usd)||m.volume_1h_usd<0||
    !finite(m.buys_5m)||m.buys_5m<0||!finite(m.sells_5m)||m.sells_5m<0)continue;
  seen.add(c.address);
  const a=judged.get(c.address),flow=m.buys_5m+m.sells_5m;
  const marketComponent=(clamp(Math.log10(1+m.volume_1h_usd)/6)+clamp(Math.log10(1+m.liquidity_usd)/6)+(flow?m.buys_5m/flow:0))/3;
  const qualityComponent=a?a.quality_score/100:0;
  const structureComponent=a?((a.meme_evidence?.classification==='MEME'?1:0)+(a.address_confirmation_strength==='TECHNICAL_CONFIRMED'?1:0)+1)/3:0;
  entries.push({chain:c.chain,address:c.address,score:100*(.45*marketComponent+.35*qualityComponent+.20*structureComponent),
   judged:!!a,quality_score:a?.quality_score??null,held:positions.some(p=>p.chain===c.chain&&p.address===c.address),
   sources:a?[a.dot]:[],pool_address:m.pool,market_retrieved_at:m.retrieved_at,price_usd:m.price_usd,
   liquidity_usd:m.liquidity_usd,volume_1h_usd:m.volume_1h_usd,buys_5m:m.buys_5m,sells_5m:m.sells_5m,
   market_source:m.observation_kind});
 }
 // Conservative interpretation of test 11: unjudged candidates never outrank
 // judged candidates. Within each class the weighted score determines rank.
 entries.sort((a,b)=>Number(b.judged)-Number(a.judged)||b.score-a.score||a.address.localeCompare(b.address));
 entries.forEach((e,i)=>e.rank=i+1);
 const judged_candidates=entries.filter(e=>e.judged).length;
 const snapshot_id=hash(entries.map(e=>[e.address,e.rank,e.pool_address,e.market_source,e.market_retrieved_at,e.price_usd,e.liquidity_usd,e.volume_1h_usd,e.buys_5m,e.sells_5m])).slice(0,16);
 return {version:1,mode:'PAPER_ONLY',computed_at:new Date(now).toISOString(),complete:feeds.length>=3&&entries.length>=20&&judged_candidates>=8,
  snapshot_id,feed_key:feedKey(feeds),candidates_seen:candidates.length,fresh_dots:feeds.map(f=>f.expected_dot),judged_candidates,entries,
  limitations:'Reachable Solana candidates only. Judged candidates precede unjudged candidates. No execution.'};
}
export function rankVerdict(snapshot,position,now){
 if(!snapshot?.complete||!recent(snapshot.computed_at,now,15*60000))return {verdict:'UNKNOWN'};
 const rank=snapshot.entries.find(e=>e.chain===position.chain&&e.address===position.address);
 if(!rank||!rank.judged||!Number.isInteger(rank.rank)||!recent(rank.market_retrieved_at,now,5*60000))return {verdict:'UNKNOWN'};
 if(rank.rank<=TOP_N)return {verdict:'IN',rank};
 if(!position.left_topn_id)return {verdict:'FIRST',rank};
 if(position.left_topn_id===snapshot.snapshot_id||position.left_topn_feed_key===snapshot.feed_key)return {verdict:'SAME',rank};
 return {verdict:'CONFIRMED',rank};
}
