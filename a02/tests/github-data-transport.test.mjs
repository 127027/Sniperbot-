import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {
  CANONICAL_DATA_PATHS,
  LOCAL_WRITABLE_DATA_PATHS,
  GitHubDataTransport
} from "../src/adapters/github-data-transport.mjs";

const sha=value=>createHash("sha256").update(value,"utf8").digest("hex");
const response=(status,payload,headers={})=>({
  status,ok:status>=200&&status<300,
  headers:{get:name=>headers[name.toLowerCase()]??null},
  json:async()=>payload
});

test("transport allowlist contains exactly the seven canonical interface paths",()=>{
 assert.deepEqual(CANONICAL_DATA_PATHS,[
  "catalog/candidates.json","portfolio/holdings.json",
  "signals/dot-1.json","signals/dot-2.json","signals/dot-3.json",
  "signals/dot-4.json","reports/dot-5-scorecard.json"
 ]);
 assert.deepEqual(LOCAL_WRITABLE_DATA_PATHS,["catalog/candidates.json","portfolio/holdings.json"]);
});

test("transport rejects paths outside the canonical allowlist",async()=>{
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async()=>{throw new Error("must not fetch");}});
 await assert.rejects(client.readFile("r32/signals/dot-1.json"),{code:"DATA_PATH_NOT_ALLOWLISTED"});
});

test("transport never allows the laptop to overwrite Dot-owned feeds or scorecard",async()=>{
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async()=>{throw new Error("must not fetch");}});
 for(const path of ["signals/dot-1.json","signals/dot-2.json","signals/dot-3.json","signals/dot-4.json","reports/dot-5-scorecard.json"]){
  await assert.rejects(client.writeLocalFile(path,"{}",{message:"test"}),{code:"DATA_PATH_OWNED_BY_DOT"});
 }
});

test("readFile returns decoded content and verified content hash",async()=>{
 const content='{"mode":"PAPER_ONLY"}\n';
 const blobSha="blob-read";
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async()=>response(200,{
  type:"file",encoding:"base64",content:Buffer.from(content).toString("base64"),sha:blobSha
 })});
 assert.deepEqual(await client.readFile("catalog/candidates.json"),{
  path:"catalog/candidates.json",content,blobSha,contentSha256:sha(content)
 });
});

test("writeLocalFile creates a missing local-owned file and verifies readback",async()=>{
 const content='{"schema_version":"1.0.0","mode":"PAPER_ONLY"}\n';
 const blobSha="blob-new",commitSha="commit-new";
 let reads=0,puts=0;
 const client=new GitHubDataTransport({token:"test-token",sleep:async()=>{},fetchImpl:async(url,options)=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return response(200,{object:{sha:reads===0?"head-before":"head-after"}});
  if(options.method==="PUT"){
   puts++;
   assert.equal(JSON.parse(options.body).branch,"r32-data");
   return response(201,{commit:{sha:commitSha},content:{sha:blobSha}});
  }
  reads++;
  if(reads===1)return response(404,{message:"Not Found"});
  return response(200,{type:"file",encoding:"base64",content:Buffer.from(content).toString("base64"),sha:blobSha});
 }});
 const receipt=await client.writeLocalFile("catalog/candidates.json",content,{message:"test publish"});
 assert.equal(puts,1);
 assert.equal(receipt.commitSha,commitSha);
 assert.equal(receipt.blobSha,blobSha);
 assert.equal(receipt.contentSha256,sha(content));
 assert.equal(receipt.readbackVerified,true);
});

test("writeLocalFile refuses an existing file without its current blob SHA",async()=>{
 let puts=0;
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async(url,options)=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return response(200,{object:{sha:"head"}});
  if(options.method==="PUT"){puts++;return response(201,{});}
  return response(200,{type:"file",encoding:"base64",content:Buffer.from("{}").toString("base64"),sha:"current-blob"});
 }});
 await assert.rejects(client.writeLocalFile("catalog/candidates.json","[]",{message:"update"}),/EXPECTED_BLOB_SHA_REQUIRED/);
 assert.equal(puts,0);
});

test("writeLocalFile rejects a stale expected blob SHA before writing",async()=>{
 let puts=0;
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async(url,options)=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return response(200,{object:{sha:"head"}});
  if(options.method==="PUT"){puts++;return response(201,{});}
  return response(200,{type:"file",encoding:"base64",content:Buffer.from("{}").toString("base64"),sha:"current-blob"});
 }});
 await assert.rejects(client.writeLocalFile("catalog/candidates.json","[]",{message:"update",expectedBlobSha:"stale-blob"}),/BLOB_SHA_CONFLICT/);
 assert.equal(puts,0);
});

test("transport retries transient GET responses with bounded backoff",async()=>{
 let calls=0,delays=0;
 const client=new GitHubDataTransport({token:"test-token",sleep:async()=>{delays++;},maxReadAttempts:3,fetchImpl:async()=>{
  calls++;
  if(calls<3)return response(503,{message:"unavailable"});
  return response(200,{object:{sha:"head-ok"}});
 }});
 assert.equal(await client.getBranchHead(),"head-ok");
 assert.equal(calls,3);
 assert.equal(delays,2);
});

test("transport retries GitHub primary rate-limit GET responses",async()=>{
 let calls=0,delays=0;
 const client=new GitHubDataTransport({token:"test-token",sleep:async()=>{delays++;},maxReadAttempts:2,fetchImpl:async()=>{
  calls++;
  if(calls===1)return response(403,{message:"rate limited"},{"x-ratelimit-remaining":"0","x-ratelimit-reset":String(Math.floor(Date.now()/1000))});
  return response(200,{object:{sha:"after-limit"}});
 }});
 assert.equal(await client.getBranchHead(),"after-limit");
 assert.equal(calls,2);
 assert.equal(delays,1);
});


test("readFile falls back to the immutable Git blob API for Contents API large-file responses",async()=>{
 const content=JSON.stringify({mode:"PAPER_ONLY",payload:"x".repeat(1024*1024+64)})+"\\n";
 const blobSha="large-blob-sha";
 const calls=[];
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async(url)=>{
  calls.push(url);
  if(url.includes("/contents/catalog/candidates.json")){
   return response(200,{type:"file",encoding:"none",content:"",sha:blobSha,size:content.length});
  }
  if(url.endsWith("/git/blobs/"+blobSha)){
   return response(200,{sha:blobSha,encoding:"base64",content:Buffer.from(content,"utf8").toString("base64"),size:Buffer.byteLength(content)});
  }
  throw new Error("unexpected URL");
 }});
 const result=await client.readFile("catalog/candidates.json");
 assert.equal(result.content,content);
 assert.equal(result.blobSha,blobSha);
 assert.equal(result.contentSha256,sha(content));
 assert.equal(calls.length,2);
 assert.ok(calls[1].endsWith("/git/blobs/"+blobSha));
});

test("readFile rejects an invalid large-file blob response instead of accepting empty data",async()=>{
 const client=new GitHubDataTransport({token:"test-token",fetchImpl:async(url)=>{
  if(url.includes("/contents/catalog/candidates.json"))return response(200,{type:"file",encoding:"none",content:"",sha:"large-blob-sha"});
  return response(200,{sha:"wrong-blob-sha",encoding:"base64",content:"e30="});
 }});
 await assert.rejects(client.readFile("catalog/candidates.json"),{code:"GITHUB_BLOB_RESPONSE_INVALID"});
});

test("HTTP 422 retains safe API diagnostics without leaking credentials or request contents",async()=>{
 const client=new GitHubDataTransport({token:"secret-test-token",fetchImpl:async(url,options)=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return response(200,{object:{sha:"head"}});
  if(options.method==="PUT")return response(422,{message:"Validation Failed secret-test-token",errors:[{resource:"Commit",field:"content",code:"invalid"}]});
  return response(404,{message:"Not Found"});
 }});
 await assert.rejects(client.writeLocalFile("catalog/candidates.json","{}",{message:"publish"}),e=>{
  assert.equal(e.status,422);assert.equal(e.details.method,"PUT");assert.match(e.details.endpoint,/catalog\/candidates.json$/);
  assert.equal(e.details.github_message,"Validation Failed [REDACTED]");assert.equal(e.details.validation_errors[0].field,"content");assert.ok(e.details.request_bytes>0);return true;
 });
});
