import path from "node:path";
import {mkdir} from "node:fs/promises";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";

function clockMs(clock){
  const value=clock();
  const ms=value instanceof Date?value.getTime():new Date(value).getTime();
  if(!Number.isFinite(ms))throw new TypeError("RATE_LIMIT_CLOCK_INVALID");
  return ms;
}
function safeName(value){return String(value).replace(/[^a-z0-9._-]/gi,"_");}

export class SourceRateLimiter{
  constructor({dataDir,clock=()=>new Date()}={}){
    if(typeof dataDir!=="string"||!dataDir.trim())throw new TypeError("RATE_LIMIT_DATA_DIRECTORY_REQUIRED");
    this.root=path.resolve(dataDir,"rate-limits");
    this.clock=clock;
  }
  async acquire(sourceId,limitPerMinute,windowMs=60000){
    if(typeof sourceId!=="string"||!sourceId.trim())throw new TypeError("RATE_LIMIT_SOURCE_REQUIRED");
    if(!Number.isInteger(limitPerMinute)||limitPerMinute<1)throw new TypeError("RATE_LIMIT_INVALID");
    if(!Number.isInteger(windowMs)||windowMs<1000)throw new TypeError("RATE_LIMIT_WINDOW_INVALID");
    await mkdir(this.root,{recursive:true});
    const statePath=path.join(this.root,safeName(sourceId)+".json");
    const lockPath=path.join(this.root,safeName(sourceId)+".lock");
    const now=clockMs(this.clock),cutoff=now-windowMs;
    return withFileLock(lockPath,async()=>{
      const state=await readJson(statePath,{source_id:sourceId,requests:[]});
      const requests=(Array.isArray(state.requests)?state.requests:[]).filter(x=>Number.isFinite(x)&&x>cutoff);
      if(requests.length>=limitPerMinute){
        const retryMs=Math.max(0,requests[0]+windowMs-now);
        const error=new Error("SOURCE_RATE_LIMITED:"+sourceId);
        error.code="RATE_LIMITED";
        error.source_id=sourceId;
        error.retry_after_seconds=Math.ceil(retryMs/1000);
        error.quota={source_id:sourceId,limit:limitPerMinute,used:requests.length,remaining:0,window_ms:windowMs};
        throw error;
      }
      requests.push(now);
      const quota={source_id:sourceId,limit:limitPerMinute,used:requests.length,remaining:Math.max(0,limitPerMinute-requests.length),window_ms:windowMs,reset_at:new Date(requests[0]+windowMs).toISOString()};
      await writeJsonAtomic(statePath,{...quota,requests,updated_at:new Date(now).toISOString()});
      return quota;
    });
  }
}
