import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {blobShaV2,validateResearchJobV2,validateResearchResultV2} from "../src/contracts/research-v2.mjs";

const prompt=(await readFile(new URL("../prompts/dot-1-poll-v2-p14.md",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
function block(name){const start="<!-- P14_"+name+"_BEGIN -->\n",end="\n<!-- P14_"+name+"_END -->";const parts=prompt.split(start);assert.equal(parts.length,2);const raw=parts[1].split(end)[0];assert.ok(raw.startsWith("\x60\x60\x60js\n")&&raw.endsWith("\n\x60\x60\x60"));return raw.slice(6,-4);}
const input=new AsyncFunction("tools","text","Date",block("INPUT"));
const publish=new AsyncFunction("tools","text","Date","runId","receipt","items","limitations",block("PUBLISH"));
const now=Date.parse("2026-12-03T17:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString();
const Clock=class extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}};
const commit="a".repeat(40),head="b".repeat(40),publication="c".repeat(40),runId="22222222-2222-4222-8222-000000000001",cycleId="11111111-1111-4111-8111-111111111111",chain="solana:mainnet-beta",asset=chain+":MintA",root="https://api.github.com/repos/127027/Sniperbot-",dir="coordination/v2/dot-1/"+runId;
function fixture(){
 const q={schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:"dot-1",run_id:runId,cycle_id:cycleId,created_at:t(-10),expires_at:t(5390),dispatch_mode:"POLL",catalog:{commit,blob:commit,total_candidates:10},predecessors:[],open_asset_ids:[],candidates:[{asset_id:asset,chain_id:chain,contract_address:"MintA",identity_status:"TECHNICALLY_VERIFIED",origin:"LAPTOP",pool_address:"PoolA",source_series:[{provider_id:"dexscreener",source_kind:"LAPTOP_PROVIDER",points:[-150,-80,-20].map(s=>({chain_id:chain,contract_address:"MintA",pool_address:"PoolA",source_id:"dexscreener",observed_at:t(s),received_at:t(s+1),price_usd:1,liquidity_usd:20000,buys_5m:20,sells_5m:5}))}],missing_fields:["EXTERNAL_IDENTITY_UNCONFIRMED"]}]};
 const f={q,result:null,reads:0,writes:0,wrongHead:false,ambiguous:false,rows:[]};
 f.rebuild=()=>{f.content=JSON.stringify(q)+"\n";f.blob=blobShaV2(f.content);f.receipt={input_commit:commit,input_blob:f.blob,source_comment_id:123};f.comment={id:123,body:"A02_POLL_V2 dot-1 "+runId+" "+commit+" "+f.blob,user:{login:"127027",type:"User"},issue_url:root+"/issues/105",created_at:t(-9),updated_at:t(-9)};f.rows=[f.comment];};
 f.rebuild();
 f.tools={
  async mcp__GitHub__fetch({url}){f.reads++;const path=url.slice(root.length);let value;if(path.startsWith("/issues/105/comments?"))value=f.rows;else if(path==="/branches/r32-data")value={commit:{sha:head}};else if(path==="/issues/comments/123")value=f.comment;else if(path==="/contents/"+dir+"?ref="+head)value=[{name:"request.json",sha:f.wrongHead?"d".repeat(40):f.blob},...(f.result?[{name:"result.json",sha:blobShaV2(f.result)}]:[])];else throw Error("UNEXPECTED_API:"+path);return{result:{content:JSON.stringify(value)}};},
  async mcp__GitHub__fetch_file({path,ref}){f.reads++;if(path===dir+"/request.json"&&[commit,head].includes(ref))return{result:{sha:f.blob,content:f.content}};if(path===dir+"/result.json"&&f.result&&[head,publication,"r32-data"].includes(ref))return{result:{sha:blobShaV2(f.result),content:f.result}};throw Error("UNEXPECTED_FILE:"+path+":"+ref);},
  async mcp__GitHub__create_file({path,branch,content}){f.writes++;assert.equal(path,dir+"/result.json");assert.equal(branch,"r32-data");assert.equal(f.result,null);f.result=content;if(f.ambiguous)throw Error("MOCK_TIMEOUT_AFTER_WRITE");return{result:{commit_sha:publication}};}
 };
 f.items=[{asset_id:asset,assessment:"INSUFFICIENT_EVIDENCE",status:"PARTIAL",thesis:"fixture, no confirmed early trend",missing_fields:["EXTERNAL_SOURCE_MISSING"],research:[],risk:null}];
 return f;
}
async function runInput(f){let out;await input(f.tools,v=>out=v,Clock);return out;}
async function runPublish(f){let out;await publish(f.tools,v=>out=v,Clock,runId,f.receipt,f.items,["offline fixture"]);return out;}
test("P14 actual input block: one read when no authentic active job",async()=>{const f=fixture();f.rows=[{...f.comment,user:{login:"spoof",type:"User"}}];const r=await runInput(f);assert.equal(r.status,"NO_PENDING_JOB");assert.equal(f.reads,1);assert.equal(f.writes,0);});
test("P14 actual input block: four reads, exact immutable V2 request",async()=>{const f=fixture();assert.equal(validateResearchJobV2(f.q).valid,true);const r=await runInput(f);assert.equal(r.status,"READY");assert.deepEqual(r.request,f.q);assert.deepEqual(r.receipt,f.receipt);assert.equal(r.reads,4);assert.equal(f.reads,4);assert.equal(f.writes,0);});
test("P14 input fails closed on duplicate or altered request",async()=>{const f=fixture();f.rows.push({...f.comment,id:124});await assert.rejects(runInput(f),/DUPLICATE_ACTIVE_RUN/);f.rows=[f.comment];f.wrongHead=true;await assert.rejects(runInput(f),/CURRENT_REQUEST_CHANGED/);assert.equal(f.writes,0);});
test("P14 input does not treat an expired request as READY",async()=>{const f=fixture();f.q.created_at=t(-100);f.q.expires_at=t(-1);f.rebuild();const r=await runInput(f);assert.equal(r.status,"EXPIRED");assert.equal(f.writes,0);});
test("P14 actual publication block produces valid V2 result and exact readback; never overwrites",async()=>{const f=fixture();const r=await runPublish(f);assert.equal(r.status,"PUBLISHED_READBACK_PASS");assert.equal(r.commit,publication);assert.equal(f.writes,1);assert.deepEqual(validateResearchResultV2(f.q,JSON.parse(f.result),f.receipt,now),{valid:true,errors:[]});const a=await runInput(f);assert.equal(a.status,"RESULT_ALREADY_PRESENT");const b=await runPublish(f);assert.equal(b.status,"RESULT_ALREADY_PRESENT");assert.equal(f.writes,1);});
test("P14 publication rejects stale deadlines, forged evidence and changed comments",async()=>{const f=fixture();f.items[0].research=[{source_kind:"CHATGPT_RESEARCH",url:"https://example.test/",retrieved_at:t(1),observed_at:null,status:"SUPPORTED",finding:"future evidence"}];await assert.rejects(runPublish(f),/RESULT_ITEM_INVALID/);f.items[0].research=[];f.comment={...f.comment,user:{login:"spoof",type:"User"}};await assert.rejects(runPublish(f),/PUBLISH_COMMENT_INVALID/);f.q.created_at=t(-100);f.q.expires_at=t(-1);f.rebuild();await assert.rejects(runPublish(f),/JOB_EXPIRED_OR_INVALID/);assert.equal(f.writes,0);});
test("P14 ambiguous write uses verified HEAD bytes, not a second write or false full readback",async()=>{const f=fixture();f.ambiguous=true;const r=await runPublish(f);assert.equal(r.status,"PUBLISHED_READBACK_HEAD_ONLY");assert.equal(f.writes,1);assert.equal(validateResearchResultV2(f.q,JSON.parse(f.result),f.receipt,now).valid,true);});
