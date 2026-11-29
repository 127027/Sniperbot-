import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMint,evaluateExtensions,TOKEN_2022,RISK_SCOPE} from './risk.mjs';
const a='A'.repeat(32),now=1795876980000;
const metadata=[{extension:'metadataPointer',state:{authority:null,metadataAddress:a}},{extension:'tokenMetadata',state:{mint:a,updateAuthority:null}}];
const fixture=(extensions,owner=TOKEN_2022)=>async(u,o)=>{
 const method=JSON.parse(o.body).method;
 const value=method==='getAccountInfo'?{owner,space:250,data:{parsed:{type:'mint',info:{isInitialized:true,supply:'10000',decimals:6,mintAuthority:null,freezeAuthority:null,extensions}}}}:
 [{address:'B'.repeat(32),amount:'1000',decimals:6}];
 return {ok:true,json:async()=>({result:{context:{slot:100},value}})};
};
test('metadata-only Token-2022 can pass scoped checks, no claim of general safety',async()=>{
 const r=await inspectMint(a,fixture(metadata),()=>now,{heliusKey:'fixture-only'});assert.equal(r.risk,'PASS');assert.equal(r.scope,RISK_SCOPE);
});
test('all transfer affecting or unknown extensions fail closed',async()=>{
 for(const extension of ['transferFeeConfig','transferHook','permanentDelegate','defaultAccountState','nonTransferable','pausableConfig','mintCloseAuthority','confidentialTransferMint','futureExtension']){
  const r=await inspectMint(a,fixture([{extension,state:{}}]),()=>now,{heliusKey:'fixture-only'});assert.equal(r.risk,'FAIL',extension);
 }
});
test('unparsed, duplicated or incomplete extension evidence never passes',async()=>{
 for(const e of [undefined,null,[{extension:'metadataPointer',state:{}}],[metadata[0],metadata[0]]]){
  assert.equal((await inspectMint(a,fixture(e),()=>now,{heliusKey:'fixture-only'})).risk,'UNKNOWN');
 }
 assert.equal(evaluateExtensions([]).unknown,false);
});

test('without configured holder provider no unsupported call and no PASS',async()=>{
 let calls=0;const f=fixture(metadata);
 const r=await inspectMint(a,async(u,o)=>{calls++;assert.equal(u,'https://api.mainnet-beta.solana.com');return f(u,o)},()=>now,{heliusKey:''});
 assert.equal(r.error,'HOLDER_PROVIDER_REQUIRED');assert.equal(r.risk,'UNKNOWN');assert.equal(calls,1);
});
test('configured key sent only to fixed Helius endpoint, never in returned errors',async()=>{
 const key='fixture-secret';let calls=0;const f=fixture(metadata);
 const r=await inspectMint(a,async(u,o)=>{calls++;assert.equal(new URL(u).hostname,'mainnet.helius-rpc.com');assert.equal(new URL(u).searchParams.get('api-key'),key);if(calls===2)throw Error(u);return f(u,o)},()=>now,{heliusKey:key});
 assert.equal(r.risk,'UNKNOWN');assert.equal(JSON.stringify(r).includes(key),false);assert.equal(r.error,'RPC_NETWORK getTokenLargestAccounts');
});

const mint='GXjSWDoMQkDEbhon9ALxz8chUUsVKg3x8V3NajjDpump';
test('identity-only confirmed RPC uses one call and never grants risk clearance',async()=>{
 const {inspectMintIdentity}=await import('./risk.mjs');let calls=0;
 const r=await inspectMintIdentity(mint,async(u,o)=>{
  calls++;assert.equal(new URL(u).searchParams.get('api-key'),'fixture-secret');
  const q=JSON.parse(o.body);assert.equal(q.method,'getAccountInfo');assert.equal(q.params[1].commitment,'confirmed');
  return fixture(metadata)(u,o);
 },()=>now,{heliusKey:'fixture-secret'});
 assert.equal(calls,1);assert.equal(r.identity,'VERIFIED');assert.equal(r.slot,100);
 assert.equal(r.source,'HELIUS_RPC');assert.equal(Object.hasOwn(r,'risk'),false);assert.equal(JSON.stringify(r).includes('fixture-secret'),false);
});
test('identity distinguishes explicit missing account from malformed response and outage',async()=>{
 const {inspectMintIdentity}=await import('./risk.mjs');
 const run=fetcher=>inspectMintIdentity(mint,fetcher,()=>now,{heliusKey:'fixture-secret'});
 const reply=value=>async()=>({ok:true,json:async()=>({result:{context:{slot:100},value}})});
 assert.equal((await run(reply(null))).identity,'INVALID');
 assert.equal((await run(reply(undefined))).identity,'UNKNOWN');
 assert.equal((await run(reply({owner:TOKEN_2022,data:{}}))).identity,'UNKNOWN');
 for(const status of [429,401,503])assert.equal((await run(async()=>({ok:false,status}))).identity,'UNKNOWN');
 const err=await run(async u=>{throw Error(u)});assert.equal(err.identity,'UNKNOWN');assert.equal(JSON.stringify(err).includes('fixture-secret'),false);
});
test('valid mint with active authority remains identity VERIFIED, not trade risk PASS',async()=>{
 const {inspectMintIdentity}=await import('./risk.mjs');
 const f=async()=>({ok:true,json:async()=>({result:{context:{slot:100},value:{owner:TOKEN_2022,space:250,data:{parsed:{type:'mint',info:{isInitialized:true,supply:'10000',decimals:6,mintAuthority:mint,freezeAuthority:null,extensions:metadata}}}}}})});
 assert.equal((await inspectMintIdentity(mint,f,()=>now,{heliusKey:'fixture'})).identity,'VERIFIED');
 assert.equal((await inspectMint(mint,f,()=>now,{heliusKey:'fixture'})).risk,'FAIL');
});
