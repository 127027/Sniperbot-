import path from "node:path";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {GitHubDataTransport} from "../adapters/github-data-transport.mjs";
import {ChainRegistry} from "../adapters/chain-registry.mjs";
import {MarketProviderRegistry} from "../adapters/provider-registry.mjs";
import {MarketCollector} from "./index.mjs";
const here=path.dirname(fileURLToPath(import.meta.url));
const config=JSON.parse(await readFile(path.resolve(here,"../../config/defaults.json"),"utf8"));
const dataDir=path.resolve(process.cwd(),config.runtime?.data_directory??".a02-data");
const collector=new MarketCollector({providerRegistry:new MarketProviderRegistry(),chainRegistry:new ChainRegistry(),transport:new GitHubDataTransport(),dataDir,config});
const interval=(config.runtime?.collector_interval_seconds??60)*1000;
let stop=false;process.once("SIGINT",()=>{stop=true;});process.once("SIGTERM",()=>{stop=true;});
console.log(JSON.stringify({process:"collector",status:"STARTING",mode:"PAPER_ONLY",provider_ids:[]}));
while(!stop){try{console.log(JSON.stringify(await collector.runOnce()));}catch(e){console.error(JSON.stringify({process:"collector",status:"ERROR",code:e.code??"COLLECTOR_ERROR",message:e.message}));}if(!stop)await new Promise(r=>setTimeout(r,interval));}
console.log(JSON.stringify({process:"collector",status:"STOPPED"}));
