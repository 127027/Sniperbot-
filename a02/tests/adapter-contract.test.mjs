import test from "node:test";
import assert from "node:assert/strict";
import {ChainRegistry} from "../src/adapters/chain-registry.mjs";

const fake=(chainId)=>({
 chainId,
 async getHealth(){return{health:"AVAILABLE"};},
 async getCapabilities(){return{token_info:"SUPPORTED",holders:"UNAVAILABLE"};},
 async getTokenInfo(address){return{chain_id:chainId,contract_address:address};},
 async getHolders(){return{status:"UNAVAILABLE",holders:null,reason:"fixture"};}
});

test("second chain adapter registers without modifying registry/core",()=>{
 const r=new ChainRegistry();r.register(fake("solana:mainnet-beta"));r.register(fake("eip155:8453"));
 assert.deepEqual(r.list(),["eip155:8453","solana:mainnet-beta"]);assert.equal(r.get("eip155:8453").chainId,"eip155:8453");
});
test("duplicate chain and incomplete adapter are rejected",()=>{
 const r=new ChainRegistry();r.register(fake("eip155:1"));assert.throws(()=>r.register(fake("eip155:1")));
 assert.throws(()=>r.register({chainId:"eip155:10"}),/missing/i);
});
