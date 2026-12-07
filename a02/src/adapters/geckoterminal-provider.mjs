import {requestJson,asNumber,asInteger} from "./provider-http.mjs";
import {mapGeckoTerminalChain} from "./chain-mapping.mjs";
import {selectTracking} from "./tracking.mjs";
import {geckoDexId} from "./pool-venue.mjs";

const BASE="https://api.geckoterminal.com/api/v2";
function isoNow(clock){const value=clock();const d=value instanceof Date?value:new Date(value);if(!Number.isFinite(d.getTime()))throw new TypeError("PROVIDER_CLOCK_INVALID");return d.toISOString();}
function comparableAddress(chainId,value){const s=String(value??"").trim();return chainId.startsWith("eip155:")?s.toLowerCase():s;}
function quality(value){return value===null||value===undefined?"DATENFELD_FEHLT":"SUPPORTED";}

export class GeckoTerminalProvider{
  constructor({fetchImpl=globalThis.fetch,rateLimiter=null,clock=()=>new Date(),timeoutMs=12000,maxPools=20,maxTracked=3,chainMap={}}={}){
    this.providerId="geckoterminal";this.fetchImpl=fetchImpl;this.rateLimiter=rateLimiter;this.clock=clock;
    this.timeoutMs=timeoutMs;this.maxPools=maxPools;this.maxTracked=maxTracked;this.chainMap=chainMap;this.lastReport=null;
  }
  async getHealth(){return{status:"AVAILABLE",source_id:this.providerId,authentication:"PUBLIC",network_probe:"ON_FIRST_REQUEST"};}
  getLastReport(){return this.lastReport??{};}
  async getMarketSnapshots({requested_at,tracked_candidates=[]}={}){
    this.lastReport=null;
    const report={provider_id:this.providerId,status:"STARTED",discovery_scope:"global_new_pools_page_1",pools_received:0,pools_used:0,snapshots_created:0,
      unmapped_network_ids:[],missing_base_token_count:0,missing_price_count:0,issues:[],quota:[],data_fields:{
        price_usd:"SUPPORTED_IF_RETURNED",liquidity_usd:"SUPPORTED_IF_RETURNED",volume_5m_usd:"SUPPORTED_IF_RETURNED",
        buys_5m:"SUPPORTED_IF_RETURNED",sells_5m:"SUPPORTED_IF_RETURNED",unique_buyers_5m:"SUPPORTED_IF_RETURNED",
        unique_sellers_5m:"SUPPORTED_IF_RETURNED",unique_addresses_5m:"DATENFELD_FEHLT",observation_time_basis:"REQUEST_STARTED_AT"
      }};
    const get=url=>requestJson({url,fetchImpl:this.fetchImpl,timeoutMs:this.timeoutMs,rateLimiter:this.rateLimiter,sourceId:"geckoterminal:public",limitPerMinute:8,headers:{accept:"application/json;version=20230203"},clock:this.clock});
    const best=new Map();let firstError=null;
    const consume=(response,expected=null)=>{
    if(response.quota)report.quota.push(response.quota);
    const pools=response.data?.data;
    if(!Array.isArray(pools))throw Object.assign(new Error("GECKOTERMINAL_POOLS_INVALID"),{code:"INVALID_RESPONSE"});
    if(!expected)report.pools_received=pools.length;
    const included=new Map((Array.isArray(response.data.included)?response.data.included:[]).map(x=>[x.id,x]));
    for(const pool of pools.slice(0,this.maxPools)){
      const attrs=pool?.attributes??{},relations=pool?.relationships??{};
      const baseId=relations.base_token?.data?.id;
      const baseToken=included.get(baseId);
      const rawNetwork=String(relations.network?.data?.id??String(pool?.id??"").split("_")[0]??"").toLowerCase();
      const chainId=mapGeckoTerminalChain(rawNetwork,this.chainMap);
      if(!chainId){if(rawNetwork&&!report.unmapped_network_ids.includes(rawNetwork))report.unmapped_network_ids.push(rawNetwork);continue;}
      const address=String(baseToken?.attributes?.address??"").trim();
      if(!address){report.missing_base_token_count++;continue;}
      if(expected&&(chainId!==expected.chainId||comparableAddress(chainId,address)!==comparableAddress(chainId,expected.address)))continue;
      if(!expected)report.pools_used++;
      const price=asNumber(attrs.base_token_price_usd);
      if(price===null||price<=0){report.missing_price_count++;continue;}
      const tx=attrs.transactions?.m5??{},volume=attrs.volume_usd??{};
      const buys=asInteger(tx.buys),sells=asInteger(tx.sells);
      const buyers=asInteger(tx.buyers),sellers=asInteger(tx.sellers);
      const liquidity=asNumber(attrs.reserve_in_usd);
      const dexId=typeof attrs.address==="string"&&attrs.address.trim()?geckoDexId(relations):undefined;
      const snapshot={
        chain_id:chainId,contract_address:address,observed_at:response.requested_at,received_at:response.received_at,
        source_id:this.providerId,price_usd:price,
        ...(typeof attrs.address==="string"?{pool_address:attrs.address}:{}),
        ...(dexId?{dex_id:dexId}:{}),
        ...(liquidity!==null?{liquidity_usd:liquidity}:{}),
        ...(asNumber(volume.m5)!==null?{volume_5m_usd:asNumber(volume.m5)}:{}),
        ...(asNumber(volume.h1)!==null?{volume_1h_usd:asNumber(volume.h1)}:{}),
        ...(buys!==null?{buys_5m:buys}:{}),...(sells!==null?{sells_5m:sells}:{}),
        ...(buyers!==null?{unique_buyers_5m:buyers}:{}),...(sellers!==null?{unique_sellers_5m:sellers}:{}),
        ...(asNumber(attrs.market_cap_usd)!==null?{market_cap_usd:asNumber(attrs.market_cap_usd)}:{}),
        data_quality:{observation_time_basis:"REQUEST_STARTED_AT",buys_5m:quality(buys),sells_5m:quality(sells),
          unique_buyers_5m:quality(buyers),unique_sellers_5m:quality(sellers),unique_addresses_5m:"DATENFELD_FEHLT"}
      };
      const key=chainId+":"+comparableAddress(chainId,address),old=best.get(key);
      if(!old||(snapshot.liquidity_usd??0)>(old.liquidity_usd??0))best.set(key,snapshot);
    }
    if(!expected&&pools.length>this.maxPools)report.issues.push("POOL_LIMIT_APPLIED");
    };
    try{consume(await get(BASE+"/networks/new_pools?page=1&include=base_token,quote_token,network,dex"));}
    catch(error){firstError=error;report.issues.push("DISCOVERY:"+(error.code??"FAILED"));if(!tracked_candidates.length)throw error;}
    const tracked=selectTracking({candidates:tracked_candidates,providerId:this.providerId,exclude:new Set(best.keys()),limit:this.maxTracked,chainMap:this.chainMap,nowMs:Date.parse(isoNow(this.clock))});
    report.tracking={eligible:tracked.eligible,deferred:tracked.deferred,priority_selected:tracked.priority_selected,rotation_selected:tracked.rotation_selected,attempted:[],covered:[]};
    for(const item of tracked.selected){
      report.tracking.attempted.push({asset_id:item.asset_id,attempted_at:isoNow(this.clock)});
      try{consume(await get(BASE+"/networks/"+encodeURIComponent(item.rawChain)+"/tokens/"+encodeURIComponent(item.address)+"/pools?include=base_token,quote_token,network,dex"),item);}
      catch(error){firstError??=error;report.issues.push("TOKEN_LOOKUP:"+item.rawChain+":"+(error.code??"FAILED"));if(error.code==="RATE_LIMITED")break;}
    }
    const snapshots=[...best.values()];report.tracking.covered=[...best.keys()];
    report.snapshots_created=snapshots.length;
    report.status=report.issues.length||report.unmapped_network_ids.length||report.missing_base_token_count||report.missing_price_count||report.tracking.attempted.some(x=>!best.has(x.asset_id))?"PARTIAL":(snapshots.length?"AVAILABLE":"EMPTY");
    if(report.unmapped_network_ids.length)report.issues.push("UNMAPPED_NETWORK_IDS");
    if(report.missing_base_token_count)report.issues.push("BASE_TOKEN_ADDRESS_MISSING");
    if(report.missing_price_count)report.issues.push("PRICE_FIELD_MISSING");
    this.lastReport=report;
    if(!snapshots.length&&firstError)throw firstError;
    return snapshots;
  }
}
