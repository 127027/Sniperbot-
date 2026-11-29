// Lossless JSON snapshot delta codec; no trading decisions.
import {createHash} from 'node:crypto';
export const CHECKPOINT_INTERVAL_MS=3600000;
const copy=v=>JSON.parse(JSON.stringify(v));
const own=(o,k)=>Object.hasOwn(o,k);
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const key=c=>JSON.stringify([c.chain,c.address]);
function fail(){throw Error('CHECKPOINT_CHAIN_BROKEN');}
function candidates(s){
 if(!Array.isArray(s?.candidates))fail();
 const m=new Map();for(const c of s.candidates){const k=key(c);if(m.has(k))fail();m.set(k,c);}return m;
}
// Patch arbitrary JSON objects, including explicit field deletions. Arrays are replaced.
function diff(a,b){
 if(JSON.stringify(a)===JSON.stringify(b))return null;
 if(!plain(a)||!plain(b))return {value:b};
 const set=[],del=[];
 for(const k of Object.keys(a))if(!own(b,k))del.push(k);
 for(const k of Object.keys(b)){const p=own(a,k)?diff(a[k],b[k]):{value:b[k]};if(p)set.push([k,p]);}
 return {set,del,order:Object.keys(b)};
}
function apply(a,p){
 if(own(p,'value'))return copy(p.value);
 if(!plain(a)||!Array.isArray(p.set)||!Array.isArray(p.del)||!Array.isArray(p.order))fail();
 const m=new Map(Object.entries(a));for(const k of p.del)m.delete(k);
 for(const [k,v] of p.set)m.set(k,apply(m.get(k),v));
 if(m.size!==p.order.length||new Set(p.order).size!==m.size||p.order.some(k=>!m.has(k)))fail();
 return Object.fromEntries(p.order.map(k=>[k,m.get(k)]));
}
function evidence(c){const m=c.market??{};return {chain:c.chain,address:c.address,pool_address:m.pool??null,market_source:m.observation_kind??null,source_url:m.market_source??null,retrieved_at:m.retrieved_at??null,updated_at:c.last_refresh??null,price_usd:m.price_usd??null,liquidity_usd:m.liquidity_usd??null,volume_1h_usd:m.volume_1h_usd??null};}
export class ScanEncoder{
 constructor(interval=CHECKPOINT_INTERVAL_MS){if(!Number.isSafeInteger(interval)||interval<=0)throw Error('INVALID_CHECKPOINT_INTERVAL');this.interval=interval;this.previous=null;this.number=0;this.checkpointAt=null;this.deltaCount=0;this.lastObservedAt=null;}
 prepare(snapshot,at,removedReasons=new Map()){
  const current=copy(snapshot),next=candidates(current),prev=this.previous;
  const number=this.number+1,digest=hash(current),previous_digest=prev?hash(prev):null;
  const checkpoint=!prev||Math.floor(at/this.interval)!==Math.floor(this.checkpointAt/this.interval)||at<this.checkpointAt;
  const old=prev?candidates(prev):new Map(),removed=[];
  for(const [k,c] of old)if(!next.has(k))removed.push({...evidence(c),reason:removedReasons.get(c.address)??null});
  const common={format:1,number,previous_digest,digest,at};
  let data;
  if(checkpoint)data={...common,checkpoint_at:at,prev_checkpoint_at:this.checkpointAt,delta_count_expected:this.deltaCount,delta_count_present:this.deltaCount,complete:true,observed_scan_count:prev?this.deltaCount+1:0,observed_span_ms:prev?Math.max(0,this.lastObservedAt-this.checkpointAt):0,observation_interval_start:this.checkpointAt,observation_interval_end:this.lastObservedAt,snapshot:current,removed};
  else{
   const added=[],changed=[];
   for(const [k,c] of next){if(!old.has(k))added.push({evidence:evidence(c),candidate:c});else{const patch=diff(old.get(k),c);if(patch)changed.push({evidence:evidence(c),patch});}}
   const {candidates:ignored,...meta}=current;const {candidates:ignoredOld,...oldMeta}=prev;
   data={...common,checkpoint_at:this.checkpointAt,delta_number:this.deltaCount+1,added,changed,removed,order:[...next.keys()],meta:diff(oldMeta,meta),snapshot_order:Object.keys(current)};
  }
  // Commit encoder state only after journal append succeeds.
  return {kind:checkpoint?'scan_checkpoint':'scan_delta',data,commit:()=>{this.previous=current;this.number=number;this.lastObservedAt=at;if(checkpoint){this.checkpointAt=at;this.deltaCount=0;}else this.deltaCount++;}};
 }
}
export class ScanDecoder{
 constructor(){this.snapshot=null;this.number=0;this.checkpointAt=null;this.deltaCount=0;this.session=null;this.digest=null;}
 accept(row){
  if(row.kind==='scan'){this.snapshot=row.data.snapshot??null;this.number=0;this.session=null;return this.snapshot;}
  if(!['scan_checkpoint','scan_delta'].includes(row.kind))return null;
  const d=row.data;if(d?.format!==1||!Number.isSafeInteger(d.number)||d.at!==row.at)fail();
  const same=this.session===row.session&&this.number>0;
  if(same&&(d.number!==this.number+1||d.previous_digest!==this.digest))fail();
  if(row.kind==='scan_checkpoint'){
   if(d.complete!==true||d.delta_count_expected!==d.delta_count_present)fail();
   if(same&&(d.prev_checkpoint_at!==this.checkpointAt||d.delta_count_present!==this.deltaCount))fail();
   if(!same&&d.number===1&&(d.previous_digest!==null||d.prev_checkpoint_at!==null||d.delta_count_present!==0))fail();
   candidates(d.snapshot);this.snapshot=copy(d.snapshot);this.checkpointAt=d.checkpoint_at;this.deltaCount=0;
  }else{
   if(!same||d.checkpoint_at!==this.checkpointAt||d.delta_number!==this.deltaCount+1)fail();
   const m=candidates(this.snapshot);
   for(const c of d.removed){if(!m.delete(key(c)))fail();}
   for(const x of d.added){const k=key(x.candidate);if(m.has(k)||k!==key(x.evidence))fail();m.set(k,copy(x.candidate));}
   for(const x of d.changed){const k=key(x.evidence);if(!m.has(k))fail();const c=apply(m.get(k),x.patch);if(key(c)!==k)fail();m.set(k,c);}
   if(m.size!==d.order.length||new Set(d.order).size!==m.size||d.order.some(k=>!m.has(k)))fail();
   const {candidates:ignored,...meta}=this.snapshot;
   const next=d.meta?apply(meta,d.meta):meta;
   // Snapshot top-level key order does not affect the semantic result; preserve it for hash.
   const result={...next,candidates:d.order.map(k=>m.get(k))};
   if(!Array.isArray(d.snapshot_order)||Object.keys(result).length!==d.snapshot_order.length||new Set(d.snapshot_order).size!==d.snapshot_order.length||d.snapshot_order.some(k=>!own(result,k)))fail();
   this.snapshot=Object.fromEntries(d.snapshot_order.map(k=>[k,result[k]]));
   this.deltaCount++;
  }
  if(hash(this.snapshot)!==d.digest)fail();
  this.number=d.number;this.digest=d.digest;this.session=row.session;return this.snapshot;
 }
}
