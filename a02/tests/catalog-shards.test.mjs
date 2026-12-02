import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {partitionCatalog,expandCatalogFile,readVerifiedCatalogFile,changedCatalogParts,catalogBlob,MAX_PART_BYTES,FORMAT} from "../src/adapters/catalog-shards.mjs";
import {GitHubDataTransport} from "../src/adapters/github-data-transport.mjs";
const time="2026-12-02T14:00:00.000Z";
const catalog=(n=3,size=20)=>({schema_version:"1.0.0",mode:"PAPER_ONLY",generated_at:time,candidates:Array.from({length:n},(_,i)=>({asset_id:"solana:mainnet-beta:Mint"+i,chain_id:"solana:mainnet-beta",contract_address:"Mint"+i,history_fixture:"x".repeat(size)}))});
const flat=c=>JSON.stringify({...c,candidates:[...c.candidates].sort((a,b)=>a.asset_id.localeCompare(b.asset_id))})+"\n";
const response=(status,payload)=>({status,ok:status>=200&&status<300,headers:{get:()=>null},json:async()=>payload});
const hash=x=>createHash("sha1").update(x).digest("hex");
test("42 MB catalog round-trips with exact immutable manifest and all assets",async()=>{
 const original=catalog(6066,7000),plan=partitionCatalog(original);
 assert.ok(Buffer.byteLength(JSON.stringify(original))>42597668);
 assert.ok(plan.parts.length>1);assert.ok(plan.parts.every(p=>p.bytes<=MAX_PART_BYTES));
 assert.equal(plan.manifest.total_candidates,6066);
 const blobs=new Map(plan.parts.map(p=>[p.blob,p.content]));
 const file=await expandCatalogFile({commit:"a".repeat(40),blob:catalogBlob(plan.manifestContent),content:plan.manifestContent},{load:async p=>blobs.get(p.blob)});
 assert.equal(file.content,flat(original));
 assert.equal(readVerifiedCatalogFile(file).candidates.length,6066);
 const modified=structuredClone(original);modified.generated_at="2026-12-02T14:01:00.000Z";modified.candidates[100].history_fixture="changed";
 const next=partitionCatalog(modified);assert.equal(changedCatalogParts(plan.manifest,next).length,1);
});
test("manifest and shard integrity failures fail closed",async()=>{
 const p=partitionCatalog(catalog()),blob=catalogBlob(p.manifestContent);
 await assert.rejects(expandCatalogFile({blob,content:p.manifestContent},{load:async()=>"corrupt"}),/CATALOG_SHARD_HASH_MISMATCH/);
 const file=await expandCatalogFile({blob,content:p.manifestContent},{load:async part=>p.parts.find(x=>x.blob===part.blob).content});
 const changed=JSON.parse(file.content);changed.candidates[0].contract_address="Tampered";
 assert.throws(()=>readVerifiedCatalogFile({...file,content:JSON.stringify(changed)}),/CATALOG_ASSEMBLY_MISMATCH/);
});
function server(initial){
 const commits=new Map(),trees=new Map(),blobs=new Map();
 let head=hash("initial"),seq=0,conflict=false;
 const tree0=hash("tree0"),root="catalog/candidates.json";
 const putBlob=content=>{const sha=catalogBlob(content);blobs.set(sha,content);return sha;};
 trees.set(tree0,new Map([[root,putBlob(flat(initial))],["portfolio/holdings.json",putBlob('{"positions":[]}')]]));
 commits.set(head,{tree:tree0,parents:[]});
 const log=[];
 async function fetchImpl(url,opt={}){
  const u=new URL(url),p=u.pathname.split("/repos/127027/Sniperbot-")[1],method=opt.method??"GET",body=opt.body?JSON.parse(opt.body):null;
  log.push({p,method,body});
  if(p==="/git/ref/heads/r32-data")return response(200,{object:{sha:head}});
  if(p.startsWith("/contents/")){
   const ref=u.searchParams.get("ref"),c=commits.get(ref==="r32-data"?head:ref),file=p.slice(10),sha=trees.get(c?.tree)?.get(file);
   return sha?response(200,{type:"file",path:file,sha,encoding:"base64",content:Buffer.from(blobs.get(sha)).toString("base64")}):response(404,{message:"Not found"});
  }
  if(p.startsWith("/git/blobs/")){const sha=p.split("/").at(-1);return response(200,{sha,encoding:"base64",content:Buffer.from(blobs.get(sha)).toString("base64")});}
  if(p.startsWith("/git/commits/")){const c=commits.get(p.split("/").at(-1));return response(200,{tree:{sha:c.tree}});}
  if(p==="/git/trees"&&method==="POST"){assert.ok(Buffer.byteLength(opt.body)<3.1*1024*1024);const t=new Map(trees.get(body.base_tree));for(const e of body.tree)t.set(e.path,putBlob(e.content));const sha=hash("tree"+ ++seq);trees.set(sha,t);return response(201,{sha});}
  if(p==="/git/commits"&&method==="POST"){const sha=hash("commit"+ ++seq);commits.set(sha,{tree:body.tree,parents:body.parents});return response(201,{sha});}
  if(p==="/git/refs/heads/r32-data"&&method==="PATCH"){assert.equal(body.force,false);if(conflict||commits.get(body.sha).parents[0]!==head)return response(422,{message:"non-fast-forward"});head=body.sha;return response(200,{object:{sha:head}});}
  throw Error("Unexpected "+method+" "+p);
 }
 return {fetchImpl,log,head:()=>head,failRef:()=>{conflict=true;},files:()=>trees.get(commits.get(head).tree)};
}
test("atomic Git publication migrates legacy, preserves other files, writes only changed shards",async()=>{
 const original=catalog(100),s=server(original),tr=new GitHubDataTransport({token:"fixture",fetchImpl:s.fetchImpl});
 const old=await tr.readFile("catalog/candidates.json"),holding=s.files().get("portfolio/holdings.json");
 const first=await tr.writeCatalog(flat(original),{message:"migration",expectedBlobSha:old.blobSha});
 assert.equal(first.readbackVerified,true);assert.equal(first.changed_shards,first.total_shards);
 assert.equal(s.files().get("portfolio/holdings.json"),holding);
 const file=await tr.readFile("catalog/candidates.json");assert.equal(file.content,flat(original));assert.equal(file.blobSha,first.blobSha);assert.equal(JSON.parse(file.manifestContent).format,FORMAT);
 const next=structuredClone(original);next.generated_at="2026-12-02T14:05:00.000Z";next.candidates[5].history_fixture="changed";
 const receipt=await tr.writeCatalog(flat(next),{message:"incremental",expectedBlobSha:file.blobSha});assert.equal(receipt.changed_shards,1);assert.ok(receipt.uploaded_bytes<first.uploaded_bytes);
 assert.equal((await tr.readFile("catalog/candidates.json")).content,flat(next));
 const before=s.head();s.failRef();next.candidates[7].history_fixture="conflict";
 await assert.rejects(tr.writeCatalog(flat(next),{message:"conflict",expectedBlobSha:receipt.blobSha}),/GITHUB_API_ERROR:422/);assert.equal(s.head(),before);
 assert.equal(s.files().get("portfolio/holdings.json"),holding);
});
