import test from "node:test";
import assert from "node:assert/strict";
import {mapDexScreenerChain,mapGeckoTerminalChain} from "../src/adapters/chain-mapping.mjs";
import {evaluateTradeReadiness} from "../src/core/index.mjs";
test("verified provider mainnet slugs map to the documented EVM chain IDs",()=>{
 assert.equal(mapDexScreenerChain("elysium"),"eip155:99901");
 assert.equal(mapGeckoTerminalChain("monad"),"eip155:143");
 assert.equal(mapGeckoTerminalChain("arc"),"eip155:5042");
});
test("no testnet or unverified provider alias is guessed",()=>{
 assert.equal(mapDexScreenerChain("elysium-testnet"),null);
 assert.equal(mapGeckoTerminalChain("monad-testnet"),null);
 assert.equal(mapGeckoTerminalChain("arc-testnet"),null);
 assert.equal(mapDexScreenerChain("arc"),null);
});
test("incomplete holder evidence hard-blocks required holder capability",()=>{
 const r=evaluateTradeReadiness({chainHealth:"AVAILABLE",capabilities:{holders:"UNAVAILABLE",token_info:"SUPPORTED"},requiredCapabilities:["holders","token_info"]});
 assert.equal(r.eligible,false);assert.ok(r.reasons.includes("CAPABILITY_UNAVAILABLE:holders"));
});

test("Robinhood mainnet is supported by both provider maps, not testnet",()=>{assert.equal(mapDexScreenerChain("robinhood"),"eip155:4663");assert.equal(mapGeckoTerminalChain("robinhood"),"eip155:4663");assert.equal(mapDexScreenerChain("robinhood-testnet"),null);assert.equal(mapGeckoTerminalChain("robinhood-testnet"),null);});
