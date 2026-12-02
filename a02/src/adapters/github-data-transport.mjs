import {createHash} from "node:crypto";

export const CANONICAL_DATA_PATHS=Object.freeze([
  "catalog/candidates.json",
  "portfolio/holdings.json",
  "signals/dot-1.json",
  "signals/dot-2.json",
  "signals/dot-3.json",
  "signals/dot-4.json",
  "reports/dot-5-scorecard.json"
]);

// The local A02 collector/engine own only these files. Dot feeds and the
// Dot-5 scorecard are written by their respective Dot publishers.
export const LOCAL_WRITABLE_DATA_PATHS=Object.freeze([
  "catalog/candidates.json",
  "portfolio/holdings.json"
]);

const API_ROOT="https://api.github.com";
const API_VERSION="2022-11-28";
const DEFAULT_REPOSITORY="127027/Sniperbot-";
const DEFAULT_BRANCH="r32-data";

function encodeRepoPath(value){
  return value.split("/").map(encodeURIComponent).join("/");
}
function sha256(value){
  return createHash("sha256").update(value,"utf8").digest("hex");
}
function delay(ms){
  return new Promise(resolve=>setTimeout(resolve,ms));
}
function retryDelay(response,attempt){
  const header=response?.headers?.get?.("retry-after");
  if(header&&Number.isFinite(Number(header)))return Math.min(30000,Math.max(0,Number(header)*1000));
  const reset=Number(response?.headers?.get?.("x-ratelimit-reset"));
  if(Number.isFinite(reset)&&reset>0)return Math.min(30000,Math.max(0,reset*1000-Date.now()));
  return Math.min(4000,250*(2**attempt));
}
function apiError(status){
  const error=new Error("GITHUB_API_ERROR:"+status);
  error.code="GITHUB_API_ERROR";
  error.status=status;
  return error;
}

export class GitHubDataTransport{
  constructor({
    token=process.env.A02_GITHUB_TOKEN,
    repository=DEFAULT_REPOSITORY,
    branch=DEFAULT_BRANCH,
    fetchImpl=globalThis.fetch,
    sleep=delay,
    maxReadAttempts=3
  }={}){
    if(typeof token!=="string"||!token.trim())throw new Error("A02_GITHUB_TOKEN_NOT_CONFIGURED");
    if(typeof fetchImpl!=="function")throw new Error("FETCH_NOT_AVAILABLE");
    if(repository!==DEFAULT_REPOSITORY)throw new Error("REPOSITORY_NOT_ALLOWED");
    if(branch!==DEFAULT_BRANCH)throw new Error("DATA_BRANCH_NOT_ALLOWED");
    this.token=token;
    this.repository=repository;
    this.branch=branch;
    this.fetchImpl=fetchImpl;
    this.sleep=sleep;
    this.maxReadAttempts=Math.max(1,Math.min(5,maxReadAttempts));
  }

  #assertCanonicalPath(path){
    if(!CANONICAL_DATA_PATHS.includes(path)){
      const error=new Error("DATA_PATH_NOT_ALLOWLISTED");
      error.code="DATA_PATH_NOT_ALLOWLISTED";
      throw error;
    }
  }

  async #request(url,{method="GET",body}={}){
    const headers={
      "Accept":"application/vnd.github+json",
      "Authorization":"Bearer "+this.token,
      "X-GitHub-Api-Version":API_VERSION,
      "User-Agent":"sniperbot-a02-paper-only"
    };
    if(body!==undefined)headers["Content-Type"]="application/json";
    const attempts=method==="GET"?this.maxReadAttempts:1;
    let lastError;
    for(let attempt=0;attempt<attempts;attempt++){
      let response;
      try{
        response=await this.fetchImpl(url,{
          method,headers,
          ...(body===undefined?{}:{body:JSON.stringify(body)})
        });
      }catch{
        lastError=new Error("GITHUB_NETWORK_ERROR");
        if(attempt+1<attempts){await this.sleep(250*(2**attempt));continue;}
        throw lastError;
      }
      const primaryRateLimit=response.status===403&&response.headers?.get?.("x-ratelimit-remaining")==="0";
      if((response.status===429||primaryRateLimit||response.status>=500)&&attempt+1<attempts){
        await this.sleep(retryDelay(response,attempt));
        continue;
      }
      if(!response.ok){
        const error=apiError(response.status);
        let payload=null;try{payload=await response.json();}catch{}
        // Retain safe diagnostic metadata, not request contents or credentials.
        const clean=v=>typeof v==="string"?v.split(this.token).join("[REDACTED]").replace(/[\r\n\t]/g," ").slice(0,240):null;
        error.details={method,endpoint:new URL(url).pathname,request_bytes:body===undefined?0:Buffer.byteLength(JSON.stringify(body),"utf8"),
          github_message:clean(payload?.message),
          validation_errors:Array.isArray(payload?.errors)?payload.errors.slice(0,5).map(e=>({resource:clean(e?.resource),field:clean(e?.field),code:clean(e?.code),message:clean(e?.message)})):[]};
        throw error;
      }
      return response.json();
    }
    throw lastError??new Error("GITHUB_REQUEST_FAILED");
  }

  async getBranchHead(){
    const ref=await this.#request(
      API_ROOT+"/repos/"+this.repository+"/git/ref/heads/"+encodeURIComponent(this.branch)
    );
    if(typeof ref?.object?.sha!=="string")throw new Error("BRANCH_HEAD_MISSING");
    return ref.object.sha;
  }

  async readFile(path){
    this.#assertCanonicalPath(path);
    const url=API_ROOT+"/repos/"+this.repository+"/contents/"+encodeRepoPath(path)+"?ref="+encodeURIComponent(this.branch);
    let data;
    try{data=await this.#request(url);}
    catch(error){
      if(error.status===404)return null;
      throw error;
    }
    if(data?.type!=="file"||typeof data.sha!=="string"){
      const error=new Error("GITHUB_CONTENT_RESPONSE_INVALID");
      error.code="GITHUB_CONTENT_RESPONSE_INVALID";
      throw error;
    }

    // GitHub Contents API only returns inline Base64 content for small files.
    // For blobs above 1 MiB it can return encoding="none" and an empty
    // content field. Fetch the exact immutable blob SHA through the Git
    // Database API instead of treating a valid large file as malformed.
    let content;
    if(data.encoding==="base64"&&typeof data.content==="string"&&data.content.length>0){
      content=Buffer.from(data.content.replace(/\s/g,""),"base64").toString("utf8");
    }else if(data.encoding==="none"||data.content===""){
      const blob=await this.#request(
        API_ROOT+"/repos/"+this.repository+"/git/blobs/"+encodeURIComponent(data.sha)
      );
      if(blob?.sha!==data.sha||blob.encoding!=="base64"||typeof blob.content!=="string"||!blob.content.length){
        const error=new Error("GITHUB_BLOB_RESPONSE_INVALID");
        error.code="GITHUB_BLOB_RESPONSE_INVALID";
        throw error;
      }
      content=Buffer.from(blob.content.replace(/\s/g,""),"base64").toString("utf8");
    }else{
      const error=new Error("GITHUB_CONTENT_RESPONSE_INVALID");
      error.code="GITHUB_CONTENT_RESPONSE_INVALID";
      throw error;
    }
    return {path,content,blobSha:data.sha,contentSha256:sha256(content)};
  }

  async writeLocalFile(path,content,{message,expectedBlobSha}={}){
    this.#assertCanonicalPath(path);
    if(!LOCAL_WRITABLE_DATA_PATHS.includes(path)){
      const error=new Error("DATA_PATH_OWNED_BY_DOT");
      error.code="DATA_PATH_OWNED_BY_DOT";
      throw error;
    }
    if(typeof content!=="string")throw new TypeError("CONTENT_MUST_BE_STRING");
    if(typeof message!=="string"||!message.trim())throw new TypeError("COMMIT_MESSAGE_REQUIRED");

    const headBefore=await this.getBranchHead();
    const existing=await this.readFile(path);
    if(existing){
      if(typeof expectedBlobSha!=="string"||!expectedBlobSha)throw new Error("EXPECTED_BLOB_SHA_REQUIRED");
      if(existing.blobSha!==expectedBlobSha)throw new Error("BLOB_SHA_CONFLICT");
    }else if(expectedBlobSha){
      throw new Error("EXPECTED_FILE_MISSING");
    }

    const payload={
      message,
      content:Buffer.from(content,"utf8").toString("base64"),
      branch:this.branch
    };
    if(existing)payload.sha=existing.blobSha;

    // Writes are deliberately never retried automatically: an ambiguous
    // network outcome must be resolved by readback, not by duplicate commits.
    const result=await this.#request(
      API_ROOT+"/repos/"+this.repository+"/contents/"+encodeRepoPath(path),
      {method:"PUT",body:payload}
    );
    const commitSha=result?.commit?.sha;
    const blobSha=result?.content?.sha;
    if(typeof commitSha!=="string"||typeof blobSha!=="string")throw new Error("WRITE_RECEIPT_INVALID");

    const readback=await this.readFile(path);
    const expectedHash=sha256(content);
    if(!readback||readback.content!==content||readback.blobSha!==blobSha||readback.contentSha256!==expectedHash){
      const error=new Error("READBACK_VERIFICATION_FAILED");
      error.code="READBACK_VERIFICATION_FAILED";
      throw error;
    }
    const headAfter=await this.getBranchHead();
    return {
      path,headBefore,headAfter,commitSha,blobSha,
      contentSha256:expectedHash,
      readbackVerified:true
    };
  }
}
