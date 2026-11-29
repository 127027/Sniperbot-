// Diagnostic only: an operator-maintained schedule manifest is not an automation API.
// Times are UTC. A lease prevents stale schedule information from creating alarms.
export const GRACE_MS=10*60000;
// Bounded early-start allowance; run_at alone cannot prove scheduler slot identity.
export const EARLY_MS=3*60000;
const time=x=>typeof x==='string'?Date.parse(x):NaN;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/i.test(x);
const okTransport=x=>['FETCHED','NOT_MODIFIED'].includes(x);
export function watchFeeds(manifest,receipts,now){
 const generated=time(manifest?.generated_at),until=time(manifest?.valid_until);
 const valid=manifest?.version===1&&manifest.mode==='PAPER_ONLY'&&Number.isFinite(generated)&&generated<=now&&
  Number.isFinite(until)&&until>now&&until>generated&&until-generated<=24*3600000&&Array.isArray(manifest.dots);
 return Array.from({length:5},(_,i)=>{
  const dot=i+1,r=receipts.find(x=>x.dot===dot),rows=valid?manifest.dots.filter(x=>x?.dot===dot):[],s=rows.length===1?rows[0]:null;
  const base={dot,expected_at:null,deadline_at:null,run_at:r?.run_at??null,sha:r?.sha??null,
   read_at:r?.read_at??null,transport_status:r?.transport_status??'UNKNOWN',fresh_valid:r?.fresh_valid??null,error:r?.error??null};
  const result=(status,alarm=false,extra={})=>({...base,...extra,status,alarm});
  if(!s||typeof s.active!=='boolean')return result('SCHEDULE_UNKNOWN');
  if(!s.active)return result('PAUSED');
  const first=time(s.first_expected_at),interval=s.interval_minutes===60?3600000:s.interval_minutes===null?0:NaN;
  if(!Number.isFinite(first)||!Number.isFinite(interval)||first>=until)return result('SCHEDULE_UNKNOWN');
  if(now<first)return result('NOT_DUE',false,{expected_at:new Date(first).toISOString(),deadline_at:new Date(first+GRACE_MS).toISOString()});
  const latest=first+(interval?Math.floor((now-first)/interval)*interval:0);
  // Keep the last overdue slot visible during the next slot's grace period if it has not been satisfied.
  const read=time(r?.read_at),run=time(r?.run_at);
  const received=(slot)=>sha(r?.sha)&&Number.isFinite(run)&&run>=slot-EARLY_MS&&run<=read&&read<=now&&Number.isFinite(read)&&now-read<=5*60000;
  const expected=interval&&latest>first&&now<latest+GRACE_MS&&!received(latest-interval)?latest-interval:latest;
  const extra={expected_at:new Date(expected).toISOString(),deadline_at:new Date(expected+GRACE_MS).toISOString()};
  const due=now>=expected+GRACE_MS;
  if(!r||!okTransport(r.transport_status)||!Number.isFinite(read)||read>now||now-read>5*60000)
   return result('TRANSPORT_ERROR',due,extra);
  if(!sha(r.sha)||!Number.isFinite(run)||run>read)return result('INVALID_FEED',due,extra);
  if(received(expected)){
   if(r.fresh_valid!==true)return result('INVALID_FEED',due,extra);
   return result('OK',false,extra);
  }
  if(!due)return result('PENDING',false,extra);
  // An old valid or invalid feed is not a receipt for the expected run.
  return result('MISSED_RUN',true,extra);
 });
}
