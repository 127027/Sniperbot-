import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const prompt=(await readFile(new URL("../prompts/dot-2-poll-v2-p15-2.md",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
const originalPrompt=await readFile(new URL("../prompts/dot-2-poll-v2-p15.md",import.meta.url),"utf8");
const code=prompt.match(/<!-- P15_2_START_BEGIN -->\n```js\n([\s\S]*?)\n```\n<!-- P15_2_START_END -->/)?.[1];
assert.ok(code);
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const start=new AsyncFunction("tools","text","Date",code);

const repository="127027/Sniperbot-";
const issue=`https://api.github.com/repos/${repository}/issues/106`;
const mailbox=`${issue}/comments?per_page=100&page=1`;
const ref="844bbe88b14c18243a558eee2f192874df055a6f";
const path="a02/prompts/dot-2-poll-v2-p15.md";
const blob="946b9233ddf4081e9f89a59e0e801d6d88073cb2";
const procedure="# Pinned P15.1 fixture\r\n\r\nExact procedure content.\r\n";
const now=Date.parse("2026-12-07T18:00:00.000Z");
const Clock=class extends Date{
 constructor(...args){super(...(args.length?args:[now]));}
 static now(){return now;}
};

function comment(ageSeconds){
 const timestamp=new Date(now-ageSeconds*1000).toISOString();
 return {
  id:123,body:`A02_POLL_V2 dot-2 22222222-2222-4222-8222-000000000002 ${ref} ${blob}`,
  user:{login:"127027",type:"User"},issue_url:issue,created_at:timestamp,updated_at:timestamp
 };
}
function fixture(comments){
 const f={calls:[],output:[],content:JSON.stringify(comments),procedureSha:blob};
 f.tools={
  async mcp__GitHub__fetch({url,method}){
   assert.equal(url,mailbox);
   assert.equal(method??"GET","GET");
   f.calls.push("mailbox");
   return {result:{content:f.content}};
  },
  async mcp__GitHub__fetch_file(args){
   assert.deepEqual(args,{repository_full_name:repository,path,ref});
   f.calls.push("procedure");
   return {result:{sha:f.procedureSha,content:procedure}};
  }
 };
 return f;
}
async function run(f){
 await start(f.tools,value=>f.output.push(value),Clock);
 return f.output;
}

test("P15.2 bootstrap is shorter than P15.1 and does not evaluate fetched source",()=>{
 assert.ok(Buffer.byteLength(prompt)<Buffer.byteLength(originalPrompt));
 assert.doesNotMatch(code,/\b(?:eval|Function|import)\s*\(/);
});
test("P15.2 reports no pending job in one read when a complete first page has no active authentic comment",async()=>{
 const fresh=comment(10);
 const f=fixture([
  comment(5402),
  {...fresh,user:{login:"spoof",type:"User"}},
  {...fresh,user:{login:"127027",type:"Bot"}},
  {...fresh,updated_at:new Date(now).toISOString()},
  {...fresh,body:fresh.body.replace("dot-2","dot-3")},
  {...fresh,body:fresh.body.replace(blob,"invalid-blob")}
 ]);
 delete f.tools.mcp__GitHub__fetch_file;
 const [out]=await run(f);
 assert.equal(out.status,"NO_PENDING_JOB");
 assert.equal(out.reads,1);
 assert.equal(f.output.length,1);
 assert.deepEqual(f.calls,["mailbox"]);
});
test("P15.2 loads the exact pinned procedure when an authentic comment is still in the poll window",async()=>{
 const f=fixture([comment(5401)]);
 const [out,loaded]=await run(f);
 assert.equal(out.status,"CONTINUE");
 assert.equal(out.reads,2);
 assert.equal(loaded,procedure);
 assert.equal(f.output.length,2);
 assert.deepEqual(f.calls,["mailbox","procedure"]);
});
test("P15.2 a full initial page requires the complete procedure even without an authentic first-page comment",async()=>{
 const f=fixture(Array.from({length:100},(_,i)=>({...comment(10),id:i+1,user:{login:"spoof",type:"User"}})));
 const [out,loaded]=await run(f);
 assert.equal(out.status,"CONTINUE");
 assert.equal(out.reads,2);
 assert.equal(loaded,procedure);
 assert.deepEqual(f.calls,["mailbox","procedure"]);
});
test("P15.2 rejects an incorrect procedure blob before returning its content",async()=>{
 const f=fixture([comment(10)]);
 f.procedureSha="d".repeat(40);
 await assert.rejects(run(f),{message:"PROCEDURE_PIN_MISMATCH"});
 assert.deepEqual(f.output,[]);
 assert.deepEqual(f.calls,["mailbox","procedure"]);
});
test("P15.2 explicitly diagnoses missing GitHub readers",async()=>{
 const missingMailbox=fixture([]);
 delete missingMailbox.tools.mcp__GitHub__fetch;
 await assert.rejects(run(missingMailbox),{message:"GITHUB_READ_TOOL_UNAVAILABLE"});
 assert.deepEqual(missingMailbox.calls,[]);
 assert.deepEqual(missingMailbox.output,[]);

 const missingProcedure=fixture([comment(10)]);
 delete missingProcedure.tools.mcp__GitHub__fetch_file;
 await assert.rejects(run(missingProcedure),{message:"GITHUB_FILE_TOOL_UNAVAILABLE"});
 assert.deepEqual(missingProcedure.calls,["mailbox"]);
 assert.deepEqual(missingProcedure.output,[]);
});
test("P15.2 fails closed on malformed mailbox content and invalid authenticated timestamps",async()=>{
 for(const content of ["{","{}"]){
  const f=fixture([]);
  f.content=content;
  await assert.rejects(run(f),{message:"MAILBOX_INVALID"});
  assert.deepEqual(f.calls,["mailbox"]);
  assert.deepEqual(f.output,[]);
 }
 for(const row of [comment(-1),{...comment(10),created_at:"invalid",updated_at:"invalid"}]){
  const f=fixture([row]);
  await assert.rejects(run(f),{message:"COMMENT_TIME_INVALID"});
  assert.deepEqual(f.calls,["mailbox"]);
  assert.deepEqual(f.output,[]);
 }
});
