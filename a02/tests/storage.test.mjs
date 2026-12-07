import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readdir,rename,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {readJson,writeJsonAtomic,appendJsonl,readJsonl,ShardedIndex,DiscoveryJournal,MarketHistoryStore} from "../src/storage/index.mjs";

async function temp(){return mkdtemp(path.join(os.tmpdir(),"a02-"));}

test("atomic JSON and JSONL stores round-trip",async()=>{
 const dir=await temp();try{
  const f=path.join(dir,"state","x.json");await writeJsonAtomic(f,{ok:true});assert.deepEqual(await readJson(f),{ok:true});
  const l=path.join(dir,"events.jsonl");await appendJsonl(l,{n:1});await appendJsonl(l,{n:2});assert.deepEqual(await readJsonl(l),[{n:1},{n:2}]);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("Windows retries temporary sharing errors without exposing partial JSON",async()=>{
 const dir=await temp();try{
  const file=path.join(dir,"state.json");await writeJsonAtomic(file,{revision:1});
  let attempts=0;
  await writeJsonAtomic(file,{revision:2},{platform:"win32",async renameFile(from,to){
   attempts++;
   assert.equal(to,file);
   assert.deepEqual(await readJson(file),{revision:1});
   if(attempts<3)throw Object.assign(Error("fixture sharing conflict"),{code:attempts===1?"EPERM":"EBUSY"});
   await rename(from,to);
  }});
  assert.equal(attempts,3);
  assert.deepEqual(await readJson(file),{revision:2});
  assert.deepEqual(await readdir(dir),["state.json"]);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("persistent Windows replacement failure is bounded and keeps the previous file",async()=>{
 const dir=await temp();try{
  const file=path.join(dir,"state.json");await writeJsonAtomic(file,{revision:1});
  let attempts=0;
  const denied=Object.assign(Error("fixture sharing conflict"),{code:"EPERM"});
  const renameFile=async()=>{attempts++;throw denied;};
  await assert.rejects(writeJsonAtomic(file,{revision:2},{platform:"win32",renameFile}),denied);
  assert.equal(attempts,6);
  await assert.rejects(writeJsonAtomic(file,{revision:3},{platform:"linux",renameFile}),denied);
  await assert.rejects(writeJsonAtomic(path.join(dir,"missing.json"),{revision:4},{platform:"win32",renameFile}),denied);
  assert.equal(attempts,8);
  assert.deepEqual(await readJson(file),{revision:1});
  assert.deepEqual(await readdir(dir),["state.json"]);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("index preserves first discovery and WAL rebuilds the shard",async()=>{
 const dir=await temp();try{
  const idx=new ShardedIndex(path.join(dir,"idx"));
  const r={chain_id:"solana:mainnet-beta",contract_address:"MintA",first_discovered_at:"2026-11-30T10:00:00.000Z",last_seen_at:"2026-11-30T10:00:00.000Z"};
  await idx.upsert(r);await idx.upsert({...r,first_discovered_at:"2026-11-30T10:05:00.000Z",last_seen_at:"2026-11-30T10:05:00.000Z"});
  assert.equal((await idx.get(r.chain_id,r.contract_address)).first_discovered_at,r.first_discovered_at);
  const out=await idx.rebuild();assert.equal(out.replayed_events,2);
  assert.equal((await idx.get(r.chain_id,r.contract_address)).last_seen_at,"2026-11-30T10:05:00.000Z");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("index replays a WAL event written before shard/manifest update",async()=>{
 const dir=await temp();try{
  const root=path.join(dir,"idx");const idx=new ShardedIndex(root);
  const record={chain_id:"eip155:8453",contract_address:"0xABCD",asset_id:"eip155:8453:0xabcd",first_discovered_at:"2026-11-30T10:00:00.000Z",last_seen_at:"2026-11-30T10:00:00.000Z"};
  await idx.initialize();
  await appendJsonl(path.join(root,"index.wal.jsonl"),{event_id:"recovery-test",sequence:1,event_type:"UPSERT",asset_id:record.asset_id,record});
  const restarted=new ShardedIndex(root);await restarted.initialize();
  assert.equal((await restarted.get(record.chain_id,record.contract_address)).asset_id,record.asset_id);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("discovery journal keeps first_discovered_at immutable",async()=>{
 const dir=await temp();try{
  const j=new DiscoveryJournal(path.join(dir,"discovery.jsonl"));await j.load();
  const a=await j.record({chain_id:"solana:mainnet-beta",contract_address:"MintB",observed_at:"2026-11-30T10:00:00.000Z",source_id:"launch"});
  const b=await j.record({chain_id:"solana:mainnet-beta",contract_address:"MintB",observed_at:"2026-11-30T10:30:00.000Z",source_id:"dex"});
  assert.equal(a.event_type,"DISCOVERED");assert.equal(b.event_type,"OBSERVED");assert.equal(b.first_discovered_at,a.first_discovered_at);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("history store keeps observed and received time and rejects duplicate source/time",async()=>{
 const dir=await temp();try{
  const s=new MarketHistoryStore(path.join(dir,"history"));
  const p={chain_id:"solana:mainnet-beta",contract_address:"MintC",observed_at:"2026-11-30T10:00:00.000Z",received_at:"2026-11-30T10:00:01.000Z",source_id:"dex-a",price_usd:0.01};
  assert.equal((await s.append(p)).appended,true);assert.equal((await s.append(p)).reason,"DUPLICATE");
  assert.equal((await s.readLast(p.chain_id,p.contract_address)).length,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("atomic writer closes directory FileHandle when directory sync is unsupported",async()=>{
 const dir=await temp();let closed=false;
 try{
  const f=path.join(dir,"state","x.json");
  await writeJsonAtomic(f,{ok:true},{openDirectory:async()=>{
   return{
    sync:async()=>{const error=new Error("directory fsync unsupported");error.code="EPERM";throw error;},
    close:async()=>{closed=true;}
   };
  }});
  assert.equal(closed,true);
  assert.deepEqual(await readJson(f),{ok:true});
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("discovery journal can restore immutable first_discovered_at from remote catalog",async()=>{
 const dir=await temp();try{
  const j=new DiscoveryJournal(path.join(dir,"discovery.jsonl"));await j.load();
  await j.seedFirstDiscoveredAt("solana:mainnet-beta","MintRestore","2026-11-30T09:00:00.000Z");
  const event=await j.record({chain_id:"solana:mainnet-beta",contract_address:"MintRestore",observed_at:"2026-11-30T10:00:00.000Z",source_id:"dex"});
  assert.equal(event.first_discovered_at,"2026-11-30T09:00:00.000Z");
 }finally{await rm(dir,{recursive:true,force:true});}
});
