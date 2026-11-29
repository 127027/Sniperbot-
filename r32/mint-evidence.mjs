// Local identity evidence only. Never a source of trade risk clearance.
import fs from 'node:fs';
import path from 'node:path';
export const IDENTITY_TTL=60*60000;
const sources=new Set(['HELIUS_RPC','PUBLIC_RPC']);
const key=(chain,address)=>chain+':'+address;
export function validMintAddress(a){
 if(typeof a!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a))return false;
 const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
 let n=0n;for(const c of a)n=n*58n+BigInt(alphabet.indexOf(c));
 let bytes=0;while(n){bytes++;n>>=8n;}
 return bytes+(a.match(/^1*/)[0].length)===32;
}
const unknown=reason=>({identity:'UNKNOWN',reason});
function validate(r,chain,address,now){
 if(!Number.isSafeInteger(now)||now<0||chain!=='solana'||!validMintAddress(address))return unknown('BAD_KEY_OR_CLOCK');
 if(!r)return unknown('NO_LOCAL_EVIDENCE');
 if(r.chain!==chain||r.address!==address)return unknown('KEY_MISMATCH');
 if(!sources.has(r.source))return unknown('UNTRUSTED_SOURCE');
 if(!['VERIFIED','INVALID'].includes(r.identity))return unknown('UNKNOWN_RESULT');
 if(!Number.isSafeInteger(r.slot)||r.slot<=0)return unknown('IMPLAUSIBLE_SLOT');
 const t=Date.parse(r.observed_at),e=Date.parse(r.ttl_until);
 if(!Number.isFinite(t)||!Number.isFinite(e)||e!==t+IDENTITY_TTL)return unknown('INVALID_TIMESTAMP');
 if(t>now)return unknown('FUTURE_TIMESTAMP');
 if(e<=now)return unknown('EVIDENCE_EXPIRED');
 return {chain,address,identity:r.identity,source:r.source,slot:r.slot,observed_at:r.observed_at,ttl_until:r.ttl_until,reason:'OK'};
}
export function verifyEvidence(map,{chain,address,now}){
 return validate(map.get(key(chain,address)),chain,address,now);
}
export function recordEvidence(map,result,now){
 const {chain,address,identity,source,slot,observed_at}=result??{};
 const t=Date.parse(observed_at);
 if(!Number.isFinite(t)||!Number.isSafeInteger(now)||t>now||now-t>=IDENTITY_TTL)return false;
 const rec={chain,address,identity,source,slot,observed_at:new Date(t).toISOString(),ttl_until:new Date(t+IDENTITY_TTL).toISOString()};
 if(validate(rec,chain,address,now).reason!=='OK')return false;
 const k=key(chain,address),old=map.get(k);
 if(validate(old,chain,address,now).reason==='OK'&&(old.slot>slot||Date.parse(old.observed_at)>t))return false;
 map.set(k,rec);return true;
}
export function loadEvidence(dir,now=Date.now()){
 const map=new Map();
 try{
  const raw=JSON.parse(fs.readFileSync(path.join(dir,'mint-evidence.json'),'utf8'));
  if(raw.version!==1||raw.mode!=='PAPER_ONLY'||!Array.isArray(raw.entries))return map;
  for(const r of raw.entries)recordEvidence(map,r,now);
 }catch{}
 return map;
}
export function saveEvidence(dir,map){
 const file=path.join(dir,'mint-evidence.json');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(file+'.tmp',JSON.stringify({version:1,mode:'PAPER_ONLY',entries:[...map.values()]},null,2));
 fs.renameSync(file+'.tmp',file);
}
