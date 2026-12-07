import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {blobShaV2,validateResearchJobV2,validateResearchResultV2} from "../src/contracts/research-v2.mjs";
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const now=Date.parse("2026-12-03T17:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString();
const Clock=class extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}};
const commit="a".repeat(40),head="b".repeat(40),publication="c".repeat(40),chain="solana:mainnet-beta",asset=chain+":MintA",root="https://api.github.com/repos/127027/Sniperbot-";
const uid=i=>"22222222-2222-4222-8222-"+String(i).padStart(12,"0"),cycleId="11111111-1111-4111-8111-111111111111";
const unknownRisk=()=>({holder_coverage:"UNKNOWN",sellability:"UNKNOWN",contract_rights:"UNKNOWN",executable_quote:"UNKNOWN"});
const item=n=>({asset_id:asset,assessment:n===4?"EVIDENCE_INCOMPLETE":"INSUFFICIENT_EVIDENCE",status:"PARTIAL",thesis:"fixture, unverified",missing_fields:["EXTERNAL_SOURCE_MISSING"],research:[],risk:n===4?unknownRisk():null});
const marketColumns=["observed_at","received_at","price_usd","liquidity_usd","volume_5m_usd","volume_1h_usd","buys_5m","sells_5m","transactions_5m","unique_buyers_5m","unique_sellers_5m","market_cap_usd","dex_id","observation_time_basis"];
function fixture(n){
 const dot="dot-"+n,pr=104+n,runId=uid(n),dir="coordination/v2/"+dot+"/"+runId,prior=new Map();
 const q={schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:dot,run_id:runId,cycle_id:cycleId,created_at:t(-10),expires_at:t(5390),dispatch_mode:"POLL",catalog:{commit,blob:commit,total_candidates:10},predecessors:[],open_asset_ids:[],candidates:[{asset_id:asset,chain_id:chain,contract_address:"MintA",identity_status:"TECHNICALLY_VERIFIED",origin:"LAPTOP",pool_address:"PoolA",source_series:[{provider_id:"dexscreener",source_kind:"LAPTOP_PROVIDER",points:[-150,-80,-20].map(s=>({chain_id:chain,contract_address:"MintA",pool_address:"PoolA",source_id:"dexscreener",observed_at:t(s),received_at:t(s+1),price_usd:1,liquidity_usd:20000,buys_5m:20,sells_5m:5}))}],missing_fields:["EXTERNAL_IDENTITY_UNCONFIRMED"]}]};
 for(let i=1;i<n;i++){const p={dot_id:"dot-"+i,run_id:uid(i),path:"coordination/v2/dot-"+i+"/"+uid(i)+"/result.json",commit,blob:null};const z={schema_version:"a02.research.result.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:p.dot_id,run_id:p.run_id,cycle_id:cycleId,run_status:"PARTIAL",results:[item(i)],discoveries:[]};const content=JSON.stringify(z)+"\n";p.blob=blobShaV2(content);prior.set(p.path,{sha:p.blob,content});q.predecessors.push(p);}
 const f={q,result:null,reads:0,writes:0,wrongHead:false,ambiguous:false,rows:[],prior,runId,items:[item(n)],discoveries:[]};
 f.rebuild=()=>{f.content=JSON.stringify(q)+"\n";f.blob=blobShaV2(f.content);f.receipt={input_commit:commit,input_blob:f.blob,source_comment_id:123};f.comment={id:123,body:"A02_POLL_V2 "+dot+" "+runId+" "+commit+" "+f.blob,user:{login:"127027",type:"User"},issue_url:root+"/issues/"+pr,created_at:t(-9),updated_at:t(-9)};f.rows=[f.comment];};
 f.rebuild();
 f.tools={
  async mcp__GitHub__fetch({url}){f.reads++;const path=url.slice(root.length);let value;if(path.startsWith("/issues/"+pr+"/comments?"))value=f.rows;else if(path==="/branches/r32-data")value={commit:{sha:head}};else if(path==="/issues/comments/123")value=f.comment;else if(path==="/contents/"+dir+"?ref="+head)value=[{name:"request.json",sha:f.wrongHead?"d".repeat(40):f.blob},...(f.result?[{name:"result.json",sha:blobShaV2(f.result)}]:[])];else throw Error("UNEXPECTED_API:"+path);return{result:{content:JSON.stringify(value)}};},
  async mcp__GitHub__fetch_file({path,ref}){f.reads++;if(path===dir+"/request.json"&&[commit,head].includes(ref))return{result:{sha:f.blob,content:f.content}};if(path===dir+"/result.json"&&f.result&&[head,publication,"r32-data"].includes(ref))return{result:{sha:blobShaV2(f.result),content:f.result}};if(ref===commit&&prior.has(path))return{result:prior.get(path)};throw Error("UNEXPECTED_FILE:"+path+":"+ref);},
  async mcp__GitHub__create_file({path,branch,content}){f.writes++;assert.equal(path,dir+"/result.json");assert.equal(branch,"r32-data");assert.equal(f.result,null);f.result=content;if(f.ambiguous)throw Error("MOCK_TIMEOUT_AFTER_WRITE");return{result:{commit_sha:publication}};}
 };return f;
}
function assertCompactMarketView(q,ready,latestAgeSeconds){
 const {open_asset_ids:openAssetIds,...header}=q;
 assert.deepEqual(ready.point_columns,marketColumns);
 assert.equal(ready.candidate_count,q.candidates.length);
 assert.equal(Object.hasOwn(ready,"remaining_asset_ids"),false);
 assert.deepEqual(ready.request,{
  ...header,
  ...(["dot-4","dot-5"].includes(q.dot_id)?{open_asset_ids:openAssetIds}:{}),
  candidates:q.candidates.map(c=>({
   ...c,
   source_series:c.source_series.map(series=>({
    ...series,
    latest_age_seconds:latestAgeSeconds,
    points:series.points.map(point=>marketColumns.map(column=>
     (column==="observation_time_basis"?point.data_quality?.observation_time_basis:point[column])??null))
   }))
  }))
 });
}
function largeMarketFixture(n){
 const f=fixture(n),template=f.q.candidates[0];
 f.q.candidates=Array.from("ABCDEFGHJK",(prefix,index)=>{
  const contractAddress=prefix+"Fc2xbvHHVSsYwD7pxcfM5sEHnQWQTaB9hWKkNpZJWp";
  const poolAddress=prefix+"qheMoUNj6LZ9vMskyWEZZ8Zv3CNjj8USAB1ghPFNX";
  const providers=[
   ["dexscreener",`https://api.dexscreener.com/latest/dex/pairs/solana/${poolAddress}`],
   ["geckoterminal",`https://api.geckoterminal.com/api/v2/networks/solana/pools/${poolAddress}`]
  ];
  const sourceSeries=providers.map(([providerId,sourceUrl])=>({
   provider_id:providerId,
   source_kind:"LAPTOP_PROVIDER",
   points:[-285,-224,-163,-102,-41.25].map((s,pointIndex)=>({
    chain_id:chain,contract_address:contractAddress,pool_address:poolAddress,source_id:providerId,source_url:sourceUrl,
    observed_at:t(s),received_at:t(s+1),price_usd:(index+1)*(pointIndex+1)/10000,liquidity_usd:20000+index,
    volume_5m_usd:1000+pointIndex,volume_1h_usd:0,buys_5m:pointIndex,sells_5m:5,transactions_5m:pointIndex+5,
    ...(providerId==="geckoterminal"?{unique_buyers_5m:pointIndex,unique_sellers_5m:3}:{}),
    market_cap_usd:100000+index,dex_id:"raydium",data_quality:{observation_time_basis:"REQUEST_STARTED_AT"}
   }))
  }));
  return {...template,asset_id:chain+":"+contractAddress,contract_address:contractAddress,pool_address:poolAddress,source_series:sourceSeries};
 });
 f.q.open_asset_ids=[f.q.candidates[0].asset_id];
 if(n>=4){
  f.q.local_risk={
   schema_version:"a02.local-risk.v2",
   source_kind:"LAPTOP_CHAIN_PROVIDER",
   generated_at:n===4?f.q.created_at:t(-25),
   items:f.q.candidates.map((candidate,index)=>({
    asset_id:candidate.asset_id,provider:"helius-solana",
    holder:index===0
     ?{coverage:"COMPLETE",checked_at:t(-30),max_owner_pct:17.3,top10_owner_pct:52.75,reason:"RECONCILED_PROVIDER_SCAN"}
     :{coverage:"UNAVAILABLE",checked_at:null,max_owner_pct:null,top10_owner_pct:null,reason:"CHECK_BUDGET_DEFERRED"},
    mint_authority:index===0?"PRESENT_REPORTED":"UNKNOWN",freeze_authority:"UNKNOWN",sellability:"UNKNOWN",executable_quote:"UNKNOWN"
   }))
  };
 }
 f.rebuild();
 return f;
}
function replacePredecessorResults(f,index,results){
 const p=f.q.predecessors[index],stored=f.prior.get(p.path);
 const content=JSON.stringify({...JSON.parse(stored.content),results});
 p.blob=blobShaV2(content);
 f.prior.set(p.path,{sha:p.blob,content});
 f.rebuild();
}
for(const n of [2,3,4,5]){
 const version=n===5?16:15;
 const prompt=(await readFile(new URL(`../prompts/dot-${n}-poll-v2-p${version}.md`,import.meta.url),"utf8")).replace(/\r\n/g,"\n");
 function block(name){const start="<!-- P15_"+name+"_BEGIN -->\n",end="\n<!-- P15_"+name+"_END -->";const parts=prompt.split(start);assert.equal(parts.length,2);const raw=parts[1].split(end)[0];assert.ok(raw.startsWith("\x60\x60\x60js\n")&&raw.endsWith("\n\x60\x60\x60"));return raw.slice(6,-4);}
 const input=new AsyncFunction("tools","text","Date",block("INPUT"));
 const pred=new AsyncFunction("tools","text","p","index","cycleId","resultOffset","discoveryOffset",block("PREDECESSOR"));
 const publish=new AsyncFunction("tools","text","Date","runId","receipt","items","discoveries","limitations",block("PUBLISH"));
 async function runInput(f){let out;await input(f.tools,v=>out=v,Clock);return out;}
 async function runPred(f,i,ro=0,di=0){let out;await pred(f.tools,v=>out=v,f.q.predecessors[i],i,cycleId,ro,di);return out;}
 async function runPublish(f){let out;await publish(f.tools,v=>out=v,Clock,f.runId,f.receipt,f.items,f.discoveries,["offline fixture"]);return out;}
 test("P15 dot "+n+": one read on empty mailbox; no write",async()=>{const f=fixture(n);f.rows=[];assert.equal((await runInput(f)).status,"NO_PENDING_JOB");assert.equal(f.reads,1);assert.equal(f.writes,0);});
 test("P15 dot "+n+": four input reads and one pinned read per small predecessor",async()=>{
  const f=fixture(n);
  if(n===3){
   f.q.candidates.push({
    asset_id:chain+":MintDiscovered",chain_id:chain,contract_address:"MintDiscovered",pool_address:null,
    identity_status:"UNCONFIRMED",origin:"DOT2_DISCOVERY",source_series:[],missing_fields:["LOCAL_MARKET_EVIDENCE_REQUIRED"]
   });
   f.rebuild();
  }
  assert.equal(validateResearchJobV2(f.q).valid,true);
  const a=await runInput(f);
  assert.equal(a.status,"READY");
  assertCompactMarketView(f.q,a,20);
  assert.deepEqual(a.receipt,f.receipt);
  assert.equal(f.reads,4);
  for(let i=0;i<n-1;i++){
   const v=await runPred(f,i);
   assert.equal(v.status,"PREDECESSOR_PASS");
   assert.equal(v.complete,true);
   assert.equal(v.dot,"dot-"+(i+1));
  }
  assert.equal(f.reads,4+n-1);
 });
 test(`P${version}.1 Dot ${n} reads all ten candidates and market rows of a large request at once`,async()=>{
  const f=largeMarketFixture(n);
  assert.deepEqual(validateResearchJobV2(f.q),{valid:true,errors:[]});
  const originalLength=JSON.stringify(f.q).length;
  assert.ok(originalLength>24000);
  const ready=await runInput(f);
  assert.equal(ready.status,"READY");
  assert.equal(ready.candidate_count,10);
  assert.deepEqual(ready.receipt,f.receipt);
  assert.equal(ready.reads,4);
  assert.equal(f.reads,4);
  assert.equal(f.writes,0);
  const readyLength=JSON.stringify(ready).length;
  if(n<=3)assert.ok(readyLength<24000);
  else assert.ok(readyLength<originalLength*0.75);
  assertCompactMarketView(f.q,ready,41);
 });
 test(`P${version}.1 Dot ${n} reads six small predecessor items in one pinned fetch per predecessor`,async()=>{
  const f=fixture(n);
  for(const [index,predecessor] of f.q.predecessors.entries()){
   const results=Array.from({length:6},(_,i)=>({...item(index+1),asset_id:asset+(index+1)+i}));
   replacePredecessorResults(f,index,results);
   const page=await runPred(f,index);
   assert.equal(page.status,"PREDECESSOR_PASS");
   assert.equal(page.dot,predecessor.dot_id);
   assert.equal(page.complete,true);
   assert.equal(page.next_result_offset,results.length);
   assert.deepEqual(page.results,results);
   assert.equal(f.reads,index+1);
  }
  assert.equal(f.writes,0);
 });
 test(`P${version}.1 Dot ${n} continues an oversized predecessor by offset without losing rows`,async()=>{
  const f=fixture(n),index=f.q.predecessors.length-1;
  const results=Array.from({length:8},(_,i)=>({...item(index+1),asset_id:asset+i,thesis:"A detailed finding. ".repeat(155)}));
  replacePredecessorResults(f,index,results);
  const first=await runPred(f,index);
  assert.equal(first.status,"PREDECESSOR_PASS");
  assert.equal(first.complete,false);
  assert.ok(first.next_result_offset>3&&first.next_result_offset<results.length);
  assert.equal(first.next_result_offset,first.results.length);
  const firstPageChars=first.results.reduce((size,result)=>size+JSON.stringify(result).length,0);
  assert.ok(firstPageChars<=16000);
  assert.ok(firstPageChars+JSON.stringify(results[first.next_result_offset]).length>16000);
  const second=await runPred(f,index,first.next_result_offset,first.next_discovery_offset);
  assert.equal(second.complete,true);
  assert.equal(second.next_result_offset,results.length);
  assert.deepEqual([...first.results,...second.results],results);
  assert.equal(f.reads,2);
  assert.equal(f.writes,0);
 });
 test(`P${version}.1 Dot ${n} diagnoses a missing GitHub writer without claiming a publication`,async()=>{
  const f=fixture(n);
  delete f.tools.mcp__GitHub__create_file;
  await assert.rejects(runPublish(f),{message:"GITHUB_WRITE_TOOL_UNAVAILABLE"});
  assert.equal(f.result,null);
  assert.equal(f.writes,0);
 });
 if(n===5){
  test("P16.1 Dot 5 retains paper advisory rules and the read-only watchdog",()=>{
   assert.match(prompt,/PAPER_SIGNAL=BUY/);
   assert.match(prompt,/PAPER_SIGNAL=SELL/);
   assert.match(prompt,/read-only Abnahme/);
   assert.match(prompt,/DOT_REPORT_ACCESS_UNAVAILABLE/);
  });
 }
 test("P15 dot "+n+": altered predecessor reference/blob and current request fail closed",async()=>{const f=fixture(n);const p=f.q.predecessors[0],stored=f.prior.get(p.path);f.prior.set(p.path,{...stored,sha:"d".repeat(40)});await assert.rejects(runPred(f,0),/PREDECESSOR_BINDING_INVALID/);f.prior.set(p.path,stored);p.path="unbound/result.json";f.rebuild();await assert.rejects(runInput(f),/REQUEST_BINDING_INVALID/);p.path="coordination/v2/"+p.dot_id+"/"+p.run_id+"/result.json";f.rebuild();f.wrongHead=true;await assert.rejects(runInput(f),/CURRENT_REQUEST_CHANGED/);assert.equal(f.writes,0);});
 test("P15 dot "+n+": predecessor batches retain every result and discovery",async()=>{const f=fixture(n),p=f.q.predecessors[0],z=JSON.parse(f.prior.get(p.path).content);z.results=Array.from({length:7},(_,i)=>({...item(1),asset_id:asset+i}));z.discoveries=Array.from({length:5},(_,i)=>({asset_id:"lead"+i}));const content=JSON.stringify(z);p.blob=blobShaV2(content);f.prior.set(p.path,{sha:p.blob,content});let ro=0,di=0,all=[],leads=[];for(let step=0;step<6;step++){const v=await runPred(f,0,ro,di);all.push(...v.results);leads.push(...v.discoveries);ro=v.next_result_offset;di=v.next_discovery_offset;if(v.complete)break;}assert.deepEqual(all,z.results);assert.deepEqual(leads,z.discoveries);});
 test("P15 dot "+n+": publish V2-valid result and exact readback; never overwrite",async()=>{const f=fixture(n);const a=await runPublish(f);assert.equal(a.status,"PUBLISHED_READBACK_PASS");assert.equal(f.writes,1);assert.deepEqual(validateResearchResultV2(f.q,JSON.parse(f.result),f.receipt,now),{valid:true,errors:[]});assert.equal((await runInput(f)).status,"RESULT_ALREADY_PRESENT");assert.equal((await runPublish(f)).status,"RESULT_ALREADY_PRESENT");assert.equal(f.writes,1);});
 test("P15 dot "+n+": role boundaries and evidence validation",async()=>{const f=fixture(n);f.items[0].assessment="BUY";await assert.rejects(runPublish(f),/RESULT_ITEM_INVALID/);f.items=[item(n)];if(n===4){f.items[0].assessment="REVIEW_REQUIRED";await assert.rejects(runPublish(f),/RISK_ASSESSMENT_INVALID/);f.items=[item(n)];}f.discoveries=[{asset_id:chain+":MintB",chain_id:chain,contract_address:"MintB",pool_address:null,thesis:"fixture lead",research:[{source_kind:"CHATGPT_RESEARCH",url:"https://example.test/",retrieved_at:t(-1),observed_at:null,status:"SUPPORTED",finding:"fixture only"}]}];if(n<=3){const v=await runPublish(f);assert.equal(v.status,"PUBLISHED_READBACK_PASS");assert.deepEqual(validateResearchResultV2(f.q,JSON.parse(f.result),f.receipt,now),{valid:true,errors:[]});}else{await assert.rejects(runPublish(f),/ROLE_DISCOVERY_FORBIDDEN/);assert.equal(f.writes,0);}});
 test("P15 dot "+n+": ambiguous write reads back HEAD without retry",async()=>{const f=fixture(n);f.ambiguous=true;assert.equal((await runPublish(f)).status,"PUBLISHED_READBACK_HEAD_ONLY");assert.equal(f.writes,1);assert.equal(validateResearchResultV2(f.q,JSON.parse(f.result),f.receipt,now).valid,true);});
}
