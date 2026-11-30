// Synthetic test data only. No fallback to a network transport.
export const FIXTURE_MINT="FixtureMint";
export async function fixtureFetch(input,options={}){
 const u=new URL(String(input)),method=options.method??"GET";
 const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json"}});
 if(method==="GET"&&u.hostname==="api.dexscreener.com"){
  if(u.pathname==="/token-profiles/latest/v1")return reply([{chainId:"solana",tokenAddress:FIXTURE_MINT}]);
  if(u.pathname==="/tokens/v1/solana/"+FIXTURE_MINT)return reply([{chainId:"solana",baseToken:{address:FIXTURE_MINT},priceUsd:"1",liquidity:{usd:10000},volume:{m5:500,h1:1000},txns:{m5:{buys:8,sells:3}}}]);
 }
 if(method==="GET"&&u.hostname==="api.geckoterminal.com"&&u.pathname==="/api/v2/networks/new_pools"){
  return reply({data:[{id:"solana_FixturePool",attributes:{base_token_price_usd:"1",reserve_in_usd:"10000",volume_usd:{m5:"500"},transactions:{m5:{buys:8,sells:3,buyers:5,sellers:2}}},relationships:{network:{data:{id:"solana"}},base_token:{data:{id:"solana_"+FIXTURE_MINT}}}}],included:[{id:"solana_"+FIXTURE_MINT,attributes:{address:FIXTURE_MINT}}]});
 }
 if(method==="POST"&&u.hostname==="mainnet.helius-rpc.com"){
  const rpc=JSON.parse(options.body);let result;
  switch(rpc.method){
   case "getSlot":result=42;break;
   case "getTokenSupply":result={value:{amount:"1000",decimals:0,uiAmount:1000}};break;
   case "getAsset":result={content:{metadata:{name:"Fixture",symbol:"FIX"}}};break;
   case "getTokenAccounts":result={token_accounts:rpc.params.page===1?[{address:"FixtureAccount",owner:"FixtureOwner",amount:"1000"}]:[]};break;
   default:throw Error("OFFLINE_RPC_NOT_ALLOWLISTED");
  }
  return reply({jsonrpc:"2.0",id:rpc.id,result});
 }
 if(method==="GET"&&u.hostname==="api.github.com"){
  if(u.pathname==="/repos/127027/Sniperbot-/git/ref/heads/r32-data")return reply({object:{sha:"a".repeat(40)}});
  if(u.pathname.startsWith("/repos/127027/Sniperbot-/contents/")&&u.searchParams.get("ref")==="r32-data"){
   if(u.pathname.endsWith("/catalog/candidates.json")||u.pathname.endsWith("/portfolio/holdings.json"))return reply({type:"file",encoding:"base64",content:Buffer.from("{}").toString("base64"),sha:"b".repeat(40)});
   return reply({message:"Fixture missing"},404);
  }
 }
 throw Error("OFFLINE_REQUEST_NOT_ALLOWLISTED");
}
