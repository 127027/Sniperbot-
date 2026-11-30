import {createHash} from "node:crypto";
import {parseUtc} from "../core/index.mjs";
import {validateDotFeed} from "./index.mjs";
const DOTS=["dot-1","dot-2","dot-3","dot-4"];
const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const validTime=x=>{try{parseUtc(x);return true;}catch{return false;}};
const has=(values,x)=>values.includes(x);

export function inspectFeed({dotId,path,file,nowMs,holdingsHash=null,holdingsGeneratedAt=null,maxHoldingsAgeSeconds=300}){
 const base={dot_id:dotId,path,status:"MISSING",freshness_status:"UNKNOWN",publication_status:"UNKNOWN",actionable:false};
 if(!file)return base;
 let f;try{f=JSON.parse(file.content);}catch{return{...base,status:"INVALID_JSON"};}
 const validation=validateDotFeed(f);
 if(!validation.valid)return{...base,status:"INVALID",issues:validation.errors};
 const out={...base,run_id:f.run_id,cycle_id:f.cycle_id,run_status:f.run_status,feed_content_status:f.feed_content_status,generated_at:f.generated_at,observed_at:f.observed_at,expires_at:f.expires_at,blob_sha:file.blobSha??null,content_sha256:hash(file.content),unknown_fields:validation.unknown_fields};
 if(f.dot_id!==dotId)return{...out,status:"DOT_ID_MISMATCH"};
 const generated=Date.parse(f.generated_at),observed=Date.parse(f.observed_at),cycle=Date.parse(f.cycle_id);
 if(generated>nowMs||observed>nowMs||cycle>nowMs)return{...out,status:"FUTURE_TIMESTAMP",freshness_status:"FUTURE"};
 if(observed>generated||cycle>generated)return{...out,status:"INVALID_TIME_ORDER"};
 if(new Set(f.input_hashes.map(x=>x.path)).size!==f.input_hashes.length)return{...out,status:"DUPLICATE_INPUT_PATH"};
 if(Date.parse(f.expires_at)<=nowMs)return{...out,status:"STALE",freshness_status:"STALE"};
 out.freshness_status="FRESH";
 if(f.run_status==="FAILED")return{...out,status:"RUN_FAILED"};
 if(f.feed_content_status==="INVALID")return{...out,status:"CONTENT_INVALID"};
 if(dotId==="dot-4"){
  const input=f.input_hashes.find(x=>x.path==="portfolio/holdings.json");
  if(!holdingsHash||!input||input.sha256!==holdingsHash)return{...out,status:"HOLDINGS_INPUT_MISMATCH"};
  const snapshot=Date.parse(holdingsGeneratedAt);
  if(!Number.isFinite(snapshot)||snapshot>generated||generated-snapshot>maxHoldingsAgeSeconds*1000||nowMs-snapshot>maxHoldingsAgeSeconds*1000)return{...out,status:"HOLDINGS_STALE"};
 }
 if(f.run_status==="PARTIAL")return{...out,status:"RUN_PARTIAL"};
 if(f.feed_content_status==="EMPTY")return{...out,status:"EMPTY"};
 return{...out,status:"FRESH"};
}

export function validateScorecard(s){
 const issues=[];
 if(!object(s))return{valid:false,errors:["SCORECARD_NOT_OBJECT"]};
 if(s.schema_version!=="1.0.0")issues.push("SCHEMA_VERSION_UNSUPPORTED");
 if(typeof s.run_id!=="string"||s.run_id.length<8)issues.push("RUN_ID_INVALID");
 for(const k of ["cycle_id","generated_at"])if(!validTime(s[k]))issues.push("TIMESTAMP_INVALID:"+k);
 if(validTime(s.cycle_id)&&validTime(s.generated_at)&&Date.parse(s.cycle_id)>Date.parse(s.generated_at))issues.push("INVALID_TIME_ORDER");
 if(!has(["SUCCESS","PARTIAL","FAILED"],s.status))issues.push("RUN_STATUS_INVALID");
 for(const k of ["coverage","self_report"])if(!object(s[k]))issues.push("OBJECT_REQUIRED:"+k);
 if(!Array.isArray(s.feed_checks))issues.push("FEED_CHECKS_NOT_ARRAY");
 else{
  const seen=new Set();
  for(const c of s.feed_checks){
   if(!object(c)||!DOTS.includes(c.dot_id)){issues.push("CHECK_DOT_ID_INVALID");continue;}
   if(seen.has(c.dot_id))issues.push("DUPLICATE_DOT_CHECK:"+c.dot_id);seen.add(c.dot_id);
   if(!has(["SUCCESS","PARTIAL","FAILED","MISSING","UNKNOWN"],c.run_status))issues.push("CHECK_RUN_STATUS_INVALID:"+c.dot_id);
   if(!has(["POPULATED","EMPTY","INVALID","MISSING","UNKNOWN"],c.feed_content_status))issues.push("CHECK_CONTENT_STATUS_INVALID:"+c.dot_id);
   if(!has(["VERIFIED","FAILED","NOT_ATTEMPTED","UNKNOWN"],c.publication_status))issues.push("CHECK_PUBLICATION_STATUS_INVALID:"+c.dot_id);
   if(c.issues!==undefined&&(!Array.isArray(c.issues)||c.issues.some(x=>typeof x!=="string")))issues.push("CHECK_ISSUES_INVALID:"+c.dot_id);
   if(c.publication_status==="VERIFIED"){
    for(const k of ["commit_sha","blob_sha"])if(!/^[a-f0-9]{40}$/.test(c[k]??""))issues.push("CHECK_PROOF_INVALID:"+c.dot_id+":"+k);
    if(!/^[a-f0-9]{64}$/.test(c.readback_sha256??""))issues.push("CHECK_PROOF_INVALID:"+c.dot_id+":readback_sha256");
    if(typeof c.run_id!=="string"||c.run_id.length<8||!validTime(c.cycle_id))issues.push("CHECK_IDENTITY_INVALID:"+c.dot_id);
   }
  }
 }
 return{valid:issues.length===0,errors:issues};
}
export function inspectScorecard({file,feeds=[],nowMs}){
 const base={status:"MISSING",verification_status:"NOT_VERIFIED",actionable:false,feed_checks:[],generated_at:null,issues:[]};
 if(!file)return base;
 let s;try{s=JSON.parse(file.content);}catch{return{...base,status:"INVALID_JSON"};}
 const v=validateScorecard(s);if(!v.valid)return{...base,status:"INVALID",issues:v.errors};
 const out={...base,status:"PRESENT",run_id:s.run_id,cycle_id:s.cycle_id,run_status:s.status,generated_at:s.generated_at,feed_checks:s.feed_checks};
 if(Date.parse(s.generated_at)>nowMs)return{...out,status:"FUTURE_TIMESTAMP"};
 const issues=[];
 for(const id of DOTS){
  const c=s.feed_checks.find(x=>x.dot_id===id),f=feeds.find(x=>x.dot_id===id);
  if(!c){issues.push("DOT_CHECK_MISSING:"+id);continue;}
  if(!f||!f.run_id){issues.push("CURRENT_FEED_NOT_AVAILABLE:"+id);continue;}
  if(c.run_id!==f.run_id||c.cycle_id!==f.cycle_id||s.cycle_id!==f.cycle_id)issues.push("CYCLE_OR_RUN_MISMATCH:"+id);
  if(c.run_status!==f.run_status||c.feed_content_status!==f.feed_content_status)issues.push("FEED_STATUS_MISMATCH:"+id);
  if(c.publication_status!=="VERIFIED")issues.push("PUBLICATION_NOT_VERIFIED:"+id);
  else if(c.blob_sha!==f.blob_sha||c.readback_sha256!==f.content_sha256)issues.push("READBACK_MISMATCH:"+id);
 }
 return{...out,status:s.status==="FAILED"?"RUN_FAILED":s.status==="PARTIAL"?"RUN_PARTIAL":issues.length?"INCONSISTENT":"PRESENT",issues,verification_status:issues.length?"MISMATCH":"CONTENT_MATCH_ONLY"};
}
