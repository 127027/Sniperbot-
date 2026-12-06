import {readFileSync,writeFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";

const [localPath,publicPath,archivePath,destination,...options]=process.argv.slice(2);
if(!localPath||!publicPath||!archivePath||!destination||options.length%2)throw Error("USAGE: combine-evidence.mjs LOCAL_REPORT PUBLIC_SAMPLE_SUMMARY ARCHIVE FINAL_REPORT [--coingecko REFERENCE] [--watch WATCH_REPLAY] [--pool-sample HISTORICAL_POOL_SAMPLE]");
const optionPaths=new Map();
for(let i=0;i<options.length;i+=2){
 const name=options[i];
 if(!["--coingecko","--watch","--pool-sample"].includes(name)||optionPaths.has(name))throw Error("EVIDENCE_OPTION_INVALID");
 optionPaths.set(name,options[i+1]);
}
const optionalRead=key=>optionPaths.has(key)?JSON.parse(readFileSync(optionPaths.get(key),"utf8")):null;
const local=JSON.parse(readFileSync(localPath,"utf8"));
const publicSamples=JSON.parse(readFileSync(publicPath,"utf8"));
const currentReference=optionalRead("--coingecko"),watchReplay=optionalRead("--watch");
const poolSample=optionalRead("--pool-sample");
if(local.schema!=="a02.observed-market-year.v1"||local.coverage.total_calendar_days!==339||!Array.isArray(local.events)||!Array.isArray(local.daily))throw Error("LOCAL_REPORT_INVALID");
if(poolSample&&(poolSample.schema_version!=="a02.external-pool-ohlcv-reference.v1"||poolSample.count!==poolSample.bars?.length||poolSample.http_status!==200||poolSample.currency!=="USD"))throw Error("POOL_SAMPLE_INVALID");
if(watchReplay&&(watchReplay.scope!=="OBSERVED_PAPER_ONLY_WATCH_REPLAY"||watchReplay.window?.end!==local.requested_window.cutoff_utc||
 watchReplay.doubling_episodes?.total!==local.totals.exact_series_episodes))throw Error("WATCH_REPLAY_REPORT_MISMATCH");

function buckets(keys,measure){
 const groups=new Map();
 for(const day of local.daily){
  const key=keys(day.day),group=groups.get(key)??{period:key,calendar_days:0,days_with_local_points:0,observations:0,rises:0};
  group.calendar_days++;
  if(day.observations!==null){
   group.days_with_local_points++;
   group.observations+=day.observations;
   group.rises+=measure(day);
  }
  groups.set(key,group);
 }
 return [...groups.values()].map(g=>g.days_with_local_points?g:{...g,observations:null,rises:null});
}

const month=day=>day.slice(0,7);
const monday=day=>{
 const date=new Date(day+"T00:00:00Z"),weekday=(date.getUTCDay()+6)%7;
 return new Date(date.getTime()-weekday*86_400_000).toISOString().slice(0,10);
};
const first=local.requested_window.from_day;
const totals=local.totals;
const cutoff=local.requested_window.cutoff_utc;
const db=new DatabaseSync(archivePath,{readOnly:true});
let hours,events,currentComparison=null;

function enrichEventContexts(){
 const lookup=db.prepare(`SELECT DISTINCT market_cap_usd,observation_time_basis,origin FROM market_points
  WHERE chain_id=? AND contract_address=? AND pool_address=? AND source_id=? AND received_at=? AND observed_at=? AND price_usd=?`);
 const names=["anchor","first_double","peak"];
 return local.events.map(event=>{
  const rep=event.representative;
  const identity=[rep.chain_id,rep.contract_address,rep.pool_address,rep.source_id];
  const contexts=names.map(name=>{
   const point=rep[name];
   const rows=lookup.all(...identity,point.received_at,point.observed_at,point.price_usd);
   if(!rows.length)throw Error("REPORT_ARCHIVE_POINT_MISMATCH");
   const marketCaps=[...new Set(rows.map(row=>row.market_cap_usd).filter(Number.isFinite))];
   return [name,{market_cap_usd:marketCaps.length===1?marketCaps[0]:null,
    market_cap_status:marketCaps.length>1?"CONFLICT":marketCaps.length===1?"PROVIDER_REPORTED":"NOT_AVAILABLE",
    observation_time_bases:[...new Set(rows.map(row=>row.observation_time_basis))],origins:[...new Set(rows.map(row=>row.origin))]}];
  });
  return {...event,point_context:Object.fromEntries(contexts)};
 });
}

function compareCurrentReference(reference){
 if(reference?.schema_version!=="a02.coingecko-current-meme-reference.v1"||reference.classification!=="CURRENT_ONLY_COINGECKO_MEME_TOKEN"||!Array.isArray(reference.entries))throw Error("CURRENT_CATEGORY_REFERENCE_INVALID");
 const ids=new Set(),matched=[];
 const find=db.prepare(`SELECT count(*) AS observations,min(received_at) AS first_received_at,max(received_at) AS last_received_at
  FROM market_points WHERE chain_id=? AND contract_address=? AND received_at<=?`);
 const counts=new Map();
 for(const event of local.events)counts.set(event.asset_id,(counts.get(event.asset_id)??0)+1);
 for(const item of reference.entries){
  if(![item?.chain_id,item?.mint,item?.name].every(x=>typeof x==="string"&&x.trim().length>0))throw Error("CURRENT_CATEGORY_ENTRY_INVALID");
  const contract=item.chain_id.startsWith("eip155:")?item.mint.toLowerCase():item.mint;
  const id=item.chain_id+":"+contract;
  if(ids.has(id))throw Error("CURRENT_CATEGORY_DUPLICATE");
  ids.add(id);
  const found=find.get(item.chain_id,contract,cutoff);
  if(found.observations)matched.push({asset_id:id,name:item.name,...found,observed_rises:counts.get(id)??0});
 }
 return {source_fetched_at:reference.fetched_at,sources:reference.sources,scope:reference.scope,
  label:"CURRENT_CATEGORY_EXACT_CONTRACT_CROSS_REFERENCE_ONLY",referenced_chain_addresses:ids.size,
  observed_chain_addresses:matched.length,chain_addresses_with_observed_rises:matched.filter(row=>row.observed_rises>0).length,matches:matched};
}

try{
 const pointCounts=db.prepare(`SELECT substr(received_at,1,13) AS hour,count(*) AS observed FROM market_points
  WHERE received_at>=? AND received_at<=? GROUP BY hour ORDER BY hour`).all(new Date(`${first}T00:00:00+01:00`).toISOString(),cutoff);
 const rises=new Map();
 for(const event of local.events){const key=event.first_seen.slice(0,13);rises.set(key,(rises.get(key)??0)+1);}
 hours=pointCounts.map(({hour,observed})=>({hour_utc:hour+":00:00Z",observations:observed,rises:rises.get(hour)??0}));
 events=enrichEventContexts();
 if(currentReference)currentComparison=compareCurrentReference(currentReference);
}finally{db.close();}

const liquidityEvidence=local.events.filter(e=>[e.representative.anchor,e.representative.first_double,e.representative.peak].every(p=>Number.isFinite(p.liquidity_usd)&&p.liquidity_usd>=10_000));
const externalPoolSummaries=poolSample?[Object.fromEntries(Object.entries(poolSample).filter(([key])=>key!=="bars"))]:[];
const out={...local,events,
 public_samples:publicSamples,
 ...(externalPoolSummaries.length?{external_exact_pool_summaries:externalPoolSummaries}:{}),
 ...(currentComparison?{current_category_cross_reference:currentComparison}:{}),
 ...(watchReplay?{phase_3_watch_replay:watchReplay}:{}),
 phase_2_descriptive:{scope:"LOCAL_OBSERVED_SAMPLES_ONLY",
  yearly_market_frequency:null,yearly_memecoin_frequency:null,realistically_tradable_frequency:null,
  data_hours:hours.length,observed_daily_mean_grouped_rises:local.coverage.days_with_local_points?totals.grouped_rises/local.coverage.days_with_local_points:null,
  mean_grouped_rises_in_observed_hours:hours.length?totals.grouped_rises/hours.length:null,
  grouped_rises_with_at_least_10000_usd_liquidity_at_all_three_reference_points:liquidityEvidence.length,
  hourly_with_points_utc:hours,weekly_local:buckets(monday,d=>d.overlapping_rises_grouped),monthly_local:buckets(month,d=>d.overlapping_rises_grouped),
  averaging_note:"Counts divided by buckets with local observations describe those slices only. Coverage within a bucket is unknown. The liquidity criterion is descriptive and is independent of route, risk and executable price."},
 project_status:{historical_collection:"PARTIAL",statistics:"OBSERVED_SAMPLE_ONLY",strategy_validation:"REQUIRES_BROADER_REFERENCE_UNIVERSE_AND_HISTORICAL_OR_FORWARD_QUOTES",production_mode:"PAPER_ONLY"}
};
writeFileSync(destination,JSON.stringify(out,null,2)+"\n","utf8");
console.log(JSON.stringify({coverage:local.coverage,totals:local.totals,data_hours:hours.length,liquidity_evidence:liquidityEvidence.length,
 public_sample_fields:Object.keys(publicSamples),current_category:currentComparison&&{referenced:currentComparison.referenced_chain_addresses,
 matched:currentComparison.observed_chain_addresses,rises:currentComparison.chain_addresses_with_observed_rises},watch_replay_added:Boolean(watchReplay)},null,2));
