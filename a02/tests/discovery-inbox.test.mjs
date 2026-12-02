import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {blobShaV2,jobPathV2} from "../src/contracts/research-v2.mjs";
import {persistDiscoveryReceipt,ingestDiscoveryReceipts} from "../src/runtime/discovery-inbox.mjs";
import {readJson,writeJsonAtomic,ShardedIndex,DiscoveryJournal} from "../src/storage/index.mjs";
import {MarketCollector} from "../src/runtime/index.mjs";
const hash="a".repeat(40),id="22222222-2222-4222-8222-222222222222",previous="11111111-1111-4111-8111-111111111111",cycle="33333333-3333-4333-8333-333333333333";
const t=n=>new Date(Date.parse("2026-12-02T10:00:00.000Z")+n*1000).toISOString();
const chain="solana:mainnet-beta",asset=chain+":MintA",file=(o,kind)=>{const content=JSON.stringify(o);return{path:jobPathV2(o.dot_id,o.run_id,kind),commit:hash,blob:blobShaV2(content),content};};
function fixture(){
 const q={schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:"dot-2",run_id:id,cycle_id:cycle,created_at:t(0),expires_at:t(5400),dispatch_mode:"POLL",catalog:{commit:hash,blob:hash,total_candidates:0},predecessors:[{dot_id:"dot-1",run_id:previous,path:jobPathV2("dot-1",previous,"result"),commit:hash,blob:hash}],candidates:[],open_asset_ids:[]};
 const requestFile=file(q,"request"),eventReceipt={input_commit:hash,input_blob:requestFile.blob,source_comment_id:123};
 const r={schema_version:"a02.research.result.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:q.dot_id,run_id:id,cycle_id:cycle,...eventReceipt,generated_at:t(30),run_status:"SUCCESS",results:[],discoveries:[{asset_id:asset,chain_id:chain,contract_address:"MintA",pool_address:null,thesis:"synthetic discovery",research:[{source_kind:"CHATGPT_RESEARCH",url:"https://example.test/lead",retrieved_at:t(10),observed_at:null,status:"SUPPORTED",finding:"fixture only"}]}],self_report:{input_count:0,processed_count:0,local_evidence_count:0,research_attempts:1,research_supported_assets:0,discovery_count:1,coverage_scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",limitations:["fixture"]}};
 return{requestFile,resultFile:file(r,"result"),eventReceipt,acceptedAt:t(40)};
}
async function temp(fn){const d=await mkdtemp(path.join(os.tmpdir(),"a02-inbox-"));try{await fn(d);}finally{await rm(d,{recursive:true,force:true});}}
test("verified discovery survives restart, becomes unconfirmed tracking candidate without fake price, then is acknowledged",()=>temp(async dataDir=>{
 const f=fixture();assert.equal(await persistDiscoveryReceipt(dataDir,f),true);assert.equal(await persistDiscoveryReceipt(dataDir,f),false);
 await assert.rejects(persistDiscoveryReceipt(dataDir,{...f,acceptedAt:t(41)}),/CONFLICT/);
 const index=new ShardedIndex(path.join(dataDir,"index")),journal=new DiscoveryJournal(path.join(dataDir,"journal","discovery.jsonl")),candidates=new Map();
 let a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates,now:t(50)});assert.equal(a.new_candidates,1);assert.equal(a.receipts_ingested,1);
 const c=candidates.get(asset);assert.equal(c.first_discovered_at,t(40));assert.equal(c.current_market,null);assert.deepEqual(c.market_history,[]);assert.equal(c.identity_status,"UNCONFIRMED");assert.equal(c.research_discovery.result_blob,f.resultFile.blob);
 assert.equal((await new ShardedIndex(path.join(dataDir,"index")).get(chain,"MintA")).asset_id,asset);
 a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates,now:t(60)});assert.equal(a.new_candidates,0);assert.equal(a.receipts_ingested,0);
}));
test("tampered or future receipt is rejected without injecting a candidate",()=>temp(async dataDir=>{
 const f=fixture();await persistDiscoveryReceipt(dataDir,f);
 const index=new ShardedIndex(path.join(dataDir,"index")),journal=new DiscoveryJournal(path.join(dataDir,"journal","discovery.jsonl")),candidates=new Map();
 let a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates,now:t(39)});assert.equal(a.invalid_receipts,1);assert.equal(candidates.size,0);
 const p=path.join(dataDir,"research-discovery","inbox",id+".json"),v=await readJson(p);v.result_file.content+=" ";await writeJsonAtomic(p,v);
 a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates,now:t(50)});assert.equal(a.invalid_receipts,1);assert.equal(candidates.size,0);
}));
test("collector publishes and tracks discovery even if no provider quote is available; preserves history on repeat",()=>temp(async dataDir=>{
 await persistDiscoveryReceipt(dataDir,fixture());
 let cat={schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:t(0),candidates:[]},tracked=[],writes=0,quote=false;
 const transport={async readFile(){return{content:JSON.stringify(cat),blobSha:hash};},async writeLocalFile(p,content){cat=JSON.parse(content);writes++;return{readbackVerified:true};}};
 const provider={providerId:"fixture",async getHealth(){return{status:"AVAILABLE"};},async getMarketSnapshots(input){tracked=input.tracked_candidates;return quote?[{chain_id:chain,contract_address:"MintA",source_id:"fixture",pool_address:"PoolA",observed_at:t(50),received_at:t(51),price_usd:1}]:[];}};
 const make=()=>new MarketCollector({dataDir,transport,providerRegistry:{list:()=>[provider]},clock:()=>new Date(t(60))});
 let s=await make().runOnce();assert.equal(s.discovery_intake.new_candidates,1);assert.equal(s.snapshots_accepted,0);assert.equal(s.publication_status,"VERIFIED");assert.equal(tracked[0].asset_id,asset);assert.deepEqual(cat.candidates[0].market_history,[]);assert.equal(writes,1);
 quote=true;s=await make().runOnce();assert.equal(s.discovery_intake.new_candidates,0);assert.equal(s.snapshots_accepted,1);assert.equal(cat.candidates.length,1);assert.equal(cat.candidates[0].first_discovered_at,t(40));assert.equal(cat.candidates[0].market_history.length,1);
}));

test("acknowledged discovery recovered from index if catalog publication was interrupted",()=>temp(async dataDir=>{
 await persistDiscoveryReceipt(dataDir,fixture());
 const index=new ShardedIndex(path.join(dataDir,"index")),journal=new DiscoveryJournal(path.join(dataDir,"journal","discovery.jsonl"));
 const first=new Map();let a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates:first,now:t(50)});assert.equal(a.receipts_ingested,1);
 const recovered=new Map();a=await ingestDiscoveryReceipts({dataDir,index,journal,candidates:recovered,now:t(60)});
 assert.equal(a.receipts_ingested,0);assert.equal(a.new_candidates,1);assert.deepEqual(recovered.get(asset),first.get(asset));
}));
