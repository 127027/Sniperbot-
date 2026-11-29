import {validMintAddress} from './mint-evidence.mjs';
// Read-only Solana RPC checks. PASS denotes scoped checks only, not token safety.
const RPC='https://api.mainnet-beta.solana.com';
const SPL='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const RISK_SCOPE='SPL_T22_METADATA_ALLOWLIST_ACCOUNT_CONCENTRATION_V2';
export function evaluateExtensions(exts){
  if(!Array.isArray(exts))return {unknown:true,blocked:[],warnings:[]};
  const blocked=[],warnings=[],seen=new Set();
  for(const e of exts){
    const name=e?.extension;
    if(typeof name!=='string'||seen.has(name))return {unknown:true,blocked,warnings};
    seen.add(name);
    // Pilot intentionally accepts metadata-only extensions; no transfer-affecting extensions.
    if(!['metadataPointer','tokenMetadata'].includes(name)){blocked.push('T22_BLOCKED_EXTENSION:'+name);continue;}
    if(!e.state||typeof e.state!=='object'||Array.isArray(e.state))return {unknown:true,blocked,warnings};
    if(name==='metadataPointer'){
      if(!Object.hasOwn(e.state,'authority')||!Object.hasOwn(e.state,'metadataAddress'))return {unknown:true,blocked,warnings};
      warnings.push('METADATA_POINTER_NOT_IDENTITY_PROOF');
    }else{
      if(!Object.hasOwn(e.state,'updateAuthority')||typeof e.state.mint!=='string')return {unknown:true,blocked,warnings};
      warnings.push('TOKEN_METADATA_NOT_IDENTITY_PROOF');
    }
  }
  return {unknown:false,blocked,warnings};
}
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const amount=x=>typeof x==='string'&&/^[0-9]{1,30}$/.test(x);
async function rpc(method,params,fetcher,url=RPC){
  let r;
  try{r=await fetcher(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});}catch{throw Error('RPC_NETWORK '+method);}
  if(!r.ok)throw Error('RPC HTTP '+r.status+' '+method);
  const j=await r.json();
  if(j.error)throw Error(method+' '+j.error.code+' '+'PROVIDER_REJECTED');
  if(!Number.isSafeInteger(j.result?.context?.slot))throw Error('RPC_CONTEXT_MISSING '+method);
  return j.result;
}
export async function inspectMint(address,fetcher=fetch,clock=Date.now,{heliusKey=process.env.R32_HELIUS_API_KEY}={}){
  const result={chain:'solana',address,source:RPC,checks:[],scope:RISK_SCOPE,risk:'UNKNOWN'};
  const done=()=>({...result,observed_at:new Date(clock()).toISOString()});
  if(typeof address!=='string'||!MINT.test(address)){result.error='INVALID_MINT';return done();}
  try{
    // Fixed HTTPS destination; API key must never appear in results, logs or GitHub.
    const configured=typeof heliusKey==='string'&&heliusKey.trim().length>0;
    const url=configured?'https://mainnet.helius-rpc.com/?'+new URLSearchParams({'api-key':heliusKey.trim()}):RPC;
    result.source=configured?'https://mainnet.helius-rpc.com/':RPC;
    result.holder_provider=configured?'HELIUS':'NOT_CONFIGURED';
    const a=await rpc('getAccountInfo',[address,{encoding:'jsonParsed',commitment:'finalized'}],fetcher,url);
    const v=a.value,p=v?.data?.parsed,i=p?.info;
    result.mint_diagnostic={owner:v?.owner??null,parsed_type:p?.type??null,
      initialized:i?.isInitialized??null,supply:i?.supply??null,decimals:i?.decimals??null,
      mint_authority_field:!!i&&Object.hasOwn(i,'mintAuthority'),
      freeze_authority_field:!!i&&Object.hasOwn(i,'freezeAuthority')};
    if(!v){result.error='MINT_ACCOUNT_MISSING';return done();}
    if(v.owner!==SPL&&v.owner!==TOKEN_2022){result.error='UNSUPPORTED_TOKEN_PROGRAM';return done();}
    if(p?.type!=='mint'||i?.isInitialized!==true){result.error='INVALID_PARSED_MINT';return done();}
    if(!amount(i.supply)||BigInt(i.supply)<=0n){result.error='NONPOSITIVE_OR_INVALID_SUPPLY';return done();}
    if(!Number.isInteger(i.decimals)||i.decimals<0||i.decimals>18||
      !Object.hasOwn(i,'mintAuthority')||!Object.hasOwn(i,'freezeAuthority')){
      result.error='INCOMPLETE_MINT_FIELDS';return done();
    }
    result.mint_slot=a.context.slot;result.decimals=i.decimals;result.token_program=v.owner;
    if(v.owner===TOKEN_2022){
      // Absence of parsed extensions is not evidence of an empty extension list.
      const extensions=i.extensions===undefined&&v.space===82?[]:i.extensions;
      result.extension_diagnostic={space:v.space??null,parsed:Array.isArray(extensions),names:Array.isArray(extensions)?extensions.map(e=>e?.extension):null};
      const e=evaluateExtensions(extensions);
      if(e.unknown){result.error='T22_EXTENSIONS_UNPARSED';return done();}
      result.warnings=e.warnings;
      if(e.blocked.length){result.risk='FAIL';result.checks.push(...e.blocked);return done();}
      result.checks.push('T22_METADATA_ONLY_EXTENSIONS');
    }
    if(i.mintAuthority!==null||i.freezeAuthority!==null){
      result.risk='FAIL';result.checks.push('ACTIVE_MINT_OR_FREEZE_AUTHORITY');return done();
    }
    result.checks.push('NO_MINT_OR_FREEZE_AUTHORITY');
    if(!configured){result.error='HOLDER_PROVIDER_REQUIRED';result.retryable=false;return done();}
    const h=await rpc('getTokenLargestAccounts',[address,{commitment:'finalized'}],fetcher,url);
    if(Math.abs(h.context.slot-a.context.slot)>150||!Array.isArray(h.value)||!h.value.length||
      h.value.length>20||h.value.some(x=>!MINT.test(x.address??'')||!amount(x.amount)||x.decimals!==i.decimals)||
      new Set(h.value.map(x=>x.address)).size!==h.value.length)throw Error('INVALID_OR_UNSYNCED_HOLDER_RESPONSE');
    const supply=BigInt(i.supply), balances=h.value.map(x=>BigInt(x.amount)).sort((x,y)=>x>y?-1:x<y?1:0);
    const sum=balances.reduce((x,y)=>x+y,0n);
    if(sum>supply)throw Error('INCONSISTENT_SUPPLY');
    result.holder_slot=h.context.slot;
    result.top_account_bps=Number(balances[0]*10000n/supply);
    result.top_accounts_bps=Number(sum*10000n/supply);
    if(balances[0]*100n>supply*20n||sum*100n>supply*65n){
      result.risk='FAIL';result.checks.push('ACCOUNT_CONCENTRATION_LIMIT');return done();
    }
    result.checks.push('ACCOUNT_CONCENTRATION_LIMIT_MET');
    result.risk='PASS';
    result.limitations='Conservative experimental account limits; pool accounts not excluded, wallet clustering, LP ownership, program behavior and actual sellability not established.';
    return done();
  }catch(e){const m=String(e.message);result.error=/RPC HTTP 429 getTokenLargestAccounts/.test(m)?'HOLDER_PROVIDER_RATE_LIMIT':m;result.retryable=/RPC HTTP 429|RPC HTTP 5|RPC_NETWORK/.test(m);return done();}
}

 // Identity only: no holder lookup, no risk clearance, no secret in output.
export async function inspectMintIdentity(address,fetcher=fetch,clock=Date.now,{heliusKey=process.env.R32_HELIUS_API_KEY}={}){
 const result={chain:'solana',address,identity:'UNKNOWN',source:null,slot:null,error:null};
 const done=()=>({...result,observed_at:new Date(clock()).toISOString()});
 if(!validMintAddress(address)){result.error='INVALID_MINT';return done();}
 const configured=typeof heliusKey==='string'&&heliusKey.trim().length>0;
 const url=configured?'https://mainnet.helius-rpc.com/?'+new URLSearchParams({'api-key':heliusKey.trim()}):RPC;
 result.source=configured?'HELIUS_RPC':'PUBLIC_RPC';
 try{
  const a=await rpc('getAccountInfo',[address,{encoding:'jsonParsed',commitment:'confirmed'}],fetcher,url);
  if(a.context.slot<=0||!Object.hasOwn(a,'value')){result.error='RPC_MALFORMED_RESPONSE';return done();}
  result.slot=a.context.slot;
  const v=a.value;
  if(v===null){result.identity='INVALID';result.error='MINT_ACCOUNT_MISSING';return done();}
  if(!v||typeof v!=='object'||!validMintAddress(v.owner)){result.error='RPC_MALFORMED_RESPONSE';return done();}
  if(v.owner!==SPL&&v.owner!==TOKEN_2022){result.identity='INVALID';result.error='UNSUPPORTED_TOKEN_PROGRAM';return done();}
  const p=v.data?.parsed,i=p?.info;
  if(typeof p?.type!=='string'){result.error='MINT_PARSE_UNAVAILABLE';return done();}
  if(p.type!=='mint'||i?.isInitialized===false){result.identity='INVALID';result.error='INVALID_PARSED_MINT';return done();}
  if(i?.isInitialized!==true||!Number.isInteger(i.decimals)||i.decimals<0||i.decimals>255||!amount(i.supply)){
   result.error='INCOMPLETE_MINT_FIELDS';return done();
  }
  result.identity='VERIFIED';result.token_program=v.owner;result.decimals=i.decimals;return done();
 }catch(e){
  const m=String(e?.message??'');
  result.error=/RPC HTTP 429/.test(m)?'RPC_RATE_LIMIT':/RPC HTTP 401|RPC HTTP 403/.test(m)?'RPC_AUTH':/RPC_NETWORK|RPC HTTP 5/.test(m)?'RPC_UNAVAILABLE':'RPC_ERROR';
  result.retryable=['RPC_RATE_LIMIT','RPC_UNAVAILABLE'].includes(result.error);return done();
 }
}
