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
 const commits=new Map(),trees=new Map(),blobs=new Map(),subtrees=new Map();
 let head=hash("initial"),seq=0,conflict=false,delayNextRef=0,oldHead=null,oldReads=0;
 let shardFault=null;
 const tree0=hash("tree0"),root="catalog/candidates.json";
 const putBlob=content=>{const sha=catalogBlob(content);blobs.set(sha,content);return sha;};
 trees.set(tree0,new Map([[root,putBlob(flat(initial))],["portfolio/holdings.json",putBlob('{"positions":[]}')]]));
 commits.set(head,{tree:tree0,parents:[]});
 const log=[],races=[];
 function advance({changes,detached}){
  const tree=hash("otherTree"+ ++seq),next=new Map(trees.get(commits.get(head).tree));
  for(const [path,content] of Object.entries(changes))next.set(path,putBlob(content));
  trees.set(tree,next);
  const nextHead=hash("otherCommit"+ ++seq);
  commits.set(nextHead,{tree,parents:detached?[]:[head]});
  head=nextHead;
 }
 function descendsFrom(ref,base){
  for(let parent=commits.get(ref);parent?.parents.length;parent=commits.get(parent.parents[0])){
   if(parent.parents[0]===base)return true;
  }
  return false;
 }
 function treeEntries(files){
  const rows=[],directories=new Map();
  for(const [path,sha] of files){
   const slash=path.indexOf("/");
   if(slash===-1){
    rows.push({path,mode:"100644",type:"blob",sha,size:Buffer.byteLength(blobs.get(sha))});
   }else{
    const name=path.slice(0,slash);
    if(!directories.has(name))directories.set(name,new Map());
    directories.get(name).set(path.slice(slash+1),sha);
   }
  }
  for(const [path,files] of directories){
   const nested=treeEntries(files),sha=hash(JSON.stringify(nested));
   subtrees.set(sha,nested);
   rows.push({path,mode:"040000",type:"tree",sha});
  }
  return rows.sort((a,b)=>a.path.localeCompare(b.path));
 }
 async function fetchImpl(url,opt={}){
  const u=new URL(url),p=u.pathname.split("/repos/127027/Sniperbot-")[1],method=opt.method??"GET",body=opt.body?JSON.parse(opt.body):null;
  log.push({p,method,body,query:u.searchParams.toString()});
  if(p==="/git/ref/heads/r32-data"){
   if(oldReads>0){oldReads--;return response(200,{object:{sha:oldHead}});}
   return response(200,{object:{sha:head}});
  }
  if(p.startsWith("/contents/")){
   const ref=u.searchParams.get("ref"),c=commits.get(ref==="r32-data"?head:ref),file=p.slice(10),sha=trees.get(c?.tree)?.get(file);
   return sha?response(200,{type:"file",path:file,sha,encoding:"base64",content:Buffer.from(blobs.get(sha)).toString("base64")}):response(404,{message:"Not found"});
  }
  if(p.startsWith("/git/blobs/")){const sha=p.split("/").at(-1);return response(200,{sha,encoding:"base64",content:Buffer.from(blobs.get(sha)).toString("base64")});}
  if(p.startsWith("/git/commits/")){const sha=p.split("/").at(-1),c=commits.get(sha);return response(200,{sha,tree:{sha:c.tree}});}
  if(p.startsWith("/git/trees/")&&method==="GET"){
   const sha=p.split("/").at(-1),entries=trees.has(sha)?treeEntries(trees.get(sha)):subtrees.get(sha);
   if(!entries)return response(404,{message:"Not found"});
   const tree=shardFault?entries.map(e=>e.path===shardFault.filename?shardFault.mutate(e):e):entries;
   return response(200,{sha,truncated:false,tree});
  }
  if(p.startsWith("/compare/")&&method==="GET"){
   const [base,next]=p.slice(9).split("...");
   return response(200,descendsFrom(next,base)?{status:"ahead",merge_base_commit:{sha:base}}:{status:"diverged",merge_base_commit:{sha:null}});
  }
  if(p==="/git/trees"&&method==="POST"){
   assert.ok(Buffer.byteLength(opt.body)<3.1*1024*1024);
   const t=new Map(trees.get(body.base_tree));
   for(const e of body.tree){
    if(e.sha!==undefined){assert.ok(blobs.has(e.sha));assert.equal(e.content,undefined);t.set(e.path,e.sha);}
    else t.set(e.path,putBlob(e.content));
   }
   const sha=hash("tree"+ ++seq);trees.set(sha,t);return response(201,{sha});
  }
  if(p==="/git/commits"&&method==="POST"){const sha=hash("commit"+ ++seq);commits.set(sha,{tree:body.tree,parents:body.parents});return response(201,{sha});}
  if(p==="/git/refs/heads/r32-data"&&method==="PATCH"){
   assert.equal(body.force,false);
   const race=races.shift();
   if(race){advance(race);return response(422,{message:race.message});}
   if(conflict||commits.get(body.sha).parents[0]!==head)return response(422,{message:"non-fast-forward"});
   oldHead=head;oldReads=delayNextRef;delayNextRef=0;
   head=body.sha;return response(200,{object:{sha:head}});
  }
  throw Error("Unexpected "+method+" "+p);
 }
 return {fetchImpl,log,head:()=>head,failRef:()=>{conflict=true;},files:()=>trees.get(commits.get(head).tree),
  raceNext:(changes,{message="Update is not a fast forward",detached=false}={})=>races.push({changes,message,detached}),
  delayReadback:count=>{delayNextRef=count;},
  corruptShardReadback:(filename,mutate)=>{shardFault={filename,mutate};},
  parent:sha=>commits.get(sha).parents[0]};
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

test("staged shard verification reads three nonrecursive trees regardless of shard count",async()=>{
 const original=catalog(100),s=server(original),tr=new GitHubDataTransport({token:"fixture",fetchImpl:s.fetchImpl});
 const old=await tr.readFile("catalog/candidates.json");
 const receipt=await tr.writeCatalog(flat(original),{message:"initial manifest",expectedBlobSha:old.blobSha});
 assert.ok(receipt.changed_shards>10);
 assert.equal(receipt.readbackVerified,true);
 const stagedAt=s.log.findIndex(x=>x.method==="POST"&&x.p==="/git/commits");
 const publishedAt=s.log.findIndex(x=>x.method==="PATCH");
 const checks=s.log.slice(stagedAt+1,publishedAt);
 assert.equal(stagedAt>=0&&publishedAt>stagedAt,true);
 assert.equal(checks.length,5);
 assert.ok(checks.every(x=>x.method==="GET"));
 assert.equal(checks[0].p,"/contents/catalog/candidates.json");
 assert.equal(new URLSearchParams(checks[0].query).get("ref"),receipt.commitSha);
 assert.equal(checks[1].p,"/git/commits/"+receipt.commitSha);
 for(const read of checks.slice(2)){
  assert.match(read.p,/^\/git\/trees\/[0-9a-f]{40}$/);
  assert.equal(new URLSearchParams(read.query).has("recursive"),false);
 }
});

test("corrupted staged shard metadata prevents ref publication",async(t)=>{
 const faults={
  filename:e=>({...e,path:"wrong-"+e.path}),
  type:e=>({...e,type:"tree"}),
  mode:e=>({...e,mode:"100755"}),
  size:e=>({...e,size:e.size+1}),
  sha:e=>({...e,sha:"f".repeat(40)})
 };
 for(const [label,mutate] of Object.entries(faults)){
  await t.test(label,async()=>{
   const original=catalog(),s=server(original),tr=new GitHubDataTransport({token:"fixture",fetchImpl:s.fetchImpl});
   const old=await tr.readFile("catalog/candidates.json"),head=s.head();
   const firstShard=partitionCatalog(original).parts[0].path.split("/").at(-1);
   s.corruptShardReadback(firstShard,mutate);
   await assert.rejects(tr.writeCatalog(flat(original),{message:"bad receipt",expectedBlobSha:old.blobSha}),/CATALOG_SHARD_READBACK_FAILED/);
   assert.equal(s.log.filter(x=>x.method==="PATCH").length,0);
   assert.equal(s.head(),head);
  });
 }
});

async function incrementalFixture(sleep){
 const original=catalog(),s=server(original),tr=new GitHubDataTransport({token:"fixture",fetchImpl:s.fetchImpl,sleep});
 const old=await tr.readFile("catalog/candidates.json");
 const {blobSha}=await tr.writeCatalog(flat(original),{message:"initial manifest",expectedBlobSha:old.blobSha});
 const next=structuredClone(original);
 next.candidates[0].history_fixture="updated history";
 s.log.length=0;
 return {s,tr,original,next,blobSha};
}

test("an acknowledged catalog update rechecks delayed visibility without another write",async(t)=>{
 for(const [delayedReads,verified] of [[1,true],[3,false]]){
  await t.test("previous head reads: "+delayedReads,async()=>{
   const waits=[],{s,tr,next,blobSha}=await incrementalFixture(ms=>{waits.push(ms);});
   s.delayReadback(delayedReads);
   const write=tr.writeCatalog(flat(next),{message:"delayed readback",expectedBlobSha:blobSha});
   if(verified)assert.equal((await write).readbackVerified,true);
   else await assert.rejects(write,/CATALOG_PUBLICATION_READBACK_FAILED/);
   assert.deepEqual(waits,verified?[500]:[500,1500]);
   assert.equal(s.log.filter(e=>e.method==="PATCH").length,1);
   assert.equal(s.log.filter(e=>e.p==="/git/commits"&&e.method==="POST").length,1);
  });
 }
});

test("known concurrent Dot publication retries once on the current catalog tree without reuploading blobs",async()=>{
 const {s,tr,next,blobSha}=await incrementalFixture();
 const headBefore=s.head(),holding=s.files().get("portfolio/holdings.json");
 const dotPath="coordination/v3/results/dot-1.json",dotContent='{"evidence":"keep"}';
 s.raceNext({[dotPath]:dotContent});
 const receipt=await tr.writeCatalog(flat(next),{message:"incremental",expectedBlobSha:blobSha});
 assert.equal(receipt.headBefore,headBefore);
 assert.equal(receipt.headAfter,s.head());
 assert.equal(receipt.commitSha,s.head());
 assert.equal(receipt.rebased_after_ref_conflict,true);
 assert.equal(receipt.readbackVerified,true);
 assert.equal(s.parent(s.parent(receipt.commitSha)),headBefore);
 assert.equal(s.files().get(dotPath),catalogBlob(dotContent));
 assert.equal(s.files().get("portfolio/holdings.json"),holding);
 assert.equal((await tr.readFile("catalog/candidates.json")).content,flat(next));
 const writes=s.log.filter(e=>e.p==="/git/trees"&&e.method==="POST");
 assert.equal(writes.length,2);
 assert.deepEqual(writes[1].body.tree.map(e=>({path:e.path,sha:e.sha})),
  writes[0].body.tree.map(e=>({path:e.path,sha:catalogBlob(e.content)})));
 assert.equal(s.log.filter(e=>e.method==="PATCH").length,2);
});

test("catalog conflict does not retry if the manifest or a shard path was changed",async(t)=>{
 for(const [label,getPath] of [["manifest",()=>"catalog/candidates.json"],["shard",original=>partitionCatalog(original).parts[0].path]]){
  await t.test(label,async()=>{
   const {s,tr,original,next,blobSha}=await incrementalFixture();
   const path=getPath(original),foreign="concurrent catalog bytes";
   s.raceNext({[path]:foreign});
   await assert.rejects(tr.writeCatalog(flat(next),{message:"incremental",expectedBlobSha:blobSha}),/GITHUB_API_ERROR:422/);
   assert.equal(s.files().get(path),catalogBlob(foreign));
   assert.equal(s.log.filter(e=>e.method==="PATCH").length,1);
   assert.equal(s.log.filter(e=>e.p==="/git/commits"&&e.method==="POST").length,1);
  });
 }
});

test("unknown ref failure or rewritten ancestry does not produce a retry",async(t)=>{
 for(const [label,options] of [["unknown failure",{message:"branch rule failed"}],["rewritten ancestry",{detached:true}]]){
  await t.test(label,async()=>{
   const {s,tr,next,blobSha}=await incrementalFixture();
   s.raceNext({"portfolio/holdings.json":"different holdings"},options);
   await assert.rejects(tr.writeCatalog(flat(next),{message:"incremental",expectedBlobSha:blobSha}),/GITHUB_API_ERROR:422/);
   assert.equal(s.log.filter(e=>e.method==="PATCH").length,1);
   assert.equal(s.files().get("catalog/candidates.json"),blobSha);
  });
 }
});

test("a second branch advance is preserved and does not trigger a third non-force update",async()=>{
 const {s,tr,next,blobSha}=await incrementalFixture();
 const one="coordination/v3/results/dot-1.json",two="coordination/v3/results/dot-2.json";
 s.raceNext({[one]:"first result"});
 s.raceNext({[two]:"second result"});
 await assert.rejects(tr.writeCatalog(flat(next),{message:"incremental",expectedBlobSha:blobSha}),/GITHUB_API_ERROR:422/);
 assert.equal(s.log.filter(e=>e.method==="PATCH").length,2);
 assert.equal(s.files().get("catalog/candidates.json"),blobSha);
 assert.equal(s.files().get(one),catalogBlob("first result"));
 assert.equal(s.files().get(two),catalogBlob("second result"));
});
