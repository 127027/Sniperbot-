// Local append-only evidence journal. No uploads, no network, no secrets.
import fs from 'node:fs';
import path from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {randomUUID} from 'node:crypto';
import {ScanEncoder,ScanDecoder,CHECKPOINT_INTERVAL_MS} from './scan-journal.mjs';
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
 constructor(dir,{clock=Date.now,session=randomUUID(),checkpointInterval=Number(process.env.R32_CHECKPOINT_INTERVAL_MS??CHECKPOINT_INTERVAL_MS)}={}){
  this.dir=path.join(dir,'records');this.clock=clock;this.session=session;this.seq=0;
  fs.mkdirSync(this.dir,{recursive:true});
  this.marketLast=null;this.firstSeen=null;this.judged=null;this.scanEncoder=new ScanEncoder(checkpointInterval);
 }
 // Lazy journal index: market dedup needs only recent days; immutable discoveries
 // and judgments use all retained history, not an independently mutable marker.
 resetIndex(){
  this.marketLast=new Map();this.firstSeen=new Set();this.judged=new Map();this.judgmentEvents=new Set();
  this.hourlyKeys=new Set();this.shadowKeys=new Set();
 }
 indexRow(r){
  const d=r.data;
  if(r.kind==='hourly_report'&&safeTime(d?.hour_start))this.hourlyKeys.add(d.hour_start);
  if(r.kind==='shadow_exit'&&typeof d?.event_key==='string')this.shadowKeys.add(d.event_key);
  if(!d||!mint(d.address)||d.chain!=='solana')return;
  const k=marketKey(d);
  if(r.kind==='market'&&r.at>=this.clock()-86400000)this.marketLast.set(k,d);
  if(r.kind==='first_seen')this.firstSeen.add(k);
  if(r.kind==='first_judged'||r.kind==='dot_judged'){
   if(!this.judged.has(k))this.judged.set(k,new Set());
   this.judged.get(k).add(d.dot);this.judgmentEvents.add(d.event_key);
  }
 }
 async init(){
  if(this.indexReady)return;
  if(this.initializing)throw Error('INDEX_INITIALIZING');
  this.initializing=true;this.resetIndex();
  try{await readRecordsWindow(this.dir,{},r=>this.indexRow(r));this.indexReady=true;}
  catch(e){this.marketLast=null;throw e;}
  finally{this.initializing=false;}
 }
 loadMarketIndex(){
  if(this.indexReady)return;
  if(this.initializing)throw Error('INDEX_INITIALIZING');
  throw Error('INDEX_NOT_INITIALIZED_USE_INIT');
 }
 hasShadowExit(key){this.loadMarketIndex();return this.shadowKeys.has(key);}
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
  this.loadMarketIndex();
  if(this.hourlyKeys.has(data.hour_start))return null;
  return this.append('hourly_report',data);
 }
 appendScan(snapshot,removedReasons){
  const next=this.scanEncoder.prepare(snapshot,this.clock(),removedReasons);
  const row=this.append(next.kind,next.data);next.commit();return row;
 }
 append(kind,data){
  if(this.initializing)throw Error('INDEX_INITIALIZING');
  const at=data?.decision_at??data?.at??this.clock();if(!safeTime(at))throw Error('INVALID_RECORD_TIME');
  const row={version:VERSION,mode:'PAPER_ONLY',session:this.session,seq:++this.seq,at,kind,data};
  const file=path.join(this.dir,new Date(at).toISOString().slice(0,10)+'.jsonl');
  fs.appendFileSync(file,JSON.stringify(row)+'\n','utf8');
  if(this.indexReady)this.indexRow(row);return row;
 }
}
const MAX_LINE_BYTES=32*1024*1024;
function dayFiles(dir,{start=null,end=null}={}){
 return fs.readdirSync(dir).filter(n=>/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)&&
 (start===null||Date.parse(n.slice(0,10))+86400000>start)&&
 (end===null||Date.parse(n.slice(0,10))<end)).sort();
}
function parseRow(line,name,n){
 if(!line.trim())return null;
 try{return JSON.parse(line);}catch{throw Error('INVALID_RECORD '+name+':'+n);}
}
// Compatibility iterator for synchronous callers. Bounded chunks, never a whole day.
export function* iterateRecords(dir,{start=null,end=null,kinds=null}={}){
 for(const name of dayFiles(dir,{start,end})){
  const fd=fs.openSync(path.join(dir,name),'r'),buf=Buffer.alloc(65536);
  const dec=new StringDecoder('utf8');let tail='',n=0,read;
  try{
   while((read=fs.readSync(fd,buf,0,buf.length,null))>0){
    const parts=(tail+dec.write(buf.subarray(0,read))).split('\n');tail=parts.pop();
    for(const line of parts){n++;if(Buffer.byteLength(line)>MAX_LINE_BYTES)throw Error('RECORD_TOO_LARGE '+name+':'+n);
     const r=parseRow(line,name,n);if(r&&(start===null||r.at>=start)&&(end===null||r.at<end)&&(!kinds||kinds.has(r.kind)))yield r;}
    if(Buffer.byteLength(tail)>MAX_LINE_BYTES)throw Error('RECORD_TOO_LARGE '+name+':'+(n+1));
   }
   tail+=dec.end();if(tail){n++;const r=parseRow(tail,name,n);if(r&&(start===null||r.at>=start)&&(end===null||r.at<end)&&(!kinds||kinds.has(r.kind)))yield r;}
  }finally{fs.closeSync(fd);}
 }
}
// Async bounded byte framing. Do not assume event timestamps are monotone.
export async function readRecordsWindow(dir,{start=null,end=null,kinds=null,onProgress=null,onlyFile=null,onLineBytes=null}={},onRow){
 let bytesRead=0;
 for(const name of dayFiles(dir,{start,end}).filter(n=>onlyFile===null||n===onlyFile)){
  const stream=fs.createReadStream(path.join(dir,name),{highWaterMark:65536});
  let fragments=[],length=0,n=0;
  const consume=async()=>{
   n++;if(onLineBytes)onLineBytes(length);const line=Buffer.concat(fragments,length).toString('utf8');fragments=[];length=0;
   const r=parseRow(line,name,n);
   if(r&&(start===null||r.at>=start)&&(end===null||r.at<end)&&(!kinds||kinds.has(r.kind)))await onRow(r);
  };
  for await(const chunk of stream){
   bytesRead+=chunk.length;if(onProgress)onProgress(bytesRead);
   let pos=0;
   while(pos<chunk.length){
    const i=chunk.indexOf(10,pos),stop=i<0?chunk.length:i,part=chunk.subarray(pos,stop);
    length+=part.length;if(length>MAX_LINE_BYTES)throw Error('RECORD_TOO_LARGE '+name+':'+(n+1));
    if(part.length)fragments.push(part);
    if(i>=0)await consume();
    pos=i<0?chunk.length:i+1;
   }
  }
  if(length)await consume();
 }
}
/** @deprecated Small fixtures only; use readRecordsWindow or iterateRecords for journals. */
export function readRecords(dir,options={}){
 const bytes=dayFiles(dir,options).reduce((n,name)=>n+fs.statSync(path.join(dir,name)).size,0);
 if(bytes>32*1024*1024)throw Error('ARRAY_READER_LIMIT_USE_STREAM');
 return [...iterateRecords(dir,options)];
}
// Decision replay, NOT counterfactual strategy search. Uses recorded quotes only.
// Start state is an explicit snapshot; gaps/other sessions must be disclosed.
export function replay(rows,{start,end,initial}){
 if(!safeTime(start)||!safeTime(end)||end<=start||!initial||initial.version!==1)throw Error('INVALID_REPLAY_WINDOW');
 const s0=structuredClone(initial);let s=s0,last=start,previous=null;
 const counts={buy:0,sell:0,scan:0,entry_attempts:0,exit_attempts:0,toggles:0};
 const failures=[],sessions=new Set(),decoder=new ScanDecoder();
 for(const r of rows){
  if(r?.version!==VERSION||r.mode!=='PAPER_ONLY'||!safeTime(r.at))throw Error('INVALID_RECORD_SCHEMA');
  if(r.at>=end)continue;
  if(['scan','scan_checkpoint','scan_delta'].includes(r.kind))decoder.accept(r);
  if(r.at<start)continue;
  if(r.at<last)throw Error('OUT_OF_ORDER_RECORD');
  if(previous&&previous.session===r.session&&r.seq!==previous.seq+1)throw Error('RECORD_SEQUENCE_GAP');
  last=r.at;previous=r;sessions.add(r.session);
  const d=r.data??{};
  if(['market','first_seen','first_judged','dot_judged','shadow_exit'].includes(r.kind)){counts[r.kind]=(counts[r.kind]??0)+1;continue;}
  if(['scan','scan_checkpoint','scan_delta'].includes(r.kind)){counts.scan++;continue;}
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
