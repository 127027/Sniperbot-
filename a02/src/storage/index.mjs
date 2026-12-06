import { mkdir, open, readFile, rename, unlink, readdir, stat } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import {createReadStream} from "node:fs";
import {createInterface} from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { makeAssetId, assetShard, parseUtc } from "../core/index.mjs";

export async function readJson(filePath,fallback){
  try{return JSON.parse(await readFile(filePath,"utf8"));}
  catch(error){if(error.code==="ENOENT"&&arguments.length>1)return fallback;throw error;}
}
const WINDOWS_REPLACE_DELAYS=[20,40,80,160,320];
async function renameAtomicFile(from,to,renameFile,platform){
  for(let attempt=0;;attempt++){
    try{await renameFile(from,to);return;}
    catch(error){
      const wait=WINDOWS_REPLACE_DELAYS[attempt];
      if(platform!=="win32"||!["EPERM","EBUSY"].includes(error.code)||wait===undefined)throw error;
      if(attempt===0&&!(await stat(to).then(info=>info.isFile(),()=>false)))throw error;
      // Another Windows reader can briefly block replacement of an existing file.
      // Leave both files alone and retry the same rename.
      await delay(wait);
    }
  }
}
export async function writeJsonAtomic(filePath,value,{openDirectory=open,renameFile=rename,platform=process.platform}={}){
  const dir=path.dirname(filePath);await mkdir(dir,{recursive:true});
  const tmp=filePath+"."+process.pid+"."+randomUUID()+".tmp";
  const handle=await open(tmp,"wx");
  try{await handle.writeFile(JSON.stringify(value,null,2)+"\n","utf8");await handle.sync();}
  finally{await handle.close();}
  try{
    await renameAtomicFile(tmp,filePath,renameFile,platform);
    let dh;
    try{
      dh=await openDirectory(dir,"r");
      await dh.sync();
    }catch(error){
      if(!["EPERM","EISDIR","EINVAL","ENOTSUP"].includes(error.code))throw error;
    }finally{
      if(dh)await dh.close().catch(()=>{});
    }
  }catch(error){await unlink(tmp).catch(()=>{});throw error;}
}
export async function appendJsonl(filePath,value){
  await mkdir(path.dirname(filePath),{recursive:true});
  const h=await open(filePath,"a");
  try{await h.writeFile(JSON.stringify(value)+"\n","utf8");await h.sync();}
  finally{await h.close();}
}
export async function readJsonl(filePath){
  let raw;try{raw=await readFile(filePath,"utf8");}catch(error){if(error.code==="ENOENT")return[];throw error;}
  if(!raw)return[];
  const lines=raw.split(/\r?\n/);if(lines.at(-1)==="")lines.pop();
  return lines.map((line,i)=>{try{return JSON.parse(line);}catch{throw new Error("Invalid JSONL "+filePath+":"+(i+1));}});
}
function alive(pid){try{process.kill(pid,0);return true;}catch(error){return error.code==="EPERM";}}
export async function withFileLock(lockPath,fn,{timeoutMs=5000,pollMs=25}={}){
  await mkdir(path.dirname(lockPath),{recursive:true});const started=Date.now();let handle;
  while(!handle){
    try{
      handle=await open(lockPath,"wx");
      await handle.writeFile(JSON.stringify({pid:process.pid,host:os.hostname(),created_at:new Date().toISOString()}),"utf8");
      await handle.sync();
    }catch(error){
      if(handle)await handle.close().catch(()=>{});handle=null;
      if(error.code!=="EEXIST")throw error;
      try{const owner=JSON.parse(await readFile(lockPath,"utf8"));if(owner.host===os.hostname()&&!alive(owner.pid)){await unlink(lockPath).catch(()=>{});continue;}}
      catch(readError){if(readError.code==="ENOENT")continue;}
      if(Date.now()-started>=timeoutMs){const e=new Error("LOCK_TIMEOUT: "+lockPath);e.code="LOCK_TIMEOUT";throw e;}
      await delay(pollMs);
    }
  }
  try{return await fn();}
  finally{await handle.close().catch(()=>{});await unlink(lockPath).catch(()=>{});}
}

const MANIFEST={schema_version:"1.0.0",hash_algorithm:"sha256",shard_count:256,last_sequence:0,updated_at:"1970-01-01T00:00:00.000Z"};
const chainDir=id=>String(id).toLowerCase().replace(/[^a-z0-9_-]/g,"_");

export class ShardedIndex{
  constructor(root){this.root=root;this.manifestPath=path.join(root,"manifest.json");this.walPath=path.join(root,"index.wal.jsonl");this.lockPath=path.join(root,"index.lock");}
  shardPath(chainId,assetId){return path.join(this.root,"shards",chainDir(chainId),assetShard(assetId)+".json");}
  async #manifest(){return readJson(this.manifestPath,structuredClone(MANIFEST));}
  async #saveManifest(m){await writeJsonAtomic(this.manifestPath,{...m,updated_at:new Date().toISOString()});}
  async #apply(event,m){
    const file=this.shardPath(event.record.chain_id,event.asset_id);
    const shard=await readJson(file,{schema_version:"1.0.0",shard_id:assetShard(event.asset_id),last_sequence:0,entries:{}});
    const old=shard.entries[event.asset_id],next=event.record;
    shard.entries[event.asset_id]=old?{...old,...next,first_discovered_at:old.first_discovered_at,
      last_seen_at:Date.parse(old.last_seen_at)>=Date.parse(next.last_seen_at)?old.last_seen_at:next.last_seen_at}:next;
    shard.last_sequence=Math.max(shard.last_sequence,event.sequence);
    await writeJsonAtomic(file,shard);m.last_sequence=Math.max(m.last_sequence,event.sequence);await this.#saveManifest(m);
  }
  async #fingerprint(){
    try{const s=await stat(this.walPath);return s.size+":"+s.mtimeMs;}catch(e){if(e.code==="ENOENT")return "missing";throw e;}
  }
  async #recoverLocked(){
    const m=await this.#manifest(),fingerprint=await this.#fingerprint();
    if(this.walFingerprint!==fingerprint||this.walSequence!==m.last_sequence){
      if(fingerprint!=="missing"){
        const stream=createReadStream(this.walPath,{encoding:"utf8"}),lines=createInterface({input:stream,crlfDelay:Infinity});
        try{for await(const line of lines){if(!line.trim())continue;const event=JSON.parse(line);if(event.sequence>m.last_sequence)await this.#apply(event,m);}}
        finally{lines.close();stream.destroy();}
      }
      this.walFingerprint=fingerprint;this.walSequence=m.last_sequence;
    }
    try{await stat(this.manifestPath);}catch(error){if(error.code==="ENOENT")await this.#saveManifest(m);else throw error;}
    return m;
  }
  async initialize(){
    await mkdir(path.join(this.root,"shards"),{recursive:true});
    await withFileLock(this.lockPath,()=>this.#recoverLocked());
  }
  async listRecords(){
    await this.initialize();
    return withFileLock(this.lockPath,async()=>{
      await this.#recoverLocked();
      const out=[];
      for(const d of await readdir(path.join(this.root,"shards"),{withFileTypes:true})){
        if(!d.isDirectory())continue;
        const dir=path.join(this.root,"shards",d.name);
        for(const name of await readdir(dir)){if(!/^[a-f0-9]{2}\.json$/.test(name))continue;const shard=await readJson(path.join(dir,name));if(!shard?.entries||Array.isArray(shard.entries))throw Error("INDEX_SHARD_INVALID");out.push(...Object.values(shard.entries));}
      }
      return out;
    });
  }
  async upsert(record){
    if(!record?.chain_id||!record?.contract_address||!record?.first_discovered_at||!record?.last_seen_at)throw new TypeError("Index record lacks identity or discovery timestamps");
    parseUtc(record.first_discovered_at);parseUtc(record.last_seen_at);
    const assetId=record.asset_id??makeAssetId(record.chain_id,record.contract_address);
    if(assetId!==makeAssetId(record.chain_id,record.contract_address))throw new Error("asset_id mismatch");
    await mkdir(path.join(this.root,"shards"),{recursive:true});
    return withFileLock(this.lockPath,async()=>{
      const m=await this.#recoverLocked(),sequence=m.last_sequence+1;
      const event={event_id:randomUUID(),sequence,event_type:"UPSERT",asset_id:assetId,record:{...record,asset_id:assetId}};
      try{await appendJsonl(this.walPath,event);await this.#apply(event,m);this.walFingerprint=await this.#fingerprint();this.walSequence=m.last_sequence;}
      catch(error){this.walFingerprint=null;this.walSequence=null;throw error;}
      return this.get(record.chain_id,record.contract_address);
    });
  }
  async get(chainId,address){
    const assetId=makeAssetId(chainId,address),shard=await readJson(this.shardPath(chainId,assetId),null);
    return shard?.entries?.[assetId]??null;
  }
  async rebuild(){
    await mkdir(path.join(this.root,"shards"),{recursive:true});
    return withFileLock(this.lockPath,async()=>{
      const events=await readJsonl(this.walPath),groups=new Map();let last=0;
      for(const e of events){
        last=Math.max(last,e.sequence);const file=this.shardPath(e.record.chain_id,e.asset_id);
        if(!groups.has(file))groups.set(file,{schema_version:"1.0.0",shard_id:assetShard(e.asset_id),last_sequence:0,entries:{}});
        const s=groups.get(file),old=s.entries[e.asset_id];
        s.entries[e.asset_id]=old?{...old,...e.record,first_discovered_at:old.first_discovered_at}:e.record;
        s.last_sequence=Math.max(s.last_sequence,e.sequence);
      }
      for(const d of await readdir(path.join(this.root,"shards"),{withFileTypes:true})){
        if(!d.isDirectory())continue;const dir=path.join(this.root,"shards",d.name);
        for(const f of await readdir(dir))if(f.endsWith(".json"))await unlink(path.join(dir,f)).catch(()=>{});
      }
      for(const [file,s] of groups)await writeJsonAtomic(file,s);
      await this.#saveManifest({...MANIFEST,last_sequence:last});this.walFingerprint=null;this.walSequence=null;
      return{replayed_events:events.length,shards_written:groups.size,last_sequence:last};
    });
  }
}

export class DiscoveryJournal{
  constructor(filePath){this.filePath=filePath;this.firstSeen=new Map();this.loaded=false;}
  async load(){
    const events=await readJsonl(this.filePath);this.firstSeen.clear();
    for(const e of events)if(!this.firstSeen.has(e.asset_id))this.firstSeen.set(e.asset_id,e.first_discovered_at);
    this.loaded=true;return events.length;
  }
  async seedFirstDiscoveredAt(chainId,address,timestamp){
    if(!this.loaded)await this.load();
    parseUtc(timestamp,"first_discovered_at");
    const id=makeAssetId(chainId,address);
    if(!this.firstSeen.has(id))this.firstSeen.set(id,timestamp);
    return this.firstSeen.get(id);
  }
  async record(input){
    if(!this.loaded)await this.load();
    const id=makeAssetId(input.chain_id,input.contract_address);parseUtc(input.observed_at,"observed_at");
    const prior=this.firstSeen.get(id),first=prior??input.observed_at;
    const event={event_id:randomUUID(),event_type:prior?(input.event_type??"OBSERVED"):"DISCOVERED",
      asset_id:id,chain_id:input.chain_id,contract_address:input.contract_address,
      observed_at:input.observed_at,first_discovered_at:first,source_id:input.source_id,
      ...(input.source_url?{source_url:input.source_url}:{}),details:input.details??{}};
    await appendJsonl(this.filePath,event);if(!prior)this.firstSeen.set(id,first);return event;
  }
  getFirstDiscoveredAt(chainId,address){return this.firstSeen.get(makeAssetId(chainId,address))??null;}
}

export class MarketHistoryStore{
  constructor(root){this.root=root;}
  filePath(chainId,address,observedAt){
    parseUtc(observedAt,"observed_at");const id=makeAssetId(chainId,address);
    const hash=createHash("sha256").update(id).digest("hex");
    return path.join(this.root,chainDir(chainId),hash,observedAt.slice(0,10)+".jsonl");
  }
  async append(point){
    parseUtc(point.observed_at);parseUtc(point.received_at);
    if(!Number.isFinite(point.price_usd)||point.price_usd<=0)throw new TypeError("price_usd must be positive");
    const file=this.filePath(point.chain_id,point.contract_address,point.observed_at);
    const old=await readJsonl(file);
    if(old.some(p=>p.source_id===point.source_id&&(p.pool_address??null)===(point.pool_address??null)&&p.observed_at===point.observed_at))return{appended:false,reason:"DUPLICATE"};
    await appendJsonl(file,point);return{appended:true,path:file};
  }
  async readLast(chainId,address,limit=100){
    const id=makeAssetId(chainId,address),hash=createHash("sha256").update(id).digest("hex");
    const dir=path.join(this.root,chainDir(chainId),hash);await mkdir(dir,{recursive:true});
    const files=(await readdir(dir)).filter(f=>f.endsWith(".jsonl")).sort(),points=[];
    for(const f of files)points.push(...await readJsonl(path.join(dir,f)));
    return points.sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at)).slice(-limit);
  }
}
