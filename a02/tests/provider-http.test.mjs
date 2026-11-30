import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {SourceRateLimiter} from "../src/adapters/source-rate-limiter.mjs";
import {requestJson} from "../src/adapters/provider-http.mjs";

function response(status,data,{retryAfter=null}={}){
  return{ok:status>=200&&status<300,status,headers:{get:name=>name==="retry-after"?retryAfter:null},async json(){return data;}};
}
test("source rate limiter shares a rolling window across instances",async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),"a02-rate-"));
  try{
    const clock=()=>new Date("2026-11-30T10:00:00.000Z");
    const a=new SourceRateLimiter({dataDir:dir,clock}),b=new SourceRateLimiter({dataDir:dir,clock});
    const first=await a.acquire("test-source",1);
    assert.equal(first.remaining,0);
    await assert.rejects(()=>b.acquire("test-source",1),e=>e.code==="RATE_LIMITED"&&e.retry_after_seconds===60);
    const later=new SourceRateLimiter({dataDir:dir,clock:()=>new Date("2026-11-30T10:01:01.000Z")});
    assert.equal((await later.acquire("test-source",1)).remaining,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("requestJson classifies rate limits without leaking the request URL",async()=>{
  await assert.rejects(()=>requestJson({url:"https://example.invalid/?api-key=secret",fetchImpl:async()=>response(429,{}, {retryAfter:"7"})}),
    e=>e.code==="RATE_LIMITED"&&e.retry_after_seconds===7&&!e.message.includes("secret"));
});
test("requestJson classifies timeouts and malformed JSON",async()=>{
  await assert.rejects(()=>requestJson({url:"https://example.invalid",fetchImpl:async()=>{const e=new Error("timeout");e.name="TimeoutError";throw e;}}),e=>e.code==="TIMEOUT");
  await assert.rejects(()=>requestJson({url:"https://example.invalid",fetchImpl:async()=>({ok:true,status:200,async json(){throw Error("bad json");}})}),e=>e.code==="INVALID_RESPONSE");
});
