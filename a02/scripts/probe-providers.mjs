import path from "node:path";
import {readFile,mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import {fixtureFetch,FIXTURE_MINT} from "../src/adapters/probe-fixtures.mjs";
import {fileURLToPath} from "node:url";
import {SourceRateLimiter} from "../src/adapters/source-rate-limiter.mjs";
import {DexScreenerProvider} from "../src/adapters/dexscreener-provider.mjs";
import {GeckoTerminalProvider} from "../src/adapters/geckoterminal-provider.mjs";
import {HeliusSolanaAdapter} from "../src/adapters/helius-solana-adapter.mjs";
const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(await readFile(path.resolve(here,"../config/defaults.json"),"utf8"));
const flag=process.env.R32_PROBE_OFFLINE;
if(flag!==undefined&&flag!==""&&flag!=="0"&&flag!=="1")throw Error("INVALID_R32_PROBE_OFFLINE");
const offline=flag==="1";
const dataDir=offline?await mkdtemp(path.join(os.tmpdir(),"a02-provider-fixture-")):path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
try{
const rateLimiter=new SourceRateLimiter({dataDir});
const transportOptions=offline?{fetchImpl:fixtureFetch}:{};
const output={mode:offline?"OFFLINE_FIXTURE_PROVIDER_PROBE":"READ_ONLY_PROVIDER_PROBE",network_access:offline?"DISABLED":"LIVE",generated_at:new Date().toISOString(),providers:[]};
const providers=[new DexScreenerProvider({rateLimiter,...transportOptions}),new GeckoTerminalProvider({rateLimiter,...transportOptions})];
for(const provider of providers){
 try{
  const health=await provider.getHealth();
  const snapshots=await provider.getMarketSnapshots({requested_at:new Date().toISOString()});
  output.providers.push({provider_id:provider.providerId,health,status:provider.getLastReport()?.status??"UNKNOWN",
   snapshots_received:snapshots.length,report:provider.getLastReport()});
 }catch(error){output.providers.push({provider_id:provider.providerId,status:error.code??"FAILED",reason:error.code??"PROVIDER_PROBE_FAILED"});}
}
const helius=new HeliusSolanaAdapter({rateLimiter,...transportOptions,apiKey:offline?"fixture-key":process.env[config.helius?.api_key_env??"R32_HELIUS_API_KEY"],
 requestsPerMinute:config.helius?.requests_per_minute??60,tokenChecksPerHour:config.helius?.token_checks_per_hour??12,maxHolderPages:config.helius?.max_holder_pages??3,
 pageSize:config.helius?.holder_page_size??1000});
const heliusHealth=await helius.getHealth();
const heliusResult={provider_id:"helius-solana",health:heliusHealth,capabilities:await helius.getCapabilities()};
const mint=offline?FIXTURE_MINT:process.env.A02_HELIUS_PROBE_MINT;
if(mint&&heliusHealth.health==="AVAILABLE"){
 try{heliusResult.token_info=await helius.getTokenInfo(mint);heliusResult.holders=await helius.getHolders(mint);}
 catch(error){heliusResult.token_probe_status=error.code??"FAILED";}
}else{
 const state=mint?"NOT_TESTED_HELIUS_UNAVAILABLE":"NOT_TESTED_A02_HELIUS_PROBE_MINT_NOT_SET";
 heliusResult.token_info_status=state;heliusResult.holders_status=state;
}
heliusResult.capabilities=await helius.getCapabilities();
heliusResult.quota=helius.getQuotaReport();output.providers.push(heliusResult);
console.log(JSON.stringify(output,null,2));
const bad=new Set(["UNAVAILABLE","RATE_LIMITED","TIMEOUT","FAILED","INVALID_RESPONSE"]);
const failed=output.providers.some(x=>bad.has(x.status)||bad.has(x.token_probe_status)||bad.has(x.token_info?.status)||bad.has(x.holders?.status)||
 (x.health?.health==="UNAVAILABLE"&&x.health?.status!=="NOT_CONFIGURED"));
process.exitCode=failed?1:0;

}finally{if(offline)await rm(dataDir,{recursive:true,force:true});}
