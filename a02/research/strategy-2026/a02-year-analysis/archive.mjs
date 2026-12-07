import path from "node:path";
import {readFileSync,readdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";

const isoUtc=value=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)&&Number.isFinite(Date.parse(value));
const text=value=>typeof value==="string"&&value.trim()===value&&value.length>0&&value.length<=512;
const amount=value=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:null;

function normalized(p){
 if(!p||![p.chain_id,p.contract_address,p.pool_address,p.source_id].every(text)||!isoUtc(p.observed_at)||!isoUtc(p.received_at)||
  Date.parse(p.received_at)<Date.parse(p.observed_at)||amount(p.price_usd)===null||p.price_usd<=0)return null;
 const canonical=value=>p.chain_id.startsWith("eip155:")?value.toLowerCase():value;
 return {chain_id:p.chain_id,contract_address:canonical(p.contract_address),pool_address:canonical(p.pool_address),source_id:p.source_id,
  observed_at:new Date(p.observed_at).toISOString(),received_at:new Date(p.received_at).toISOString(),price_usd:p.price_usd,
  liquidity_usd:amount(p.liquidity_usd),volume_5m_usd:amount(p.volume_5m_usd),volume_1h_usd:amount(p.volume_1h_usd),
  market_cap_usd:amount(p.market_cap_usd),buys_5m:amount(p.buys_5m),sells_5m:amount(p.sells_5m),
  observation_time_basis:text(p.data_quality?.observation_time_basis)?p.data_quality.observation_time_basis:"UNKNOWN",
  source_url:typeof p.source_url==="string"&&/^https:\/\/[^/@?#\s]+(?:[/?#][^\s]*)?$/.test(p.source_url)?p.source_url:null};
}

const schema=`
 CREATE TABLE IF NOT EXISTS market_points (
  point_hash TEXT PRIMARY KEY, chain_id TEXT NOT NULL, contract_address TEXT NOT NULL,
  pool_address TEXT NOT NULL, source_id TEXT NOT NULL, observed_at TEXT NOT NULL, received_at TEXT NOT NULL,
  price_usd REAL NOT NULL, liquidity_usd REAL, volume_5m_usd REAL, volume_1h_usd REAL, market_cap_usd REAL,
  buys_5m REAL, sells_5m REAL, observation_time_basis TEXT NOT NULL, source_url TEXT, origin TEXT NOT NULL
 ) STRICT;
 CREATE INDEX IF NOT EXISTS exact_market_series ON market_points (chain_id,contract_address,pool_address,source_id,received_at,observed_at);
`;

export function openHistoryArchive(file){
 const db=new DatabaseSync(file);
 db.exec(schema);
 return db;
}

export function importCollectorLogs(db,historyDir,start,end,{rollingCatalog=null,targetedHistory=null}={}){
 const firstDay=new Date(Date.parse(start)-86_400_000).toISOString().slice(0,10),lastDay=end.slice(0,10);
 const files=readdirSync(historyDir,{recursive:true,withFileTypes:true}).filter(x=>x.isFile()&&/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(x.name)&&x.name.slice(0,10)>=firstDay&&x.name.slice(0,10)<=lastDay);
 const insert=db.prepare(`INSERT OR IGNORE INTO market_points VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
 const counts={collector_files:files.length,targeted_files:0,rolling_catalog_files:0,rows:0,invalid_json:0,unbound_or_invalid:0,outside_cutoff:0,inserted:0,duplicates:0,inserted_by_origin:{}};
 const record=(raw,origin)=>{
  counts.rows++;
  const point=normalized(raw);
  if(!point){counts.unbound_or_invalid++;return;}
  if(point.observed_at<`${firstDay}T00:00:00.000Z`||point.received_at>end){counts.outside_cutoff++;return;}
  const hash=createHash("sha256").update(JSON.stringify(point)).digest("hex");
  if(insert.run(hash,...Object.values(point),origin).changes){
   counts.inserted++;
   counts.inserted_by_origin[origin]=(counts.inserted_by_origin[origin]??0)+1;
  }else counts.duplicates++;
 };
 db.exec("BEGIN IMMEDIATE");
 try{
  for(const file of files){
   for(const line of readFileSync(path.join(file.parentPath,file.name),"utf8").split("\n")){
    if(!line.trim())continue;
    let raw;
    try{raw=JSON.parse(line);}catch{counts.rows++;counts.invalid_json++;continue;}
    record(raw,"COLLECTOR_JOURNAL");
   }
  }
  if(rollingCatalog){
   const catalog=JSON.parse(readFileSync(rollingCatalog,"utf8"));
   if(catalog?.schema_version!=="1.0.0"||catalog.mode!=="PAPER_ONLY"||!Array.isArray(catalog.candidates))throw Error("ROLLING_CATALOG_INVALID");
   counts.rolling_catalog_files=1;
   for(const c of catalog.candidates){
    for(const point of c.market_history??[]){
     if(point?.chain_id!==c.chain_id||point.contract_address!==c.contract_address){counts.rows++;counts.unbound_or_invalid++;continue;}
     record(point,"ROLLING_CATALOG");
    }
   }
  }
  if(targetedHistory){
   for(const file of readdirSync(targetedHistory,{withFileTypes:true}).filter(x=>x.isFile()&&/^[a-f0-9]{64}\.json$/.test(x.name))){
    counts.targeted_files++;
    let trace;
    try{trace=JSON.parse(readFileSync(path.join(targetedHistory,file.name),"utf8"));}catch{counts.invalid_json++;continue;}
    if(trace?.schema_version!=="a02.targeted-history.v1"||trace.mode!=="PAPER_ONLY"||!Array.isArray(trace.points))throw Error("TARGETED_HISTORY_INVALID");
    for(const point of trace.points){
     if(!point||`${point.chain_id}:${point.contract_address}`!==trace.asset_id){counts.rows++;counts.unbound_or_invalid++;continue;}
     record(point,"TARGETED_HISTORY");
    }
   }
  }
  db.exec("COMMIT");
 }catch(error){db.exec("ROLLBACK");throw error;}
 return counts;
}

export function* iterateExactSeries(db,start,end){
 const warmup=new Date(Date.parse(start)-86_400_000).toISOString();
 const result=db.prepare(`SELECT chain_id,contract_address,pool_address,source_id,observed_at,received_at,price_usd,
  liquidity_usd,volume_5m_usd,volume_1h_usd,market_cap_usd,buys_5m,sells_5m,observation_time_basis,source_url,origin
  FROM market_points WHERE observed_at>=? AND received_at<=?
  ORDER BY chain_id,contract_address,pool_address,source_id,received_at,observed_at`).iterate(warmup,end);
 let key=null,series=[];
 for(const point of result){
  const identity=JSON.stringify([point.chain_id,point.contract_address,point.pool_address,point.source_id]);
  if(identity!==key&&series.length){yield series;series=[];}
  key=identity;
  series.push(point);
 }
 if(series.length)yield series;
}
