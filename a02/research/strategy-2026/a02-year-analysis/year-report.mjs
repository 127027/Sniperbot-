import {writeFileSync} from "node:fs";
import path from "node:path";
import {openHistoryArchive,importCollectorLogs,iterateExactSeries} from "./archive.mjs";
import {detectMovements} from "./movements.mjs";

const START="2025-12-31T23:00:00.000Z";
const LAST_DAY="2026-12-05";
const dayFormat=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Berlin",year:"numeric",month:"2-digit",day:"2-digit"});
const localDay=value=>dayFormat.format(new Date(value));
const labels=new Map(Object.entries({
 "9xtn8md2dUVnbweTHaVGAD2TyNUayHDKHugv6H9npump":"Quantum Intelligence",
 "4nudep46jxo3zfFX17dtVGDSrw2PGGHuVioxXLbypump":"So Did Jesus",
 "8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump":"P=NIS",
 "J73LinR5EWVzsbN6YmH6ERsELZjP7Eqmx93X5155pump":"Pointless Coin",
 "HLXa8TgMpY2Q3FCHDRHuYteAgF12H2aeSeweSr72pump":"Suzy",
 "CN8tC8gLJeDR7npEh9RUx5oKZBw49rRVn51Sq2qApump":"GoonerTube",
 "EzQJWeJZ6NcnWTfAiypKx4nJW3nbDnjucvq5H4Szpump":"The Hippo wif Job",
 "7hFaGT6tHknPktJhe16SCUGMWzkiZ1Dm6wntfxKr3icP":"The Fair Exchange",
 "P9RUpqaJiWdNbev9u7dHhajxtWFuqdLfg8vc7kmpump":"Quantum Jesus"
}));

function growthBand(pct){
 if(pct>=50_000)return "50000+";
 if(pct>=10_000)return "10000–49999";
 if(pct>=5_000)return "5000–9999";
 if(pct>=1_000)return "1000–4999";
 if(pct>=500)return "500–999";
 return "100–499";
}

const newDay=day=>({day,coverage:"NO_LOCAL_DATA",observations:0,assets:new Set(),chains:new Map(),events:[],reference_names:[]});
const onPoint=(d,p,id)=>{
 d.coverage="PARTIAL_LOCAL_DATA";
 d.observations++;
 d.assets.add(id);
 const c=d.chains.get(p.chain_id)??{n:0,assets:new Set()};
 c.n++;
 c.assets.add(id);
 d.chains.set(p.chain_id,c);
};

// Merge overlapping price rises of the same chain/contract for counts only.
// All start, crossing and peak prices of a representative still come from one series.
function consolidate(assetEvents){
 const ordered=[...assetEvents].sort((a,b)=>a.anchor.observed_at.localeCompare(b.anchor.observed_at)||a.first_double.received_at.localeCompare(b.first_double.received_at));
 const out=[];
 for(const event of ordered){
  const prior=out.at(-1);
  if(prior&&event.anchor.observed_at<=prior.interval_end){
   if(event.peak.observed_at>prior.interval_end)prior.interval_end=event.peak.observed_at;
   if(event.first_double.received_at<prior.first_seen)prior.first_seen=event.first_double.received_at;
   if(event.growth_pct>prior.representative.growth_pct)prior.representative=event;
   prior.exact_events++;
   continue;
  }
  out.push({interval_start:event.anchor.observed_at,interval_end:event.peak.observed_at,first_seen:event.first_double.received_at,representative:event,exact_events:1});
 }
 return out;
}

function serializeDay(d){
 const observations=d.observations;
 const counts={"100–499":0,"500–999":0,"1000–4999":0,"5000–9999":0,"10000–49999":0,"50000+":0};
 for(const event of d.events)counts[growthBand(event.representative.growth_pct)]++;
 return {day:d.day,coverage:d.coverage,observations:observations||null,distinct_observed_assets:observations?d.assets.size:null,
  distinct_assets_with_doubling:observations?new Set(d.events.map(v=>v.asset_id)).size:null,
  overlapping_rises_grouped:observations?d.events.length:null,growth_bands:observations?counts:null,
  reference_memecoins:d.reference_names.sort(),chains:Object.fromEntries([...d.chains].map(([chain,c])=>[chain,{observations:c.n,distinct_assets:c.assets.size}]))};
}

const [dataDir,archivePath,destination,cutoff]=process.argv.slice(2);
if(!dataDir||!archivePath||!destination||!cutoff||new Date(cutoff).toISOString()!==cutoff||localDay(cutoff)!==LAST_DAY)throw Error("USAGE: year-report.mjs A02_DATA_DIR ARCHIVE REPORT CANONICAL_UTC_CUTOFF_ON_2026_12_05_MEZ");
const db=openHistoryArchive(archivePath);
try{
 const imported=importCollectorLogs(db,path.join(dataDir,"history"),START,cutoff,{rollingCatalog:path.join(dataDir,"catalog","candidates.json"),targetedHistory:path.join(dataDir,"opportunities","targeted-history")});
 const days=new Map();
 for(let date=Date.parse("2026-01-01T00:00:00Z");date<=Date.parse(LAST_DAY+"T00:00:00Z");date+=86_400_000){
  const day=new Date(date).toISOString().slice(0,10);
  days.set(day,newDay(day));
 }
 let exactCount=0,seriesCount=0,eligibleSeries=0,first=null,last=null;
 const eventsByAsset=new Map(),assets=new Set(),chains=new Set(),sources=new Set(),bases=new Set();
 for(const series of iterateExactSeries(db,START,cutoff)){
  seriesCount++;
  if(series.length>=2)eligibleSeries++;
  const asset=series[0].chain_id+":"+series[0].contract_address;
  for(const point of series){
   const day=days.get(localDay(point.received_at));
   if(!day)continue;
   onPoint(day,point,asset);
   assets.add(asset);chains.add(point.chain_id);sources.add(point.source_id);bases.add(point.observation_time_basis);
   if(!first||point.received_at<first)first=point.received_at;
   if(!last||point.received_at>last)last=point.received_at;
  }
  if(series.length<2)continue;
  const episodes=detectMovements(series,{start:START,end:cutoff});
  if(episodes.length){exactCount+=episodes.length;eventsByAsset.set(asset,[...(eventsByAsset.get(asset)??[]),...episodes]);}
 }
 const events=[];
 for(const [asset,rows] of eventsByAsset){
  for(const merged of consolidate(rows)){
   const {representative}=merged;
   const name=representative.chain_id==="solana:mainnet-beta"?labels.get(representative.contract_address)??null:null;
   const day=days.get(localDay(merged.first_seen));
   if(!day)continue;
   const event={asset_id:asset,reference_name:name,classification:name?"PROJECT_MEMECOIN_REFERENCE":"UNCLASSIFIED",
    ...merged,listing_date:null,catalyst_evidence:null,executable_entry:null,executable_exit:null};
   day.events.push(event);
   if(name&&!day.reference_names.includes(name))day.reference_names.push(name);
   events.push(event);
  }
 }
 events.sort((a,b)=>a.first_seen.localeCompare(b.first_seen)||a.asset_id.localeCompare(b.asset_id));
 const daily=[...days.values()].map(serializeDay),observedDays=daily.filter(x=>x.coverage==="PARTIAL_LOCAL_DATA").length;
 const known=events.filter(x=>x.reference_name);
 const report={schema:"a02.observed-market-year.v1",mode:"PAPER_ONLY",scope:"LOCAL_ARCHIVED_EXACT_POOL_OBSERVATIONS",timezone:"Europe/Berlin",
  requested_window:{from_day:"2026-01-01",through_day:LAST_DAY,cutoff_utc:cutoff},imported,
  method:{time_basis:[...bases].sort(),threshold:"Observed price at least doubles versus an earlier same-pool/same-source USD observation within 24 hours",
   calendar:"Events dated by first local receipt of a threshold point. Intersecting rises for a chain/contract are consolidated for counts.",
   quotes:"NOT_AVAILABLE_FOR_HISTORICAL_EXECUTION",market_universe:"UNKNOWN",classification:"Only named project reference addresses are marked. Other exact assets are unclassified.",
   daily_missing:"null means no local data. Zero means no measured doubling within the observed slice.",yearly_frequency:null},
  coverage:{total_calendar_days:days.size,days_with_local_points:observedDays,days_without_local_points:days.size-observedDays,first_received_at:first,last_received_at:last,
   observations:daily.reduce((n,x)=>n+(x.observations??0),0),distinct_observed_assets:assets.size,exact_series:seriesCount,series_with_two_or_more_points:eligibleSeries,
   chains:[...chains].sort(),sources:[...sources].sort()},
  totals:{exact_series_episodes:exactCount,grouped_rises:events.length,distinct_assets_with_doubling:eventsByAsset.size,
   named_reference_rises:known.length,distinct_named_reference_assets:new Set(known.map(x=>x.asset_id)).size},daily,events};
 writeFileSync(destination,JSON.stringify(report,null,2)+"\n","utf8");
 console.log(JSON.stringify({coverage:report.coverage,totals:report.totals,daily:daily.filter(x=>x.coverage!=="NO_LOCAL_DATA").map(({chains,...row})=>row),named:[...new Set(known.map(x=>x.reference_name))]},null,2));
}finally{db.close();}
