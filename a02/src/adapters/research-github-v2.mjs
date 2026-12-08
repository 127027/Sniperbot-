// Staged V2 research transport, no canonical signal or portfolio writes.
import {createHash} from "node:crypto";
import {expandCatalogFile,CatalogBlobCache,parseCatalogManifest,readVerifiedCatalogFile} from "./catalog-shards.mjs";
import {ROLES,jobPathV2,parseEventV2,validateResearchJobV2} from "../contracts/research-v2.mjs";
import {jobPathV3,parseEventV3,validateResearchJobV3} from "../contracts/research-v3.mjs";
import {coinReviewPath,parseCoinReviewCommand,validateCoinReviewJob} from "../contracts/coin-review-v1.mjs";
const ROOT="https://api.github.com/repos/127027/Sniperbot-";
const SHA=/^[a-f0-9]{40}$/;
const branch="r32-data";
const owner="127027";
export function gitBlobSha(text){
 const bytes=Buffer.from(text,"utf8");
 return createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
}
function error(code,status){return Object.assign(new Error(code),{code,status});}
function sha(x){if(typeof x!=="string"||!SHA.test(x))throw error("GIT_SHA_INVALID");return x;}
function decode(data,expected){
 if(data?.encoding!=="base64"||typeof data.content!=="string")throw error("GIT_CONTENT_ENCODING_INVALID");
 const b64=data.content.replace(/\s/g,"");
 // Avoid a repeated-group regex over multi-megabyte Git blobs: V8 can
 // exhaust its RegExp stack. Decode and require canonical round-trip bytes
 // instead (also rejects invalid characters, padding and ignored suffixes).
 const bytes=Buffer.from(b64,"base64");
 if(bytes.toString("base64")!==b64)throw error("GIT_BASE64_INVALID");
 const text=bytes.toString("utf8");
 if(!Buffer.from(text,"utf8").equals(bytes)||gitBlobSha(text)!==expected)throw error("GIT_BLOB_HASH_MISMATCH");
 return text;
}
export class ResearchGitHubTransportV2{
 constructor({token=process.env.A02_GITHUB_TOKEN,fetchImpl=globalThis.fetch,role,prNumber,dispatchMode="WORK",catalogCacheDir=null,protocol="V2"}={}){
  if(typeof token!=="string"||!token.trim())throw error("A02_GITHUB_TOKEN_NOT_CONFIGURED");
  if(typeof fetchImpl!=="function")throw error("FETCH_NOT_AVAILABLE");
  if(!ROLES.includes(role)||!Number.isSafeInteger(prNumber)||prNumber<1)throw error("V2_CHANNEL_REQUIRED");
  if(!["WORK","POLL"].includes(dispatchMode))throw error("DISPATCH_MODE_INVALID");
  if(!["V2","V3","COIN_REVIEW_V1"].includes(protocol)||protocol!=="V2"&&dispatchMode!=="POLL")throw error("RESEARCH_PROTOCOL_INVALID");
  this.protocol=protocol;
  [this.jobPath,this.parseEvent,this.validateJob]=protocol==="COIN_REVIEW_V1"?[coinReviewPath,parseCoinReviewCommand,validateCoinReviewJob]:protocol==="V3"?[jobPathV3,parseEventV3,validateResearchJobV3]:[jobPathV2,parseEventV2,validateResearchJobV2];
  this.dispatchMode=dispatchMode;this.role=role;this.prNumber=prNumber;this.token=token.trim();this.fetchImpl=fetchImpl;this.catalogCache=new CatalogBlobCache(catalogCacheDir);
 }
 async #api(url,{method="GET",body}={}){
  let r;
  try{r=await this.fetchImpl(url,{method,headers:{Authorization:"Bearer "+this.token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"sniperbot-a02-v2-research",...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000),redirect:"error"});}
  catch{throw error("GITHUB_NETWORK_OR_TIMEOUT");}
  if(!r.ok)throw error("GITHUB_HTTP_"+r.status,r.status);
  try{return await r.json();}catch{throw error("GITHUB_RESPONSE_INVALID");}
 }
 async assertReady(){
  const user=await this.#api("https://api.github.com/user");
  if(user?.login!==owner||user?.type!=="User")throw error("GITHUB_ACTOR_MISMATCH");
  const pr=await this.#api(ROOT+"/pulls/"+this.prNumber);
  if(pr?.number!==this.prNumber||pr.state!=="open"||pr.base?.repo?.full_name!=="127027/Sniperbot-")throw error("PILOT_PR_NOT_READY");
 }
 async head(){return sha((await this.#api(ROOT+"/git/ref/heads/"+branch))?.object?.sha);}
 async #read(path,commit){
  sha(commit);
  let d;
  try{d=await this.#api(ROOT+"/contents/"+path+"?ref="+commit);}catch(e){if(e.status===404)return null;throw e;}
  if(d?.type!=="file"||d.path!==path)throw error("GIT_CONTENT_PATH_INVALID");
  const blob=sha(d.sha);
  if(d.encoding==="none"||d.content===""){
   const raw=await this.#api(ROOT+"/git/blobs/"+blob);
   if(raw?.sha!==blob)throw error("GIT_BLOB_RECEIPT_INVALID");
   d=raw;
  }
  return {path,commit,blob,content:decode(d,blob)};
 }
 async catalog(){
  const head=await this.head(),file=await this.#read("catalog/candidates.json",head);
  if(!file)throw error("CATALOG_MISSING");
  return expandCatalogFile(file,{cache:this.catalogCache,load:async p=>{const raw=await this.#api(ROOT+"/git/blobs/"+p.blob);if(raw?.sha!==p.blob)throw error("GIT_BLOB_RECEIPT_INVALID");return decode(raw,p.blob);}});
 }
 async holdings(commit){
  const file=await this.#read("portfolio/holdings.json",commit);
  if(!file)throw error("HOLDINGS_MISSING");
  return file;
 }
 async verifyCatalogReference(ref){
  if(!ref||!Number.isSafeInteger(ref.total_candidates)||ref.total_candidates<0)throw error("CATALOG_REFERENCE_INVALID");
  await this.assertAncestor(ref.commit);
  const f=await this.#read("catalog/candidates.json",ref.commit);
  if(!f||f.blob!==ref.blob)throw error("CATALOG_REFERENCE_MISMATCH");
  const m=parseCatalogManifest(f.content);
  const count=m?m.total_candidates:readVerifiedCatalogFile(f).candidates.length;
  if(count!==ref.total_candidates)throw error("CATALOG_REFERENCE_COUNT_MISMATCH");
  return {commit:f.commit,blob:f.blob,total_candidates:count};
 }
 async publishRequest(runId,content){
  const path=this.jobPath(this.role,runId),blob=gitBlobSha(content);
  let q;try{q=JSON.parse(content);}catch{throw error("REQUEST_JSON_INVALID");}
  if(!this.validateJob(q).valid||q.dot_id!==this.role||q.run_id!==runId||(q.dispatch_mode??"WORK")!==this.dispatchMode)throw error("V2_REQUEST_INVALID");
  let head=await this.head(),existing=await this.#read(path,head);
  if(existing){if(existing.blob!==blob||existing.content!==content)throw error("REQUEST_CONFLICT");return existing;}
  // Creation only, never send a replacement SHA. Recover ambiguous writes
  // by reading the current immutable head, never by blind overwrite.
  try{
   const r=await this.#api(ROOT+"/contents/"+path,{method:"PUT",body:{message:"A02 PAPER_ONLY "+this.protocol+" research job "+runId,content:Buffer.from(content,"utf8").toString("base64"),branch}});
   head=sha(r?.commit?.sha);
   if(r?.content?.sha!==blob)throw error("REQUEST_RECEIPT_MISMATCH");
  }catch(e){
   head=await this.head();existing=await this.#read(path,head);
   if(!existing)throw e;
   if(existing.content!==content||existing.blob!==blob)throw error("REQUEST_CONFLICT");
   return existing;
  }
  existing=await this.#read(path,head);
  if(!existing||existing.content!==content||existing.blob!==blob)throw error("REQUEST_READBACK_FAILED");
  return existing;
 }
 async assertAncestor(commit,head=undefined){
  sha(commit);head=head??await this.head();sha(head);if(commit===head)return;
  const cmp=await this.#api(ROOT+"/compare/"+commit+"..."+head+"?per_page=1");
  if(cmp?.status!=="ahead"||cmp?.merge_base_commit?.sha!==commit)throw error("COMMIT_NOT_DATA_ANCESTOR");
 }
 async readReference(ref,kind){
  if(!ref||!ROLES.includes(ref.dot_id)||ref.path!==this.jobPath(ref.dot_id,ref.run_id,kind))throw error("REFERENCE_PATH_INVALID");
  const head=await this.head();await this.assertAncestor(ref.commit,head);
  const f=await this.#read(ref.path,ref.commit),current=await this.#read(ref.path,head);
  if(!f||!current||f.blob!==ref.blob||current.blob!==ref.blob||f.content!==current.content)throw error("REFERENCE_READBACK_FAILED");
  return f;
 }
 async verifyRequest(runId,commit,blob,content){
  await this.assertAncestor(commit);
  const f=await this.#read(this.jobPath(this.role,runId),commit);
  if(!f||f.blob!==blob||f.content!==content)throw error("REQUEST_READBACK_FAILED");
  // Require the pinned request also to remain present on the data branch.
  const current=await this.#read(this.jobPath(this.role,runId),await this.head());
  if(!current||current.blob!==blob||current.content!==content)throw error("REQUEST_BRANCH_MISMATCH");
  return f;
 }
 #commandOK(body){const p=this.parseEvent(body);return p?.dot_id===this.role&&(p.dispatch_mode??"WORK")===this.dispatchMode;}
 #validComment(c,body){
  return Number.isSafeInteger(c?.id)&&c.id>0&&c.body===body&&c.user?.login===owner&&c.user?.type==="User"&&c.issue_url===ROOT+"/issues/"+this.prNumber&&typeof c.created_at==="string"&&c.created_at===c.updated_at;
 }
 async findComment(body){
  if(!this.#commandOK(body))throw error("EVENT_COMMAND_INVALID");
  const found=[];
  // Bounded scan. If the PR outgrows this limit, fail closed, not repost.
  for(let page=1;page<=10;page++){
   const rows=await this.#api(ROOT+"/issues/"+this.prNumber+"/comments?per_page=100&page="+page);
   if(!Array.isArray(rows))throw error("COMMENT_LIST_INVALID");
   for(const c of rows)if(c?.body===body){if(!this.#validComment(c,body))throw error("COMMENT_IDENTITY_CONFLICT");found.push(c);}
   if(rows.length<100){
    if(found.length>1)throw error("DUPLICATE_EVENT_COMMENTS");
    return found[0]??null;
   }
  }
  throw error("COMMENT_SCAN_LIMIT");
 }
 async verifyComment(id,body){
  if(!Number.isSafeInteger(id)||id<1||!this.#commandOK(body))throw error("EVENT_RECEIPT_INVALID");
  const c=await this.#api(ROOT+"/issues/comments/"+id);
  if(c?.id!==id||!this.#validComment(c,body))throw error("EVENT_RECEIPT_INVALID");
  return c;
 }
 async postComment(body){
  if(!this.#commandOK(body))throw error("EVENT_COMMAND_INVALID");
  const c=await this.#api(ROOT+"/issues/"+this.prNumber+"/comments",{method:"POST",body:{body}});
  if(!this.#validComment(c,body))throw error("EVENT_RECEIPT_INVALID");
  return this.verifyComment(c.id,body);
 }
 async result(runId){
  return this.#read(this.jobPath(this.role,runId,"result"),await this.head());
 }
}
