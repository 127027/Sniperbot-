import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {persistTargetedHistory,readTargetedHistory} from "../src/runtime/targeted-history.mjs";
const chain="solana:mainnet-beta",c={chain_id:chain,contract_address:"MintA",asset_id:chain+":MintA",pool_address:"PoolA"};
const start=Date.parse("2026-12-02T10:00:00.000Z"),t=n=>new Date(start+n*1000).toISOString();
const p=(n,source="dexscreener",pool=c.pool_address)=>({chain_id:chain,contract_address:c.contract_address,pool_address:pool,source_id:source,source_url:"https://example.test/quote",observed_at:t(n),received_at:t(n+1),price_usd:1,liquidity_usd:10000});
const a=observation=>({status:"OBSERVED",provider_id:observation.source_id,request_url:observation.source_url,observation});
const e=(...points)=>({schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,candidates:[{...c,attempts:points.map(a)}]});
async function temp(fn){const d=await mkdtemp(path.join(os.tmpdir(),"a02-target-history-"));try{await fn(d);}finally{await rm(d,{recursive:true,force:true});}}
test("targeted measurements persist across passes; duplicate timestamps do not inflate history",()=>temp(async d=>{
 assert.equal((await persistTargetedHistory(d,e(p(0)),[c],start+2000)).stored,1);
 assert.equal((await persistTargetedHistory(d,e(p(60),p(60,"geckoterminal")),[c],start+62000)).stored,2);
 assert.equal((await persistTargetedHistory(d,e(p(60)),[c],start+63000)).stored,0);
 const points=await readTargetedHistory(d,c,start+64000);assert.equal(points.length,3);assert.equal(points.filter(p=>p.source_id==="dexscreener").length,2);
}));
test("wrong pool, wrong asset, old and future observations never become retained samples",()=>temp(async d=>{
 const invalid=[p(1,"dexscreener","OtherPool"),{...p(1),contract_address:"OtherMint"},p(300),p(0)];
 assert.equal((await persistTargetedHistory(d,e(...invalid),[c],start+200000)).stored,0);
 assert.deepEqual(await readTargetedHistory(d,c,start+200000),[]);
}));
test("cache retains at most 100 observations and rejects conflicting duplicates",()=>temp(async d=>{
 for(let i=0;i<101;i++)await persistTargetedHistory(d,e(p(i)),[c],start+(i+2)*1000);
 const r=await persistTargetedHistory(d,e({...p(100),price_usd:9}),[c],start+103000);assert.equal(r.stored,0);assert.equal(r.skipped,1);
 const points=await readTargetedHistory(d,c,start+104000);assert.equal(points.length,100);assert.equal(points[0].observed_at,t(1));assert.equal(points.at(-1).price_usd,1);
}));

test("non-paper or unrecognized evidence envelopes are rejected",()=>temp(async d=>{
 await assert.rejects(persistTargetedHistory(d,{...e(p(0)),no_trade:false},[c],start+2000),/TARGET_HISTORY_INPUT_INVALID/);
 await assert.rejects(persistTargetedHistory(d,{...e(p(0)),mode:"LIVE"},[c],start+2000),/TARGET_HISTORY_INPUT_INVALID/);
 assert.deepEqual(await readTargetedHistory(d,c,start+3000),[]);
}));
