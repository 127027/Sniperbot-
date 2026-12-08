import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {writeJsonAtomic} from "../src/storage/index.mjs";
import {LocalPaperRuntime,paperStatePath} from "../src/runtime/local-paper-runtime.mjs";
import {buildPaperCoinReviewFromLaptop} from "../src/runtime/paper-coin-review-source.mjs";
const exec=promisify(execFile);
const chain="solana:mainnet-beta",mint="9xQeWvG816bUx9EPfEzPzQ7P4ak1nvZq2bbZgffA3Lk", pool="11111111111111111111111111111111";
const iso=x=>new Date(x).toISOString();
function fixture(now) {
 const t=x=>iso(now-x);
 const id={chain_id:chain,contract_address:mint,asset_id:chain+":"+mint,pool_address:pool};
 const point=(age,price)=>({...id,source_id:"dexscreener",observed_at:t(age),received_at:t(age-100),
   price_usd:price,liquidity_usd:100000,volume_5m_usd:50000,buys_5m:15,sells_5m:8,data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}});
 const latest=point(4000,1.51),baseline=point(3_580_000,1);
 return {id,now,cycle_id:"fixture",catalog:{schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:t(1000),
   candidates:[{...id,current_market:latest,market_history:[baseline,latest]}]},
   state:{mode:"PAPER_ONLY",no_trade:true,ledger:{mode:"PAPER_ONLY",positions:[]}},
   classificationEvidence:{schema_version:"a02.coingecko-current-meme-reference.v1",
   classification:"CURRENT_ONLY_COINGECKO_MEME_TOKEN",category:"meme-token",fetched_at:t(10_000),
   sources:[{url:"https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&category=meme-token&order=market_cap_desc&per_page=250&page=1&sparkline=false",
    requested_at:t(12_000),fetched_at:t(11_500)},{url:"https://api.coingecko.com/api/v3/coins/list?include_platform=true",requested_at:t(11_000),fetched_at:t(10_000)}],
   entries:[{chain_id:chain,mint,name:"Example"}]}};
}
test("reads only causal same-pool, same-provider evidence and keeps existing positions on stale catalog",()=>{
 const f=fixture(Date.parse("2026-12-07T20:00:00Z"));
 assert.equal(buildPaperCoinReviewFromLaptop(f).entry_slots,1);
 for(const change of [
  x=>delete x.classificationEvidence,
  x=>x.catalog.candidates[0].market_history[0].source_id="geckoterminal",
  x=>x.catalog.candidates[0].market_history[0].received_at=iso(x.now-10),
  x=>x.catalog.candidates[0].market_history[0].observed_at=iso(x.now-3_620_000),
  x=>x.catalog.candidates[0].market_history.push({...x.catalog.candidates[0].current_market,price_usd:50})
 ]) {const y=structuredClone(f);change(y);assert.equal(buildPaperCoinReviewFromLaptop(y).entry_slots,0);}
 const stale={...f,catalog:{...f.catalog,generated_at:iso(f.now-301000)},
  state:{...f.state,ledger:{mode:"PAPER_ONLY",positions:[f.id]}}};
 const r=buildPaperCoinReviewFromLaptop(stale);
 assert.equal(r.entry_slots,0); assert.equal(r.position_slots,1);
 assert.equal(r.jobs[0].tasks[0].intent,"POSITION_REVIEW");
});
test("CLI reads real file formats and does not change Windows data or dispatch",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"paper-coin-review-input-"));
 try{
  const f=fixture(Date.now());
  await new LocalPaperRuntime({dataDir:dir,evidence:{}}).initialize();
  const ledger=await readFile(paperStatePath(dir));
  await writeJsonAtomic(path.join(dir,"catalog","candidates.json"),f.catalog);
  await writeJsonAtomic(path.join(dir,"strategy","meme-reference.json"),f.classificationEvidence);
  const x=await exec(process.execPath,[fileURLToPath(new URL("../scripts/paper-coin-review-preview.mjs",import.meta.url)),"--source-data",dir]);
  const report=JSON.parse(x.stdout);
  assert.equal(report.entry_slots,1); assert.equal(report.wiring,"LOCAL_REVIEW_PREVIEW_ONLY");
  assert.deepEqual(await readFile(paperStatePath(dir)),ledger);
  assert.equal(report.jobs[0].tasks[0].asset_id,f.id.asset_id);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("CLI cannot guess a data directory or start a worker without an explicit source",async()=>{
 const script=fileURLToPath(new URL("../scripts/paper-coin-review-preview.mjs",import.meta.url));
 await assert.rejects(exec(process.execPath,[script]),e=>e.code===2 &&
   JSON.parse(e.stderr).reason==="SOURCE_DATA_REQUIRED");
});
