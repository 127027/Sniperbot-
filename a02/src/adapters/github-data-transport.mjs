import {createHash} from "node:crypto";
import {CATALOG_PATH,partitionCatalog,parseCatalogManifest,expandCatalogFile,changedCatalogParts,CatalogBlobCache,catalogBlob,verifyCatalogPart} from "./catalog-shards.mjs";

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
    maxReadAttempts=3,
    catalogCacheDir=null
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
    this.catalogCache=new CatalogBlobCache(catalogCacheDir);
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
          method,headers,signal:AbortSignal.timeout(60000),redirect:"error",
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

  async #readRaw(path,ref=this.branch){
    const url=API_ROOT+"/repos/"+this.repository+"/contents/"+encodeRepoPath(path)+"?ref="+encodeURIComponent(ref);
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

  async readFile(path){
    this.#assertCanonicalPath(path);
    const file=await this.#readRaw(path);
    if(!file||path!==CATALOG_PATH)return file;
    return expandCatalogFile(file,{cache:this.catalogCache,load:async part=>{
      const raw=await this.#request(API_ROOT+"/repos/"+this.repository+"/git/blobs/"+part.blob);
      if(raw?.sha!==part.blob||raw.encoding!=="base64"||typeof raw.content!=="string")throw Error("CATALOG_BLOB_RESPONSE_INVALID");
      return Buffer.from(raw.content.replace(/\s/g,""),"base64").toString("utf8");
    }});
  }

  // One non-force ref update publishes every changed shard and the manifest.
  // A concurrent Dot commit causes a conflict, not an overwrite; the next
  // collector pass can retry from the latest head using its durable snapshot.
  async writeCatalog(content,{message,expectedBlobSha}={}){
    if(typeof content!=="string"||typeof message!=="string"||!message.trim())throw Error("CATALOG_WRITE_INVALID");
    const plan=partitionCatalog(JSON.parse(content)),root=API_ROOT+"/repos/"+this.repository;
    const headBefore=await this.getBranchHead();
    const existing=await this.#readRaw(CATALOG_PATH,headBefore);
    if(!existing||existing.blobSha!==expectedBlobSha)throw Error("BLOB_SHA_CONFLICT");
    const previous=parseCatalogManifest(existing.content);
    const changed=changedCatalogParts(previous,plan);
    const manifestBlob=catalogBlob(plan.manifestContent);
    if(existing.blobSha===manifestBlob)return{path:CATALOG_PATH,headBefore,headAfter:headBefore,commitSha:headBefore,blobSha:manifestBlob,contentSha256:sha256(plan.manifestContent),readbackVerified:true,format:plan.manifest.format,changed_shards:0,total_shards:plan.parts.length,uploaded_bytes:0};
    const parent=await this.#request(root+"/git/commits/"+headBefore);
    let tree=parent?.tree?.sha;
    if(!/^[a-f0-9]{40}$/.test(tree??""))throw Error("CATALOG_BASE_TREE_INVALID");
    const entries=[...changed.map(p=>({path:p.path,mode:"100644",type:"blob",content:p.content})),{path:CATALOG_PATH,mode:"100644",type:"blob",content:plan.manifestContent}];
    // Tree requests stay well below the observed 42 MB content API failure.
    let batch=[],bytes=0;
    const flush=async()=>{if(!batch.length)return;const r=await this.#request(root+"/git/trees",{method:"POST",body:{base_tree:tree,tree:batch}});if(!/^[a-f0-9]{40}$/.test(r?.sha??""))throw Error("CATALOG_TREE_RECEIPT_INVALID");tree=r.sha;batch=[];bytes=0;};
    for(const entry of entries){const size=Buffer.byteLength(JSON.stringify(entry));if(size>3*1024*1024)throw Error("CATALOG_TREE_ENTRY_TOO_LARGE");if(bytes+size>3*1024*1024)await flush();batch.push(entry);bytes+=size;}
    await flush();
    const commit=await this.#request(root+"/git/commits",{method:"POST",body:{message,tree,parents:[headBefore]}});
    const commitSha=commit?.sha;
    if(!/^[a-f0-9]{40}$/.test(commitSha??""))throw Error("CATALOG_COMMIT_RECEIPT_INVALID");
    // Verify exact manifest and every changed blob in the staged commit
    // before making it visible to the other processes.
    const staged=await this.#readRaw(CATALOG_PATH,commitSha);
    if(staged?.blobSha!==manifestBlob||staged.content!==plan.manifestContent)throw Error("CATALOG_MANIFEST_READBACK_FAILED");
    for(let i=0;i<changed.length;i+=6)await Promise.all(changed.slice(i,i+6).map(async p=>{
      const file=await this.#readRaw(p.path,commitSha);
      if(file?.blobSha!==p.blob)throw Error("CATALOG_SHARD_READBACK_FAILED");
      verifyCatalogPart(p,file.content);
      await this.catalogCache.get(p,async()=>file.content);
    }));
    try{await this.#request(root+"/git/refs/heads/"+this.branch,{method:"PATCH",body:{sha:commitSha,force:false}});}
    catch(error){
      const observed=await this.#readRaw(CATALOG_PATH);
      if(observed?.blobSha!==manifestBlob||observed.content!==plan.manifestContent)throw error;
    }
    const headAfter=await this.getBranchHead(),live=await this.#readRaw(CATALOG_PATH,headAfter);
    if(live?.blobSha!==manifestBlob||live.content!==plan.manifestContent)throw Error("CATALOG_PUBLICATION_READBACK_FAILED");
    return {path:CATALOG_PATH,headBefore,headAfter,commitSha,blobSha:manifestBlob,contentSha256:sha256(plan.manifestContent),readbackVerified:true,format:plan.manifest.format,changed_shards:changed.length,total_shards:plan.parts.length,uploaded_bytes:Buffer.byteLength(plan.manifestContent)+changed.reduce((n,p)=>n+p.bytes,0)};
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
