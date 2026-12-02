// Narrow GitHub transport for the Dot-1 PAPER_ONLY pilot. No signal writes.
import {createHash} from "node:crypto";
import {expandCatalogFile,CatalogBlobCache} from "./catalog-shards.mjs";
import {requestPath,resultPath,parseEventCommand} from "../contracts/dot1-job.mjs";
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
export class Dot1GitHubTransport{
 constructor({token=process.env.A02_GITHUB_TOKEN,fetchImpl=globalThis.fetch,catalogCacheDir=null}={}){
  if(typeof token!=="string"||!token.trim())throw error("A02_GITHUB_TOKEN_NOT_CONFIGURED");
  if(typeof fetchImpl!=="function")throw error("FETCH_NOT_AVAILABLE");
  this.token=token.trim();this.fetchImpl=fetchImpl;this.catalogCache=new CatalogBlobCache(catalogCacheDir);
 }
 async #api(url,{method="GET",body}={}){
  let r;
  try{r=await this.fetchImpl(url,{method,headers:{Authorization:"Bearer "+this.token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"sniperbot-a02-dot1-pilot",...(body===undefined?{}:{"Content-Type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(20000),redirect:"error"});}
  catch{throw error("GITHUB_NETWORK_OR_TIMEOUT");}
  if(!r.ok)throw error("GITHUB_HTTP_"+r.status,r.status);
  try{return await r.json();}catch{throw error("GITHUB_RESPONSE_INVALID");}
 }
 async assertReady(){
  const user=await this.#api("https://api.github.com/user");
  if(user?.login!==owner||user?.type!=="User")throw error("GITHUB_ACTOR_MISMATCH");
  const pr=await this.#api(ROOT+"/pulls/104");
  if(pr?.number!==104||pr.state!=="open"||pr.base?.repo?.full_name!=="127027/Sniperbot-")throw error("PILOT_PR_NOT_READY");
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
 async publishRequest(runId,content){
  const path=requestPath(runId),blob=gitBlobSha(content);
  let head=await this.head(),existing=await this.#read(path,head);
  if(existing){if(existing.blob!==blob||existing.content!==content)throw error("REQUEST_CONFLICT");return existing;}
  // Creation only, never send a replacement SHA. Recover ambiguous writes
  // by reading the current immutable head, never by blind overwrite.
  try{
   const r=await this.#api(ROOT+"/contents/"+path,{method:"PUT",body:{message:"A02 PAPER_ONLY Dot 1 job "+runId,content:Buffer.from(content,"utf8").toString("base64"),branch}});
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
 async verifyRequest(runId,commit,blob,content){
  const f=await this.#read(requestPath(runId),commit);
  if(!f||f.blob!==blob||f.content!==content)throw error("REQUEST_READBACK_FAILED");
  // Require the pinned request also to remain present on the data branch.
  const current=await this.#read(requestPath(runId),await this.head());
  if(!current||current.blob!==blob||current.content!==content)throw error("REQUEST_BRANCH_MISMATCH");
  return f;
 }
 #validComment(c,body){
  return Number.isSafeInteger(c?.id)&&c.id>0&&c.body===body&&c.user?.login===owner&&c.user?.type==="User"&&c.issue_url===ROOT+"/issues/104"&&typeof c.created_at==="string"&&c.created_at===c.updated_at;
 }
 async findComment(body){
  if(!parseEventCommand(body))throw error("EVENT_COMMAND_INVALID");
  const found=[];
  // Bounded scan. If the PR outgrows this limit, fail closed, not repost.
  for(let page=1;page<=10;page++){
   const rows=await this.#api(ROOT+"/issues/104/comments?per_page=100&page="+page);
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
  if(!Number.isSafeInteger(id)||id<1||!parseEventCommand(body))throw error("EVENT_RECEIPT_INVALID");
  const c=await this.#api(ROOT+"/issues/comments/"+id);
  if(c?.id!==id||!this.#validComment(c,body))throw error("EVENT_RECEIPT_INVALID");
  return c;
 }
 async postComment(body){
  if(!parseEventCommand(body))throw error("EVENT_COMMAND_INVALID");
  const c=await this.#api(ROOT+"/issues/104/comments",{method:"POST",body:{body}});
  if(!this.#validComment(c,body))throw error("EVENT_RECEIPT_INVALID");
  return this.verifyComment(c.id,body);
 }
 async result(runId){
  return this.#read(resultPath(runId),await this.head());
 }
}
