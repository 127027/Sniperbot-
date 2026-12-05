import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {importCollectorLogs,iterateExactSeries,openHistoryArchive} from "./archive.mjs";

const start="2025-12-31T23:00:00.000Z",end="2026-12-05T14:42:44.000Z";

test("archive merges exact copied observations and excludes records after the cutoff",()=>{
 const parent=path.resolve(os.tmpdir()),dir=mkdtempSync(path.join(parent,"a02-history-") );
 const history=path.join(dir,"history"),targeted=path.join(dir,"targeted"),catalog=path.join(dir,"catalog.json");
 mkdirSync(path.join(history,"asset"),{recursive:true});mkdirSync(targeted);
 const point={chain_id:"eip155:1",contract_address:"0xA",pool_address:"0xB",source_id:"dexscreener",observed_at:"2026-12-03T08:00:00Z",received_at:"2026-12-03T08:00:01Z",
  price_usd:1,liquidity_usd:50,data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}};
 const newer={...point,observed_at:"2026-12-05T14:00:00Z",received_at:"2026-12-05T14:00:02Z",price_usd:2};
 const future={...point,observed_at:"2026-12-05T14:42:43Z",received_at:"2026-12-05T14:42:45Z",price_usd:99};
 writeFileSync(path.join(history,"asset","2026-12-03.jsonl"),JSON.stringify(point)+"\n{bad json\n");
 writeFileSync(catalog,JSON.stringify({schema_version:"1.0.0",mode:"PAPER_ONLY",candidates:[{chain_id:"eip155:1",contract_address:"0xA",market_history:[point,newer]}]}));
 writeFileSync(path.join(targeted,"a".repeat(64)+".json"),JSON.stringify({schema_version:"a02.targeted-history.v1",mode:"PAPER_ONLY",asset_id:"eip155:1:0xA",points:[future]}));
 const db=openHistoryArchive(":memory:");
 try{
  const c=importCollectorLogs(db,history,start,end,{rollingCatalog:catalog,targetedHistory:targeted});
  assert.equal(c.inserted,2);assert.equal(c.duplicates,1);assert.equal(c.invalid_json,1);assert.equal(c.outside_cutoff,1);
  const [series]=[...iterateExactSeries(db,start,end)];
  assert.deepEqual(series.map(x=>[x.contract_address,x.pool_address,x.price_usd,x.origin]),[["0xa","0xb",1,"COLLECTOR_JOURNAL"],["0xa","0xb",2,"ROLLING_CATALOG"]]);
  const retry=importCollectorLogs(db,history,start,end,{rollingCatalog:catalog,targetedHistory:targeted});
  assert.equal(retry.inserted,0);assert.equal(retry.duplicates,3);
 }finally{
  db.close();
  if(path.dirname(path.resolve(dir))===parent)rmSync(dir,{recursive:true,force:true});
 }
});
