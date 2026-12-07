import path from "node:path";
import {workerLifecycle} from "./worker-lifecycle.mjs";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {writeJsonAtomic} from "../storage/index.mjs";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {ChainRegistry} from "../adapters/chain-registry.mjs";
import {MarketProviderRegistry} from "../adapters/provider-registry.mjs";
import {SourceRateLimiter} from "../adapters/source-rate-limiter.mjs";
import {DexScreenerProvider} from "../adapters/dexscreener-provider.mjs";
import {GeckoTerminalProvider} from "../adapters/geckoterminal-provider.mjs";
import {HeliusSolanaAdapter} from "../adapters/helius-solana-adapter.mjs";
import {MarketCollector} from "./index.mjs";
import {TargetedMarketRefresh} from "../adapters/targeted-market-refresh.mjs";

const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(await readFile(path.resolve(here,"../../config/defaults.json"),"utf8"));
const dataDir=path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
const statusPath=path.join(dataDir,"status","collector.json");
const rateLimiter=new SourceRateLimiter({dataDir});
const providerRegistry=new MarketProviderRegistry();
providerRegistry.register(new DexScreenerProvider({rateLimiter,maxTracked:config.runtime?.dexscreener_tracked_per_run??60}));
providerRegistry.register(new GeckoTerminalProvider({rateLimiter,maxTracked:config.runtime?.geckoterminal_tracked_per_run??3}));
const chainRegistry=new ChainRegistry();
const totalTokenChecks=config.helius?.token_checks_per_hour??12;
const reserve=config.helius?.research_reserved_token_checks_per_hour??4;
if(!Number.isSafeInteger(totalTokenChecks)||totalTokenChecks<1||!Number.isSafeInteger(reserve)||reserve<0)throw Error("HELIUS_QUOTA_CONFIG_INVALID");
// Same shared on-disk limiter key: collector cannot consume the reserved slots.
const collectorTokenChecks=Math.max(0,totalTokenChecks-reserve);
const collectorConfig={...config,runtime:{...config.runtime,chain_checks_per_run:collectorTokenChecks===0?0:config.runtime?.chain_checks_per_run??1}};
chainRegistry.register(new HeliusSolanaAdapter({apiKey:process.env[config.helius?.api_key_env??"R32_HELIUS_API_KEY"],rateLimiter,
 requestsPerMinute:config.helius?.requests_per_minute??60,tokenChecksPerHour:Math.max(1,collectorTokenChecks),maxHolderPages:config.helius?.max_holder_pages??3,pageSize:config.helius?.holder_page_size??1000}));
const collector=new MarketCollector({providerRegistry,chainRegistry,transport:new GitHubDataTransport({catalogCacheDir:path.join(dataDir,"cache","catalog-blobs")}),dataDir,config:collectorConfig,opportunityRefresher:new TargetedMarketRefresh({rateLimiter,maxTargets:config.runtime?.research_target_count??3})});
const interval=(config.runtime?.collector_interval_seconds??60)*1000;
const timestamp=()=>new Date().toISOString();
let stop=false;
const beat=workerLifecycle(()=>{stop=true;});

async function persistFailure(error){
 const code=error?.code??"COLLECTOR_ERROR";
 const message=typeof error?.message==="string"?error.message:"COLLECTOR_FAILED";
 const state={process:"collector",status:"ERROR",mode:"PAPER_ONLY",generated_at:timestamp(),
  last_error:{code,message,http_status:error?.status??null,details:error?.details??null},retry_in_seconds:Math.round(interval/1000)};
 await writeJsonAtomic(statusPath,state);
 return state;
}

await writeJsonAtomic(statusPath,{process:"collector",status:"STARTING",mode:"PAPER_ONLY",generated_at:timestamp(),
 provider_ids:providerRegistry.ids(),chain_ids:chainRegistry.list()});
console.log(JSON.stringify({process:"collector",status:"STARTING",mode:"PAPER_ONLY",provider_ids:providerRegistry.ids(),chain_ids:chainRegistry.list(),
 helius_key_configured:Boolean(process.env[config.helius?.api_key_env??"R32_HELIUS_API_KEY"])}));

while(!stop){
 beat("CHECKING");
 try{
  const result=await collector.runOnce();
  console.log(JSON.stringify(result));
  console.log(JSON.stringify({
   process:"collector",event:"MARKET_CYCLE_SUMMARY",generated_at:result.generated_at,status:result.status,
   snapshots_accepted:result.snapshots_accepted,publication_status:result.publication_status,
   publication_commit:result.publication?.commitSha??null,
   rebased_after_ref_conflict:result.publication?.rebased_after_ref_conflict===true,
   error_code:result.last_error?.code??null,http_status:result.last_error?.http_status??null
  }));
  beat(result.status??"PASS",result.last_error?.code??result.reason??null);
 }catch(error){
  beat("ERROR",error?.code??null);
  try{console.error(JSON.stringify(await persistFailure(error)));}
  catch(statusError){console.error(JSON.stringify({process:"collector",status:"ERROR",code:"STATUS_PERSIST_FAILED",message:statusError.message??"STATUS_PERSIST_FAILED"}));}
 }
 if(!stop)await new Promise(resolve=>setTimeout(resolve,interval));
}
await writeJsonAtomic(statusPath,{process:"collector",status:"STOPPED",mode:"PAPER_ONLY",generated_at:timestamp()});
console.log(JSON.stringify({process:"collector",status:"STOPPED"}));
