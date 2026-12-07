// Content-addressed catalog snapshots. The manifest is the actual pinned Git blob;
// assembled JSON is a logical view, never falsely labelled as that Git blob.
import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile,rename,unlink} from "node:fs/promises";
import path from "node:path";
export const CATALOG_PATH="catalog/candidates.json";
export const CATALOG_SHARDS_DIRECTORY="shards-v1";
export const FORMAT="a02.catalog.sharded.v1";
export const MAX_PART_BYTES=1024*1024;
const SHA=/^[0-9a-f]{40}$/;
const PREFIX=/^[0-9a-f]{2,64}$/;
export function catalogBlob(content){const b=Buffer.from(content,"utf8");return createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");}
const bucket=id=>createHash("sha256").update(id,"utf8").digest("hex");
const compact=x=>JSON.stringify(x)+"\n";
const fail=code=>{throw Error(code);};
const sorted=rows=>[...rows].sort((a,b)=>a.asset_id.localeCompare(b.asset_id));
const partPath=prefix=>"catalog/"+CATALOG_SHARDS_DIRECTORY+"/"+prefix+".json";
function validCatalog(c,{legacy=false}={}){
 if(c?.schema_version!=="1.0.0"||c.mode!=="PAPER_ONLY"||!Array.isArray(c.candidates)||(!legacy&&!Number.isFinite(Date.parse(c.generated_at))))fail("CATALOG_INVALID");
 const ids=new Set();
 for(const row of c.candidates){if(typeof row?.asset_id!=="string"||!row.asset_id||ids.has(row.asset_id))fail("CATALOG_DUPLICATE_OR_INVALID_ID");ids.add(row.asset_id);}
 return c;
}
export function partitionCatalog(catalog){
 validCatalog(catalog);
 const {candidates,...header}=catalog;
 if(Object.hasOwn(header,"format"))fail("CATALOG_HEADER_INVALID");
 const groups=new Map();
 for(const c of sorted(candidates)){const k=bucket(c.asset_id).slice(0,2);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(c);}
 const parts=[];
 function split(prefix,rows){
  const content=compact({format:FORMAT,prefix,candidates:rows});
  const bytes=Buffer.byteLength(content);
  if(bytes>MAX_PART_BYTES){
   if(prefix.length>=64||rows.length===1)fail("CATALOG_ASSET_EXCEEDS_SHARD_LIMIT");
   const children=new Map();for(const c of rows){const k=bucket(c.asset_id).slice(0,prefix.length+1);if(!children.has(k))children.set(k,[]);children.get(k).push(c);}
   for(const [k,v] of [...children].sort(([a],[b])=>a.localeCompare(b)))split(k,v);
   return;
  }
  parts.push({prefix,path:partPath(prefix),blob:catalogBlob(content),count:rows.length,bytes,content});
 }
 for(const [k,v] of [...groups].sort(([a],[b])=>a.localeCompare(b)))split(k,v);
 const manifest={format:FORMAT,header,total_candidates:candidates.length,parts:parts.map(({content,...p})=>p)};
 return {manifest,manifestContent:compact(manifest),parts};
}
export function parseCatalogManifest(content){
 let m;try{m=JSON.parse(content);}catch{return null;}if(m?.format!==FORMAT)return null;
 if(!m.header||m.header.schema_version!=="1.0.0"||m.header.mode!=="PAPER_ONLY"||!Number.isFinite(Date.parse(m.header.generated_at))||Object.hasOwn(m.header,"candidates")||Object.hasOwn(m.header,"format")||!Array.isArray(m.parts)||!Number.isSafeInteger(m.total_candidates)||m.total_candidates<0)fail("CATALOG_MANIFEST_INVALID");
 let count=0;const prefixes=new Set();
 for(const p of m.parts){
  if(!PREFIX.test(p?.prefix??"")||p.path!==partPath(p.prefix)||!SHA.test(p.blob??"")||!Number.isSafeInteger(p.count)||p.count<1||!Number.isSafeInteger(p.bytes)||p.bytes<1||p.bytes>MAX_PART_BYTES||prefixes.has(p.prefix))fail("CATALOG_MANIFEST_PART_INVALID");
  prefixes.add(p.prefix);count+=p.count;
 }
 for(const p of prefixes)for(let i=2;i<p.length;i++)if(prefixes.has(p.slice(0,i)))fail("CATALOG_MANIFEST_PREFIX_OVERLAP");
 if(count!==m.total_candidates)fail("CATALOG_MANIFEST_COUNT_MISMATCH");
 return m;
}
export function verifyCatalogPart(part,content){
 if(typeof content!=="string"||Buffer.byteLength(content)!==part.bytes||catalogBlob(content)!==part.blob)fail("CATALOG_SHARD_HASH_MISMATCH");
 const d=JSON.parse(content);
 if(d?.format!==FORMAT||d.prefix!==part.prefix||!Array.isArray(d.candidates)||d.candidates.length!==part.count||d.candidates.some(c=>typeof c?.asset_id!=="string"||!bucket(c.asset_id).startsWith(part.prefix)))fail("CATALOG_SHARD_INVALID");
 return d.candidates;
}
export class CatalogBlobCache{
 constructor(directory=null){this.directory=directory;this.memory=new Map();}
 async get(part,load){
  const current=this.memory.get(part.prefix);
  if(current?.blob===part.blob)return current.content;
  const file=this.directory?path.join(this.directory,part.prefix+".json"):null;
  let content;
  if(file)try{const cached=await readFile(file,"utf8");verifyCatalogPart(part,cached);content=cached;}catch{}
  if(content===undefined){content=await load(part);verifyCatalogPart(part,content);
   if(file)try{await mkdir(this.directory,{recursive:true});const tmp=file+"."+randomUUID()+".tmp";try{await writeFile(tmp,content,{flag:"wx"});await rename(tmp,file);}finally{await unlink(tmp).catch(()=>{});}}catch{/* cache failure is not publication failure */}
  }
  this.memory.set(part.prefix,{blob:part.blob,content});
  return content;
 }
}
export async function expandCatalogFile(file,{load,cache=new CatalogBlobCache()}){
 const manifest=parseCatalogManifest(file.content);
 if(!manifest)return file;
 const manifestContent=file.content,blob=file.blob??file.blobSha;
 if(catalogBlob(manifestContent)!==blob)fail("CATALOG_MANIFEST_HASH_MISMATCH");
 const groups=new Array(manifest.parts.length);let next=0;
 // Bounded parallel reads; immutable hashes let independent local processes share cache.
 await Promise.all(Array.from({length:Math.min(6,groups.length)},async()=>{for(;;){const i=next++;if(i>=groups.length)return;const p=manifest.parts[i];groups[i]=verifyCatalogPart(p,await cache.get(p,load));}}));
 const catalog=validCatalog({...manifest.header,candidates:sorted(groups.flat())});
 if(catalog.candidates.length!==manifest.total_candidates)fail("CATALOG_COUNT_MISMATCH");
 return {...file,content:compact(catalog),manifestContent};
}
export function readVerifiedCatalogFile(file){
 if(!file||!SHA.test(file.blob??"")||typeof file.content!=="string")fail("PINNED_INPUT_INVALID");
 if(file.manifestContent===undefined){if(catalogBlob(file.content)!==file.blob)fail("PINNED_INPUT_INVALID");return validCatalog(JSON.parse(file.content),{legacy:true});}
 if(catalogBlob(file.manifestContent)!==file.blob)fail("PINNED_INPUT_INVALID");
 const m=parseCatalogManifest(file.manifestContent);if(!m)fail("CATALOG_MANIFEST_INVALID");
 const c=validCatalog(JSON.parse(file.content)),recomputed=partitionCatalog(c);
 if(recomputed.manifestContent!==file.manifestContent)fail("CATALOG_ASSEMBLY_MISMATCH");
 return c;
}
export function changedCatalogParts(previous,next){
 const old=new Map((previous?.parts??[]).map(p=>[p.path,p.blob]));
 return next.parts.filter(p=>old.get(p.path)!==p.blob);
}
