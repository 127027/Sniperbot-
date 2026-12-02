// Pure, point-in-time market screening. Never an executable trade decision.
// This fixed research policy is provisional, not backtest-calibrated.
export const SHADOW_POLICY=Object.freeze({fresh_seconds:120,window_seconds:600,min_points:3,min_span_seconds:60,min_liquidity_usd:1000,max_price_rise_pct:40,max_price_drop_pct:10,max_liquidity_drop_pct:20,max_leads:10});
const p=SHADOW_POLICY,at=Date.parse,known=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0;
const positive=x=>known(x)&&x>0;
const utc=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(x)&&Number.isFinite(at(x));
const str=x=>typeof x==='string'&&x.trim().length>0;
const pct=(a,b)=>positive(a)&&known(b)?(b/a-1)*100:null;
const rise=(a,b)=>known(a)&&known(b)&&b>a;
function usable(x,c,now){
 return x&&x.chain_id===c.chain_id&&x.contract_address===c.contract_address&&str(x.source_id)&&str(x.pool_address)&&utc(x.observed_at)&&utc(x.received_at)&&at(x.observed_at)<=at(x.received_at)&&at(x.received_at)<=now&&now-at(x.observed_at)<=p.window_seconds*1000&&positive(x.price_usd)&&['liquidity_usd','volume_5m_usd','buys_5m','sells_5m'].every(k=>x[k]==null||known(x[k]))&&['buys_5m','sells_5m'].every(k=>x[k]==null||Number.isSafeInteger(x[k]));
}
function evaluate(points,now){
 const m=new Map();let conflict=false;
 for(const x of points){const prior=m.get(x.observed_at);if(prior&&['price_usd','liquidity_usd','volume_5m_usd','buys_5m','sells_5m'].some(k=>prior[k]!==x[k]))conflict=true;else if(!prior)m.set(x.observed_at,x);}
 const series=[...m.values()].sort((a,b)=>at(a.observed_at)-at(b.observed_at)),first=series[0],last=series.at(-1),age=(now-at(last.observed_at))/1000,span=(at(last.observed_at)-at(first.observed_at))/1000;
 const base={source_id:last.source_id,pool_address:last.pool_address,point_count:series.length,span_seconds:span,age_seconds:age,first_observed_at:first.observed_at,last_observed_at:last.observed_at};
 const reject=reason=>({...base,reason});
 if(conflict)return reject('CONFLICTING_TIMESTAMP');
 if(age>p.fresh_seconds)return reject('STALE');
 if(series.length<p.min_points||span<p.min_span_seconds)return reject('INSUFFICIENT_SERIES');
 if(!series.every(x=>positive(x.liquidity_usd)&&known(x.volume_5m_usd)&&known(x.buys_5m)&&known(x.sells_5m)))return reject('MISSING_MARKET_FIELDS');
 if(series.some(x=>x.liquidity_usd<p.min_liquidity_usd))return reject('THIN_POOL');
 const price=pct(first.price_usd,last.price_usd),volume=pct(first.volume_5m_usd,last.volume_5m_usd),buys=pct(first.buys_5m,last.buys_5m),liquidity=pct(first.liquidity_usd,last.liquidity_usd);
 if(series.some((x,i)=>i>0&&pct(series[i-1].liquidity_usd,x.liquidity_usd)<=-p.max_liquidity_drop_pct)||liquidity<=-p.max_liquidity_drop_pct)return reject('LIQUIDITY_DROP');
 if(price>=p.max_price_rise_pct||price< -p.max_price_drop_pct||series.some(x=>pct(first.price_usd,x.price_usd)>=p.max_price_rise_pct))return reject('PRICE_OUTSIDE_EARLY_WINDOW');
 if(!rise(first.volume_5m_usd,last.volume_5m_usd)||!rise(first.buys_5m,last.buys_5m)||last.buys_5m<=last.sells_5m||!series.every((x,i)=>i===0||(x.volume_5m_usd>=series[i-1].volume_5m_usd&&x.buys_5m>=series[i-1].buys_5m)))return reject('DEMAND_NOT_CONFIRMED');
 const cap=x=>Math.max(0,Math.min(100,x??0));
 return {...base,reason:'EARLY_DEMAND_LEAD',score:20+cap(volume)*0.3+cap(buys)*0.2-age/60,price_change_pct:price,volume_change_pct:volume,buy_change_pct:buys,liquidity_change_pct:liquidity,volume_zero_to_positive:first.volume_5m_usd===0,buys_zero_to_positive:first.buys_5m===0,risk_status:'NOT_CHECKED',source_independence:'UNVERIFIED'};
}
export function buildLocalMarketShadow(catalog,{nowMs=Date.now()}={}){
 if(catalog?.mode!=='PAPER_ONLY'||!Array.isArray(catalog.candidates)||!Number.isFinite(nowMs))throw Error('SHADOW_INPUT_INVALID');
 const counts={total:catalog.candidates.length,with_usable_series:0,lead_assets:0,without_lead:0,series_checked:0,excluded_points:0},reason_counts={},leads=[],seen=new Set();
 const count=r=>{reason_counts[r]=(reason_counts[r]??0)+1;};
 for(const c of catalog.candidates){
  if(!c||!str(c.chain_id)||!str(c.contract_address)||c.asset_id!==c.chain_id+':'+c.contract_address||seen.has(c.asset_id)||!Array.isArray(c.market_history))throw Error('SHADOW_IDENTITY_INVALID');
  seen.add(c.asset_id);const groups=new Map();
  for(const x of c.market_history){if(!usable(x,c,nowMs)){counts.excluded_points++;continue;}const k=JSON.stringify([x.source_id,x.pool_address]);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(x);}
  if(!groups.size){count('NO_USABLE_SERIES');counts.without_lead++;continue;}
  counts.with_usable_series++;
  const results=[...groups.values()].map(s=>evaluate(s,nowMs));counts.series_checked+=results.length;
  for(const r of results)count(r.reason);
  const best=results.filter(x=>x.reason==='EARLY_DEMAND_LEAD').sort((a,b)=>b.score-a.score||a.age_seconds-b.age_seconds||a.pool_address.localeCompare(b.pool_address)||a.source_id.localeCompare(b.source_id))[0];
  if(best){counts.lead_assets++;leads.push({asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,...best});}else counts.without_lead++;
 }
 leads.sort((a,b)=>b.score-a.score||a.age_seconds-b.age_seconds||a.asset_id.localeCompare(b.asset_id));
 return {schema_version:'a02.local-market-shadow.v1',mode:'PAPER_ONLY',no_trade:true,trade_status:'BLOCKED_RESEARCH_PILOT',status:'OBSERVATION_ONLY',generated_at:new Date(nowMs).toISOString(),coverage_scope:'AVAILABLE_LOCAL_CATALOG_ONLY',global_market_coverage:'UNKNOWN',policy:p,counts,reason_counts,leads:leads.slice(0,p.max_leads)};
}
