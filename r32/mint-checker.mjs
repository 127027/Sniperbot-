// Background identity probes only; never authorizes a trade.
import fs from 'node:fs';
import path from 'node:path';
import {validMintAddress,verifyEvidence,recordEvidence,saveEvidence} from './mint-evidence.mjs';
const month=t=>new Date(t).toISOString().slice(0,7);
export class ProbeBudget{
 constructor(dir,{monthly=100000,minute=20}={}){
  this.file=path.join(dir,'mint-budget.json');this.monthly=monthly;this.minute=minute;
  this.state=null;this.error=null;
  try{this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));
   if(this.state.version!==1||this.state.mode!=='PAPER_ONLY'||!/^\d{4}-\d{2}$/.test(this.state.month)||!Number.isSafeInteger(this.state.used)||this.state.used<0||!Array.isArray(this.state.recent)||this.state.recent.some(t=>!Number.isSafeInteger(t)||t<0))throw Error('INVALID_BUDGET');
  }catch(e){if(e.code!=='ENOENT')this.error='BUDGET_READ_FAILED';}
 }
 reserve(now){
  if(this.error||!Number.isSafeInteger(now)||now<0)return false;
  const old=this.state,m=month(now);
  if(old&&(old.month>m||old.recent.some(t=>t>now))){this.error='BUDGET_CLOCK_ROLLBACK';return false;}
  const used=old?.month===m?old.used:0,recent=(old?.recent??[]).filter(t=>now-t<60000);
  if(used>=this.monthly||recent.length>=this.minute)return false;
  const next={version:1,mode:'PAPER_ONLY',month:m,used:used+1,recent:[...recent,now]};
  try{fs.writeFileSync(this.file+'.tmp',JSON.stringify(next));fs.renameSync(this.file+'.tmp',this.file);this.state=next;return true;}
  catch{this.error='BUDGET_WRITE_FAILED';return false;}
 }
}
export class MintWorker{
 constructor({dir,evidence,budget,inspect,clock=Date.now,canRun=()=>true,maxQueue=200}){
  Object.assign(this,{dir,evidence,budget,inspect,clock,canRun,maxQueue});
  this.queue=new Map();this.attempts=new Map();this.running=null;this.dropped=0;this.lastP1=null;this.backoffUntil=0;this.failures=0;this.error=null;
 }
 enqueue(rows){
  const now=this.clock();
  for(const r of rows){
   if(r.chain!=='solana'||!validMintAddress(r.address)||!Number.isInteger(r.prio)||r.prio<1||r.prio>5)continue;
   const k='solana:'+r.address;
   if(this.running===k||verifyEvidence(this.evidence,{chain:r.chain,address:r.address,now}).reason==='OK')continue;
   const last=this.attempts.get(k);if(last&&now-last.at<60000)continue;
   const old=this.queue.get(k);
   this.queue.set(k,{chain:r.chain,address:r.address,prio:Math.min(r.prio,old?.prio??5),queued_at:old?.queued_at??now});
  }
  const ordered=this.ordered();for(const [k] of ordered.slice(this.maxQueue)){this.queue.delete(k);this.dropped++;}
 }
 ordered(){return [...this.queue].sort((a,b)=>a[1].prio-b[1].prio||a[1].queued_at-b[1].queued_at||a[0].localeCompare(b[0]));}
 async tick(){
  if(this.running||!this.canRun()||this.clock()<this.backoffUntil||this.error)return;
  while(this.queue.size&&this.canRun()&&this.clock()>=this.backoffUntil&&!this.error){
   const [k,r]=this.ordered()[0],now=this.clock();
   if(verifyEvidence(this.evidence,{...r,now}).reason==='OK'){this.queue.delete(k);continue;}
   if(!this.budget.reserve(now))return;
   this.queue.delete(k);this.running=k;
   try{
    const result=await this.inspect(r.address);
    const at=this.clock(),matched=result?.chain===r.chain&&result.address===r.address;
    const accepted=matched&&recordEvidence(this.evidence,result,at);
    this.attempts.set(k,{chain:r.chain,address:r.address,at,identity:accepted?result.identity:'UNKNOWN',reason:matched?(result.error??(accepted?'OK':'INVALID_EVIDENCE')):'MISMATCH'});
    if(r.prio===1)this.lastP1=at;
    if(accepted){saveEvidence(this.dir,this.evidence);this.failures=0;}
    else if(result?.error==='RPC_AUTH'){this.error='RPC_AUTH';}
    else if(result?.retryable){this.failures++;this.backoffUntil=at+Math.min(600000,60000*2**Math.min(4,this.failures-1));}
   }catch{this.attempts.set(k,{chain:r.chain,address:r.address,at:this.clock(),identity:'UNKNOWN',reason:'PROBE_FAILED'});this.backoffUntil=this.clock()+60000;}
   finally{this.running=null;}
   if(this.attempts.size>2000)this.attempts.delete(this.attempts.keys().next().value);
  }
 }
 diagnostics(){
  const now=this.clock(),rows=[...this.queue.values()],waiting={};for(const r of rows)waiting[r.prio]=(waiting[r.prio]??0)+1;
  return {waiting,queued:rows.length,dropped:this.dropped,running:this.running?1:0,never_checked:rows.filter(r=>!this.attempts.has('solana:'+r.address)&&!this.evidence.has('solana:'+r.address)).length,last_p1_at:this.lastP1,oldest_wait_ms:rows.length?Math.max(...rows.map(r=>now-r.queued_at)):0,backoff_until:this.backoffUntil,error:this.error??this.budget.error,budget:this.budget.state?.used??0};
 }
}
