import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {ChainRegistry} from "../adapters/chain-registry.mjs";
import {MarketProviderRegistry} from "../adapters/provider-registry.mjs";
import {SourceRateLimiter} from "../adapters/source-rate-limiter.mjs";
import {DexScreenerProvider} from "../adapters/dexscreener-provider.mjs";
import {GeckoTerminalProvider} from "../adapters/geckoterminal-provider.mjs";
import {HeliusSolanaAdapter} from "../adapters/helius-solana-adapter.mjs";
import {MarketCollector} from "./index.mjs";
const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(await readFile(path.resolve(here,"../../config/defaults.json"),"utf8"));
const dataDir=path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
const rateLimiter=new SourceRateLimiter({dataDir});
const providerRegistry=new MarketProviderRegistry();
providerRegistry.register(new DexScreenerProvider({rateLimiter,maxTracked:config.runtime?.dexscreener_tracked_per_run??60}));
providerRegistry.register(new GeckoTerminalProvider({rateLimiter,maxTracked:config.runtime?.geckoterminal_tracked_per_run??3}));
const chainRegistry=new ChainRegistry();
chainRegistry.register(new HeliusSolanaAdapter({apiKey:process.env[config.helius?.api_key_env??"R32_HELIUS_API_KEY"],rateLimiter,
 requestsPerMinute:config.helius?.requests_per_minute??60,tokenChecksPerHour:config.helius?.token_checks_per_hour??12,maxHolderPages:config.helius?.max_holder_pages??3,pageSize:config.helius?.holder_page_size??1000}));
const collector=new MarketCollector({providerRegistry,chainRegistry,transport:new GitHubDataTransport(),dataDir,config});
const interval=(config.runtime?.collector_interval_seconds??60)*1000;
let stop=false;process.once("SIGINT",()=>{stop=true;});process.once("SIGTERM",()=>{stop=true;});
console.log(JSON.stringify({process:"collector",status:"STARTING",mode:"PAPER_ONLY",provider_ids:providerRegistry.ids(),chain_ids:chainRegistry.list(),
 helius_key_configured:Boolean(process.env[config.helius?.api_key_env??"R32_HELIUS_API_KEY"])}));
while(!stop){try{console.log(JSON.stringify(await collector.runOnce()));}catch(e){console.error(JSON.stringify({process:"collector",status:"ERROR",code:e.code??"COLLECTOR_ERROR",message:e.message}));}if(!stop)await new Promise(r=>setTimeout(r,interval));}
console.log(JSON.stringify({process:"collector",status:"STOPPED"}));
