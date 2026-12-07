import {createHash} from "node:crypto";
import {CATALOG_PATH,CATALOG_SHARDS_DIRECTORY,partitionCatalog,parseCatalogManifest,expandCatalogFile,changedCatalogParts,CatalogBlobCache,catalogBlob} from "./catalog-shards.mjs";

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
const GIT_SHA=/^[0-9a-f]{40}$/;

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

  async #catalogBaseTree(root,commitSha){
    if(!GIT_SHA.test(commitSha))throw Error("CATALOG_BASE_COMMIT_INVALID");
    const parent=await this.#request(root+"/git/commits/"+commitSha);
    if(parent?.sha!==commitSha||!GIT_SHA.test(parent.tree?.sha??""))throw Error("CATALOG_BASE_TREE_INVALID");
    return parent.tree.sha;
  }

  async #treeEntries(root,treeSha){
    const snapshot=await this.#request(root+"/git/trees/"+treeSha);
    if(snapshot?.sha!==treeSha||snapshot.truncated!==false||!Array.isArray(snapshot.tree))throw Error("CATALOG_ROOT_TREE_INVALID");
    return snapshot.tree;
  }

  async #directoryTree(root,treeSha,name){
    const entries=(await this.#treeEntries(root,treeSha)).filter(entry=>entry?.path===name);
    const entry=entries[0];
    if(entries.length!==1||entry.type!=="tree"||entry.mode!=="040000"||!GIT_SHA.test(entry.sha??""))throw Error("CATALOG_SUBTREE_INVALID");
    return entry.sha;
  }

  async #stageCatalog(root,{parent,tree,entries,message,manifestContent,manifestBlob,parts,changed}){
    // Tree requests stay well below the observed 42 MB content API failure.
    let batch=[],bytes=0;
    const flush=async()=>{if(!batch.length)return;const r=await this.#request(root+"/git/trees",{method:"POST",body:{base_tree:tree,tree:batch}});if(!GIT_SHA.test(r?.sha??""))throw Error("CATALOG_TREE_RECEIPT_INVALID");tree=r.sha;batch=[];bytes=0;};
    for(const entry of entries){const size=Buffer.byteLength(JSON.stringify(entry));if(size>3*1024*1024)throw Error("CATALOG_TREE_ENTRY_TOO_LARGE");if(bytes+size>3*1024*1024)await flush();batch.push(entry);bytes+=size;}
    await flush();
    const commit=await this.#request(root+"/git/commits",{method:"POST",body:{message,tree,parents:[parent]}});
    const commitSha=commit?.sha;
    if(!GIT_SHA.test(commitSha??""))throw Error("CATALOG_COMMIT_RECEIPT_INVALID");
    // Verify the exact manifest before exposing the new commit to readers.
    const staged=await this.#readRaw(CATALOG_PATH,commitSha);
    if(staged?.blobSha!==manifestBlob||staged.content!==manifestContent)throw Error("CATALOG_MANIFEST_READBACK_FAILED");

    // The pinned Git tree binds each shard path to its content hash. Compare
    // to the hashes of our exact local bytes without downloading each shard.
    if(parts.length){
      const stagedTree=await this.#catalogBaseTree(root,commitSha);
      if(stagedTree!==tree)throw Error("CATALOG_COMMIT_TREE_MISMATCH");
      const catalogTree=await this.#directoryTree(root,stagedTree,"catalog");
      const shardsTree=await this.#directoryTree(root,catalogTree,CATALOG_SHARDS_DIRECTORY);
      const treeEntries=await this.#treeEntries(root,shardsTree);
      const byName=new Map(treeEntries.map(entry=>[entry?.path,entry]));
      if(byName.size!==treeEntries.length)throw Error("CATALOG_SHARD_READBACK_FAILED");
      for(const part of parts){
        const entry=byName.get(part.prefix+".json");
        if(entry?.type!=="blob"||entry.mode!=="100644"||entry.sha!==part.blob||entry.size!==part.bytes)throw Error("CATALOG_SHARD_READBACK_FAILED");
      }
    }
    for(let i=0;i<changed.length;i+=6)await Promise.all(changed.slice(i,i+6).map(async p=>{
      await this.catalogCache.get(p,async()=>p.content);
    }));
    return commitSha;
  }

  // A non-force ref update publishes every changed shard and the manifest.
  // A known ref conflict can be retried once on an advanced head only when
  // the complete catalog subtree, including all shard paths, stayed unchanged.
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
    const baseTree=await this.#catalogBaseTree(root,headBefore);
    const files=[...changed,{path:CATALOG_PATH,content:plan.manifestContent,blob:manifestBlob}];
    const stage=(parent,tree,entries)=>this.#stageCatalog(root,{
      parent,tree,entries:entries.map(entry=>({mode:"100644",type:"blob",...entry})),message,manifestContent:plan.manifestContent,manifestBlob,parts:plan.parts,changed
    });
    const updateRef=sha=>this.#request(root+"/git/refs/heads/"+this.branch,{method:"PATCH",body:{sha,force:false}});
    const matches=file=>file?.blobSha===manifestBlob&&file.content===plan.manifestContent;
    let commitSha=await stage(headBefore,baseTree,files.map(({path,content})=>({path,content})));
    let rebased=false;
    try{await updateRef(commitSha);}
    catch(error){
      const currentHead=await this.getBranchHead();
      const observed=await this.#readRaw(CATALOG_PATH,currentHead);
      if(!matches(observed)){
        const conflict=error.status===422&&/^(?:Update is not a fast forward|non-fast-forward)\.?$/i.test(error.details?.github_message??"");
        if(!conflict||currentHead===headBefore||observed?.blobSha!==existing.blobSha||observed.content!==existing.content)throw error;
        const nextTree=await this.#catalogBaseTree(root,currentHead);
        const [beforeCatalog,liveCatalog]=await Promise.all([this.#directoryTree(root,baseTree,"catalog"),this.#directoryTree(root,nextTree,"catalog")]);
        if(beforeCatalog!==liveCatalog)throw error;
        const ancestry=await this.#request(root+"/compare/"+headBefore+"..."+currentHead+"?per_page=1");
        if(ancestry?.status!=="ahead"||ancestry.merge_base_commit?.sha!==headBefore)throw error;
        commitSha=await stage(currentHead,nextTree,files.map(({path,blob})=>({path,sha:blob})));
        rebased=true;
        try{await updateRef(commitSha);}
        catch(retryError){if(!matches(await this.#readRaw(CATALOG_PATH)))throw retryError;}
      }
    }
    let headAfter=await this.getBranchHead(),live=await this.#readRaw(CATALOG_PATH,headAfter);
    // The branch read can still expose the previous catalog immediately after
    // an acknowledged update. Confirm its replacement using only pinned reads.
    for(const waitMs of [500,1500]){
      if(matches(live)||live&&(live.blobSha!==existing.blobSha||live.content!==existing.content))break;
      await this.sleep(waitMs);
      headAfter=await this.getBranchHead();
      live=await this.#readRaw(CATALOG_PATH,headAfter);
    }
    if(!matches(live))throw Error("CATALOG_PUBLICATION_READBACK_FAILED");
    return {path:CATALOG_PATH,headBefore,headAfter,commitSha,blobSha:manifestBlob,contentSha256:sha256(plan.manifestContent),readbackVerified:true,format:plan.manifest.format,changed_shards:changed.length,total_shards:plan.parts.length,uploaded_bytes:Buffer.byteLength(plan.manifestContent)+changed.reduce((n,p)=>n+p.bytes,0),...(rebased?{rebased_after_ref_conflict:true}:{})};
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
