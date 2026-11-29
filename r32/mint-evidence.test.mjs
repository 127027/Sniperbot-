import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validMintAddress,recordEvidence,verifyEvidence,loadEvidence,saveEvidence,IDENTITY_TTL} from './mint-evidence.mjs';
const address='GXjSWDoMQkDEbhon9ALxz8chUUsVKg3x8V3NajjDpump',chain='solana',now=Date.parse('2026-11-29T08:00:00Z');
const rec={chain,address,identity:'VERIFIED',source:'HELIUS_RPC',slot:123,observed_at:new Date(now).toISOString(),risk:'PASS'};
const check=(map,t=now)=>verifyEvidence(map,{chain,address,now:t});
test('identity proof is exact, bounded, and excludes risk',()=>{
 const m=new Map();assert.equal(validMintAddress(address),true);assert.equal(validMintAddress('A'.repeat(32)),false);
 assert.equal(recordEvidence(m,rec,now),true);assert.equal(check(m).identity,'VERIFIED');
 assert.equal(Object.hasOwn(check(m),'risk'),false);assert.equal(check(m,now+IDENTITY_TTL).reason,'EVIDENCE_EXPIRED');
 assert.equal(verifyEvidence(m,{chain,address:'11111111111111111111111111111111',now}).identity,'UNKNOWN');
});
test('untrusted, future, missing slot and unknown results never override valid proof',()=>{
 const m=new Map();recordEvidence(m,rec,now);
 for(const r of [{identity:'UNKNOWN'},{slot:null},{slot:0},{source:'DOT'},{observed_at:'bad'},{observed_at:new Date(now+1).toISOString()},{slot:122}]){
  assert.equal(recordEvidence(m,{...rec,...r},now),false);assert.equal(check(m).identity,'VERIFIED');
 }
});
test('persisted proof validates on reload, corrupt file fails closed',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'r32-evidence-'));
 try{const m=new Map();recordEvidence(m,rec,now);saveEvidence(dir,m);
 assert.deepEqual(check(loadEvidence(dir,now)),check(m));
 assert.equal(loadEvidence(dir,now+IDENTITY_TTL).size,0);
 fs.writeFileSync(path.join(dir,'mint-evidence.json'),'bad');assert.equal(loadEvidence(dir,now).size,0);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('tampered local records fail closed',()=>{
 const m=new Map();recordEvidence(m,rec,now);const k=chain+':'+address,r=m.get(k);
 for(const patch of [{ttl_until:'bad'},{slot:-1},{address:'other'},{observed_at:new Date(now+1).toISOString(),ttl_until:new Date(now+1+IDENTITY_TTL).toISOString()}]){
 m.set(k,{...r,...patch});assert.equal(check(m).identity,'UNKNOWN');
 }
});
