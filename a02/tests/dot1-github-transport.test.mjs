import test from "node:test";
import assert from "node:assert/strict";
import {Dot1GitHubTransport,gitBlobSha} from "../src/adapters/dot1-github-transport.mjs";
import {eventCommand,requestPath} from "../src/contracts/dot1-job.mjs";
const root="https://api.github.com/repos/127027/Sniperbot-",id="f7e5d214-9c31-4db4-b6ef-3ab21b8c20d1",head="a".repeat(40),text="{}\n",blob=gitBlobSha(text),p=requestPath(id),body=eventCommand(id,head,blob);
const res=(data,status=200)=>({ok:status===200||status===201,status,json:async()=>data});
const contents=()=>({type:"file",path:p,sha:blob,encoding:"base64",content:Buffer.from(text).toString("base64")});
const comment={id:1,body,user:{login:"127027",type:"User"},issue_url:root+"/issues/104",created_at:"2026-12-01T12:00:00Z",updated_at:"2026-12-01T12:00:00Z"};
test("publishes create-only request, verifies hash at immutable commit",async()=>{
 let exists=false,puts=0;
 const tr=new Dot1GitHubTransport({token:"fixture",fetchImpl:async(url,opts)=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return res({object:{sha:head}});
  if(url===root+"/contents/"+p&&opts.method==="PUT"){
   const b=JSON.parse(opts.body);assert.equal(b.branch,"r32-data");assert.ok(!Object.hasOwn(b,"sha"));assert.equal(Buffer.from(b.content,"base64").toString(),text);exists=true;puts++;return res({commit:{sha:head},content:{sha:blob}},201);
  }
  if(url===root+"/contents/"+p+"?ref="+head)return exists?res(contents()):res({},404);
  throw Error("unexpected");
 }});
 assert.equal((await tr.publishRequest(id,text)).blob,blob);assert.equal((await tr.publishRequest(id,text)).content,text);assert.equal(puts,1);
});
test("rejects corrupted bytes even with matching advertised blob",async()=>{
 const tr=new Dot1GitHubTransport({token:"fixture",fetchImpl:async url=>url.endsWith("/git/ref/heads/r32-data")?res({object:{sha:head}}):res({...contents(),content:"eA=="})});
 await assert.rejects(tr.publishRequest(id,text),/HASH_MISMATCH/);
});
test("validates actual GitHub author and unchanged comment; rejects duplicate matching commands",async()=>{
 const tr=new Dot1GitHubTransport({token:"fixture",fetchImpl:async url=>url.includes("?per_page")?res([comment]):res(comment)});
 assert.equal((await tr.findComment(body)).id,1);assert.equal((await tr.verifyComment(1,body)).id,1);
 const dup=new Dot1GitHubTransport({token:"fixture",fetchImpl:async()=>res([comment,{...comment,id:2}])});
 await assert.rejects(dup.findComment(body),/DUPLICATE/);
 const bad=new Dot1GitHubTransport({token:"fixture",fetchImpl:async()=>res({...comment,user:{login:"someone",type:"User"}})});
 await assert.rejects(bad.verifyComment(1,body),/RECEIPT/);
});

test("large real-size catalog blob decodes without RegExp stack overflow",async()=>{
 const content='{"fixture":"'+"x".repeat(14410598-14)+'"}';
 const hash=gitBlobSha(content),catalogPath="catalog/candidates.json";
 const tr=new Dot1GitHubTransport({token:"fixture",fetchImpl:async url=>{
  if(url.endsWith("/git/ref/heads/r32-data"))return res({object:{sha:head}});
  if(url===root+"/contents/"+catalogPath+"?ref="+head)return res({type:"file",path:catalogPath,sha:hash,encoding:"none",content:""});
  if(url===root+"/git/blobs/"+hash)return res({sha:hash,encoding:"base64",content:Buffer.from(content).toString("base64")});
  throw Error("unexpected");
 }});
 const f=await tr.catalog();
 assert.equal(f.blob,hash);assert.equal(f.content,content);
});
test("canonical base64 check rejects invalid alphabet, truncated or excess padding and noncanonical pad bits",async()=>{
 for(const encoded of ["eA==!","eA","eA===","eB=="]){
  const tr=new Dot1GitHubTransport({token:"fixture",fetchImpl:async url=>url.endsWith("/git/ref/heads/r32-data")?res({object:{sha:head}}):res({type:"file",path:"catalog/candidates.json",sha:gitBlobSha("x"),encoding:"base64",content:encoded})});
  await assert.rejects(tr.catalog(),/GIT_BASE64_INVALID/);
 }
});
