// Screening priority only. Never an executable BUY or a proof of safety.
// Point-in-time, same source and pool, preserve unknowns.
const finite=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0;
const change=(a,b)=>finite(a)&&a>0&&finite(b)?(b/a-1)*100:null;
function evaluateSeries(eligible,nowMs,maxAgeSeconds){
 const latest=eligible.at(-1),age=latest?(nowMs-Date.parse(latest.observed_at))/1000:null;
 if(!latest||age>maxAgeSeconds||!latest.pool_address||!latest.source_id)return {score:0,reason:"REFRESH_REQUIRED",age_seconds:age};
 const comparable=eligible.filter(p=>p.pool_address===latest.pool_address&&p.source_id===latest.source_id&&Date.parse(latest.observed_at)-Date.parse(p.observed_at)<=600000);
 const history=[...new Map(comparable.map(p=>[p.observed_at,p])).values()];
 const earlier=history.slice(0,-1).reverse().find(p=>Date.parse(latest.observed_at)-Date.parse(p.observed_at)>=60000);
 const price=earlier?change(earlier.price_usd,latest.price_usd):null;
 const volume=earlier?change(earlier.volume_5m_usd,latest.volume_5m_usd):null;
 const buys=earlier?change(earlier.buys_5m,latest.buys_5m):null;
 const buyers=earlier?change(earlier.unique_buyers_5m,latest.unique_buyers_5m):null;
 const liq=earlier?change(earlier.liquidity_usd,latest.liquidity_usd):null;
 const features={volume_zero_to_positive:earlier?.volume_5m_usd===0&&finite(latest.volume_5m_usd)&&latest.volume_5m_usd>0,buys_zero_to_positive:earlier?.buys_5m===0&&finite(latest.buys_5m)&&latest.buys_5m>0,price_change_percent:price,volume_change_percent:volume,buy_change_percent:buys,unique_buyer_change_percent:buyers,liquidity_change_percent:liq};
 if(!earlier||!finite(latest.liquidity_usd)||latest.liquidity_usd===0)return {score:0,reason:"EVIDENCE_INCOMPLETE",age_seconds:age,...features};
 // Heuristic prioritization, not calibrated alpha: don't chase a jump on price alone.
 const rising=(oldValue,newValue)=>finite(oldValue)&&finite(newValue)&&newValue>oldValue;
 const volumeRising=rising(earlier.volume_5m_usd,latest.volume_5m_usd), activityRising=rising(earlier.buys_5m,latest.buys_5m)||rising(earlier.unique_buyers_5m,latest.unique_buyers_5m);
 const demand=volumeRising&&activityRising;
 const pressure=finite(latest.buys_5m)&&finite(latest.sells_5m)&&latest.buys_5m>latest.sells_5m;
 if(!demand||!pressure||(liq!==null&&liq<=-20)||price===null||price< -10)return {score:0,reason:"NO_CONFIRMED_ACCELERATION",age_seconds:age,...features};
 const cap=x=>Math.max(0,Math.min(100,x??0));
 const score=Math.max(0,20+cap(volume)*0.3+cap(buys)*0.2+cap(buyers)*0.2+Math.min(10,Math.max(0,price))-Math.max(0,Math.min(50,(price-40)*0.5))-age/60);
 return {score,reason:"DEMAND_ACCELERATION",age_seconds:age,...features};
}

 // Choose a fresh series within the latest observed pool, not merely the
 // latest provider. Never borrow prices or volumes across providers/pools.
export function opportunityPriority(candidate,nowMs=Date.now(),maxAgeSeconds=600){
 const eligible=(candidate.market_history??[]).filter(p=>{
  const at=Date.parse(p?.observed_at),received=Date.parse(p?.received_at);
  return p?.chain_id===candidate.chain_id&&p.contract_address===candidate.contract_address&&Number.isFinite(at)&&Number.isFinite(received)&&at<=received&&received<=nowMs&&finite(p.price_usd)&&p.price_usd>0;
 }).sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at));

 const latest=eligible.at(-1);
 if(!latest||!latest.pool_address||!latest.source_id)return evaluateSeries(eligible,nowMs,maxAgeSeconds);
 const groups=new Map();
 for(const p of eligible){
  if(p.pool_address!==latest.pool_address||!p.source_id)continue;
  if(!groups.has(p.source_id))groups.set(p.source_id,[]);
  groups.get(p.source_id).push(p);
 }
 const results=[...groups].map(([source_id,points])=>({...evaluateSeries(points,nowMs,maxAgeSeconds),source_id,pool_address:latest.pool_address}));
 const positive=results.filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.age_seconds-b.age_seconds||a.source_id.localeCompare(b.source_id));
 // A positive source-specific lead is not cross-provider corroboration.
 return positive[0]??results.find(r=>r.source_id===latest.source_id)??evaluateSeries(eligible,nowMs,maxAgeSeconds);
}
