// Local append-only evidence journal. No uploads, no network, no secrets.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {applyBuy,monitor,decide} from './decision.mjs';
import {fresh,identity} from './paper.mjs';
const VERSION=1;
const safeTime=t=>Number.isSafeInteger(t)&&t>=0;
const finite=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const mint=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const marketKey=x=>x.chain+':'+x.address;
export function shouldWrite(previous,next,{priority=false}={}){
 if(!previous)return true;
 if(Date.parse(next.retrieved_at)<Date.parse(previous.retrieved_at))return false;
 if(next.pool_address===previous.pool_address&&next.market_source===previous.market_source&&next.retrieved_at===previous.retrieved_at)return false;
 if(priority||next.pool_address!==previous.pool_address||next.market_source!==previous.market_source)return true;
 const elapsed=Date.parse(next.retrieved_at)-Date.parse(previous.retrieved_at);
 if(next.liquidity_usd===null&&previous.liquidity_usd===null)return elapsed>=15*60000;
 if(elapsed>=5*60000)return true;
 return ['price_usd','liquidity_usd','volume_1h_usd'].some(k=>{
  const a=previous[k],b=next[k];if(a===b)return false;
  if(a===null||b===null||a===0)return true;
  return Math.abs(b-a)/Math.abs(a)>0.005;
 });
}
export class Recorder{
 constructor(dir,{clock=Date.now,session=randomUUID()}={}){
  this.dir=path.join(dir,'records');this.clock=clock;this.session=session;this.seq=0;
  fs.mkdirSync(this.dir,{recursive:true});
  this.marketLast=null;this.firstSeen=null;this.judged=null;
 }
 // Lazy journal index: market dedup needs only recent days; immutable discoveries
 // and judgments use all retained history, not an independently mutable marker.
 loadMarketIndex(){
  if(this.marketLast)return;
  this.marketLast=new Map();this.firstSeen=new Set();this.judged=new Map();this.judgmentEvents=new Set();
  const cutoff=this.clock()-86400000;
  for(const r of readRecords(this.dir)){
   const d=r.data;if(!d||!mint(d.address)||d.chain!=='solana')continue;
   const k=marketKey(d);
   if(r.kind==='market'&&r.at>=cutoff)this.marketLast.set(k,d);
   if(r.kind==='first_seen')this.firstSeen.add(k);
   if(r.kind==='first_judged'||r.kind==='dot_judged'){
    if(!this.judged.has(k))this.judged.set(k,new Set());
    this.judged.get(k).add(d.dot);this.judgmentEvents.add(d.event_key);
   }
  }
 }
 appendMarket(chain,address,market,{priority=false}={}){
  const at=this.clock(),retrieved=Date.parse(market?.retrieved_at);
  if(chain!=='solana'||!mint(address)||!mint(market?.pool)||!['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(market?.observation_kind)||
    !Number.isFinite(retrieved)||retrieved>at||finite(market.price_usd)===null||market.price_usd<=0)return null;
  this.loadMarketIndex();
  const data={chain,address,pool_address:market.pool,market_source:market.observation_kind,source_url:market.market_source??null,retrieved_at:market.retrieved_at,at};
  for(const k of ['price_usd','liquidity_usd','volume_1h_usd','change_5m_pct','change_1h_pct','buys_5m','sells_5m','pair_created_at'])data[k]=finite(market[k]);
  const key=marketKey(data);
  if(!shouldWrite(this.marketLast.get(key),data,{priority:priority||this.judged.has(key)}))return null;
  const row=this.append('market',data);this.marketLast.set(key,data);return row;
 }
 appendFirstSeen(candidate){
  if(candidate?.chain!=='solana'||!mint(candidate.address))return null;
  this.loadMarketIndex();const key=marketKey(candidate);
  if(this.firstSeen.has(key))return null;
  const at=this.clock();
  const row=this.append('first_seen',{chain:candidate.chain,address:candidate.address,at,
   first_seen_at:safeTime(candidate.first_seen)?new Date(candidate.first_seen).toISOString():null,
   discovery_kinds:candidate.discovery_kinds??[],market_at_first_seen:null});
  this.firstSeen.add(key);return row;
 }
 appendJudgment(dot,a,feedSha){
  if(a?.chain!=='solana'||!mint(a.address)||!Number.isInteger(dot)||dot<1||dot>4||
    !['BUY','SELL'].includes(a.action)||!Number.isFinite(Date.parse(a.observed_at)))return null;
  this.loadMarketIndex();const key=marketKey(a),dots=this.judged.get(key)??new Set();
  const event_key=JSON.stringify([dot,a.address,a.action,a.observed_at,a.rank,a.quality_score,a.thesis,a.pool_address]);
  if(this.judgmentEvents.has(event_key))return null;
  const first=dots.size===0,at=this.clock();
  const row=this.append(first?'first_judged':'dot_judged',{chain:a.chain,address:a.address,dot,at,
   observed_at:a.observed_at,action:a.action,quality_score:finite(a.quality_score),verdict:a.verdict??null,
   pool_address:mint(a.pool_address)?a.pool_address:null,feed_sha:feedSha??null,was_first_dot:first,event_key});
  dots.add(dot);this.judged.set(key,dots);this.judgmentEvents.add(event_key);return row;
 }
 // Recover the hourly uniqueness key from the journal itself, not a separate
 // marker that could be lost between append and marker update. Single writer.
 appendHourly(data){
  if(!safeTime(data?.at)||!safeTime(data?.hour_start)||data.hour_start%3600000!==0||
    data.at<data.hour_start+3600000)throw Error('INVALID_HOURLY_WINDOW');
  // Search all journal days: a delayed report can have been written after midnight.
  if(readRecords(this.dir,{start:data.hour_start+3600000}).some(r=>r.kind==='hourly_report'&&r.data?.hour_start===data.hour_start))return null;
  return this.append('hourly_report',data);
 }
 append(kind,data){
  const at=data?.decision_at??data?.at??this.clock();if(!safeTime(at))throw Error('INVALID_RECORD_TIME');
  const row={version:VERSION,mode:'PAPER_ONLY',session:this.session,seq:++this.seq,at,kind,data};
  const file=path.join(this.dir,new Date(at).toISOString().slice(0,10)+'.jsonl');
  fs.appendFileSync(file,JSON.stringify(row)+'\n','utf8');return row;
 }
}
export function readRecords(dir,{start=null,end=null}={}){
 const rows=[];
 for(const name of fs.readdirSync(dir).filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&& (start===null||Date.parse(n.slice(0,10))+86400000>start)&&(end===null||Date.parse(n.slice(0,10))<end)).sort()){
  for(const [i,line] of fs.readFileSync(path.join(dir,name),'utf8').split('\n').entries()){
   if(!line.trim())continue;
   try{rows.push(JSON.parse(line));}catch{throw Error('INVALID_RECORD '+name+':'+(i+1));}
  }
 }
 return rows;
}
// Decision replay, NOT counterfactual strategy search. Uses recorded quotes only.
// Start state is an explicit snapshot; gaps/other sessions must be disclosed.
export function replay(rows,{start,end,initial}){
 if(!safeTime(start)||!safeTime(end)||end<=start||!initial||initial.version!==1)throw Error('INVALID_REPLAY_WINDOW');
 const s0=structuredClone(initial);let s=s0,last=start,previous=null;
 const counts={buy:0,sell:0,scan:0,entry_attempts:0,exit_attempts:0,toggles:0};
 const failures=[],sessions=new Set();
 for(const r of rows){
  if(r?.version!==VERSION||r.mode!=='PAPER_ONLY'||!safeTime(r.at))throw Error('INVALID_RECORD_SCHEMA');
  if(r.at<start||r.at>=end)continue;
  if(r.at<last)throw Error('OUT_OF_ORDER_RECORD');
  if(previous&&previous.session===r.session&&r.seq!==previous.seq+1)throw Error('RECORD_SEQUENCE_GAP');
  last=r.at;previous=r;sessions.add(r.session);
  const d=r.data??{};
  if(['market','first_seen','first_judged','dot_judged','shadow_exit'].includes(r.kind)){counts[r.kind]=(counts[r.kind]??0)+1;continue;}
  if(r.kind==='scan'){counts.scan++;continue;}
  if(r.kind==='toggle'){s={...s,enabled:d.enabled===true};counts.toggles++;continue;}
  if(r.kind==='entry'){
   counts.entry_attempts++;
   const {buys}=decide([d.candidate],r.at);
   if(!buys.length){failures.push({at:r.at,reason:'RECORDED_ENTRY_NOT_QUALIFIED'});continue;}
   const id=identity(buys[0]),hour=Math.floor(r.at/3600000);
   if(s.history.some(h=>h.id===id&&h.action==='BUY'&&Math.floor(Date.parse(h.at)/3600000)===hour))continue;
   const result=applyBuy(s,buys[0],d.candidate,r.at);s=result.state;if(result.reason==='BOUGHT')counts.buy++;
  }else if(r.kind==='exit'){
   counts.exit_attempts++;const result=monitor(s,d.id,d.evidence,r.at);s=result.state;
   if(['STOP_LOSS','TRAILING','LIQUIDITY_DROP','CENTRAL_SELL'].includes(result.reason))counts.sell++;
  }
 }
 return {mode:'PAPER_ONLY',kind:'RECORDED_DECISION_REPLAY',start,end,counts,sessions:sessions.size,
  covered_until:last,failures,state:s,limitations:'Not a full counterfactual backtest; missing quotes and market coverage cannot be reconstructed. Initial portfolio and journal continuity require validation.'};
}
