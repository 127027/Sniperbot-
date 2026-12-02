// Provider-specific mainnet slugs; evidence in docs/A02-P0-P1-HOLDER-COVERAGE.md.
const DEXSCREENER=Object.freeze({
  elysium:"eip155:99901",robinhood:"eip155:4663",
  solana:"solana:mainnet-beta",ethereum:"eip155:1",eth:"eip155:1",bsc:"eip155:56",base:"eip155:8453",
  arbitrum:"eip155:42161",polygon:"eip155:137",optimism:"eip155:10",avalanche:"eip155:43114",avax:"eip155:43114",
  fantom:"eip155:250",linea:"eip155:59144",scroll:"eip155:534352",zksync:"eip155:324",mantle:"eip155:5000",
  blast:"eip155:81457",gnosis:"eip155:100",celo:"eip155:42220",cronos:"eip155:25",moonbeam:"eip155:1284",
  moonriver:"eip155:1285",opbnb:"eip155:204",mode:"eip155:34443",fraxtal:"eip155:252",sonic:"eip155:146",
  sei:"eip155:1329",sui:"sui:mainnet",aptos:"aptos:mainnet",ton:"ton:mainnet",tron:"tron:mainnet",
  near:"near:mainnet",starknet:"starknet:mainnet"
});
const GECKO=Object.freeze({
  monad:"eip155:143",arc:"eip155:5042",robinhood:"eip155:4663",
  solana:"solana:mainnet-beta",eth:"eip155:1",ethereum:"eip155:1",bsc:"eip155:56",base:"eip155:8453",
  arbitrum:"eip155:42161",polygon_pos:"eip155:137",optimism:"eip155:10",avax:"eip155:43114",
  fantom:"eip155:250",ftm:"eip155:250",linea:"eip155:59144",scroll:"eip155:534352",zksync:"eip155:324",
  mantle:"eip155:5000",blast:"eip155:81457",xdai:"eip155:100",gnosis:"eip155:100",celo:"eip155:42220",
  cronos:"eip155:25",moonbeam:"eip155:1284",moonriver:"eip155:1285",opbnb:"eip155:204",
  mode:"eip155:34443",fraxtal:"eip155:252",sonic:"eip155:146",sei:"eip155:1329",
  sui:"sui:mainnet",aptos:"aptos:mainnet",ton:"ton:mainnet",tron:"tron:mainnet",
  near:"near:mainnet",starknet:"starknet:mainnet"
});
export function mapDexScreenerChain(providerChainId,overrides={}){
  const key=String(providerChainId??"").toLowerCase();
  return overrides[key]??DEXSCREENER[key]??null;
}
export function mapGeckoTerminalChain(networkId,overrides={}){
  const key=String(networkId??"").toLowerCase();
  return overrides[key]??GECKO[key]??null;
}
export const PROVIDER_CHAIN_MAPS=Object.freeze({dexscreener:DEXSCREENER,geckoterminal:GECKO});
