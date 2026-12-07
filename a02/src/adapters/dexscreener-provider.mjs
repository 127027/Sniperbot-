import {requestJson,asNumber,asInteger} from "./provider-http.mjs";
import {mapDexScreenerChain} from "./chain-mapping.mjs";
import {selectTracking} from "./tracking.mjs";
import {normalizeDexId} from "./pool-venue.mjs";

const BASE="https://api.dexscreener.com";
function isoNow(clock){const d=clock() instanceof Date?clock():new Date(clock());if(!Number.isFinite(d.getTime()))throw new TypeError("PROVIDER_CLOCK_INVALID");return d.toISOString();}
function comparableAddress(chainId,value){const s=String(value??"").trim();return chainId.startsWith("eip155:")?s.toLowerCase():s;}
function liquidity(pair){return asNumber(pair?.liquidity?.usd)??0;}
function quality(value){return value===null||value===undefined?"DATENFELD_FEHLT":"SUPPORTED";}

export class DexScreenerProvider{
  constructor({fetchImpl=globalThis.fetch,rateLimiter=null,clock=()=>new Date(),timeoutMs=10000,maxProfiles=30,maxTracked=60,chainMap={}}={}){
    this.providerId="dexscreener";this.fetchImpl=fetchImpl;this.rateLimiter=rateLimiter;this.clock=clock;
    this.timeoutMs=timeoutMs;this.maxProfiles=maxProfiles;this.maxTracked=maxTracked;this.chainMap=chainMap;this.lastReport=null;
  }
  async getHealth(){return{status:"AVAILABLE",source_id:this.providerId,authentication:"PUBLIC",network_probe:"ON_FIRST_REQUEST"};}
  getLastReport(){return this.lastReport??{};}
  async #get(url,sourceId,limit){
    return requestJson({url,fetchImpl:this.fetchImpl,timeoutMs:this.timeoutMs,rateLimiter:this.rateLimiter,sourceId,limitPerMinute:limit,clock:this.clock});
  }
  async getMarketSnapshots({requested_at,tracked_candidates=[]}={}){
    this.lastReport=null;
    const report={provider_id:this.providerId,status:"STARTED",discovery_scope:"latest_token_profiles_only",profiles_received:0,profiles_used:0,pairs_received:0,snapshots_created:0,unmapped_chain_ids:[],missing_price_count:0,issues:[],quota:[],data_fields:{
      price_usd:"SUPPORTED",liquidity_usd:"SUPPORTED_IF_RETURNED",volume_5m_usd:"SUPPORTED_IF_RETURNED",buys_5m:"SUPPORTED_IF_RETURNED",sells_5m:"SUPPORTED_IF_RETURNED",
      unique_buyers_5m:"DATENFELD_FEHLT",unique_sellers_5m:"DATENFELD_FEHLT",unique_addresses_5m:"DATENFELD_FEHLT",observation_time_basis:"REQUEST_STARTED_AT"
    }};
    let profilesData=[],firstError=null;
    try{
      const profileResponse=await this.#get(BASE+"/token-profiles/latest/v1","dexscreener:profiles",55);
      if(profileResponse.quota)report.quota.push(profileResponse.quota);
      if(!Array.isArray(profileResponse.data))throw Object.assign(new Error("DEXSCREENER_PROFILES_INVALID"),{code:"INVALID_RESPONSE"});
      profilesData=profileResponse.data;
    }catch(error){firstError=error;report.issues.push("DISCOVERY:"+ (error.code??"FAILED"));if(!tracked_candidates.length)throw error;}
    report.profiles_received=profilesData.length;
    const profiles=[],seen=new Set();
    for(const item of profilesData){
      const rawChain=String(item.chainId??"").toLowerCase(),chainId=mapDexScreenerChain(rawChain,this.chainMap);
      if(!chainId){if(rawChain&&!report.unmapped_chain_ids.includes(rawChain))report.unmapped_chain_ids.push(rawChain);continue;}
      const address=String(item.tokenAddress??"").trim();if(!address)continue;
      const key=chainId+":"+comparableAddress(chainId,address);
      if(seen.has(key))continue;seen.add(key);profiles.push({rawChain,chainId,address});
    }
    const selected=profiles.slice(0,this.maxProfiles);report.profiles_used=selected.length;
    const tracked=selectTracking({candidates:tracked_candidates,providerId:this.providerId,exclude:new Set(selected.map(x=>x.chainId+":"+comparableAddress(x.chainId,x.address))),limit:this.maxTracked,chainMap:this.chainMap,nowMs:Date.parse(isoNow(this.clock))});
    report.tracking={eligible:tracked.eligible,deferred:tracked.deferred,priority_selected:tracked.priority_selected,rotation_selected:tracked.rotation_selected,attempted:[],covered:[]};
    for(const item of tracked.selected)selected.push(item);
    const groups=new Map();
    for(const profile of selected){if(!groups.has(profile.rawChain))groups.set(profile.rawChain,[]);groups.get(profile.rawChain).push(profile);}
    const best=new Map();
    for(const [rawChain,items] of groups){
      for(let offset=0;offset<items.length;offset+=30){
        const chunk=items.slice(offset,offset+30);
        const addresses=chunk.map(x=>encodeURIComponent(x.address)).join(",");
        let response;
        for(const item of chunk)report.tracking.attempted.push({asset_id:item.chainId+":"+comparableAddress(item.chainId,item.address),attempted_at:isoNow(this.clock)});
        try{
          response=await this.#get(BASE+"/tokens/v1/"+encodeURIComponent(rawChain)+"/"+addresses,"dexscreener:tokens",250);
          if(response.quota)report.quota.push(response.quota);
          if(!Array.isArray(response.data))throw Object.assign(new Error("DEXSCREENER_PAIRS_INVALID"),{code:"INVALID_RESPONSE"});
        }catch(error){firstError??=error;report.issues.push("TOKEN_LOOKUP:"+rawChain+":"+(error.code??"FAILED"));continue;}
        report.pairs_received+=response.data.length;
        for(const profile of chunk){
          const matches=response.data.filter(pair=>String(pair.chainId??"").toLowerCase()===rawChain&&comparableAddress(profile.chainId,pair.baseToken?.address)===comparableAddress(profile.chainId,profile.address));
          if(!matches.length)continue;
          const pair=matches.sort((a,b)=>liquidity(b)-liquidity(a))[0];
          const price=asNumber(pair.priceUsd);
          if(price===null||price<=0){report.missing_price_count++;continue;}
          const tx=pair.txns?.m5??{},vol=pair.volume??{};
          const buys=asInteger(tx.buys),sells=asInteger(tx.sells);
          const dexId=typeof pair.pairAddress==="string"&&pair.pairAddress.trim()?normalizeDexId(pair.dexId):undefined;
          const snapshot={
            chain_id:profile.chainId,contract_address:profile.address,observed_at:response.requested_at,received_at:response.received_at,
            source_id:this.providerId,price_usd:price,
            ...(typeof pair.pairAddress==="string"?{pool_address:pair.pairAddress}:{}),
            ...(dexId?{dex_id:dexId}:{}),
            ...(typeof pair.url==="string"?{source_url:pair.url}:{}),
            ...(asNumber(pair.liquidity?.usd)!==null?{liquidity_usd:asNumber(pair.liquidity.usd)}:{}),
            ...(asNumber(vol.m5)!==null?{volume_5m_usd:asNumber(vol.m5)}:{}),
            ...(asNumber(vol.h1)!==null?{volume_1h_usd:asNumber(vol.h1)}:{}),
            ...(buys!==null?{buys_5m:buys}:{}),...(sells!==null?{sells_5m:sells}:{}),
            ...(asNumber(pair.marketCap)!==null?{market_cap_usd:asNumber(pair.marketCap)}:{}),
            data_quality:{observation_time_basis:"REQUEST_STARTED_AT",buys_5m:quality(buys),sells_5m:quality(sells),
              unique_buyers_5m:"DATENFELD_FEHLT",unique_sellers_5m:"DATENFELD_FEHLT",unique_addresses_5m:"DATENFELD_FEHLT"}
          };
          const key=profile.chainId+":"+comparableAddress(profile.chainId,profile.address),old=best.get(key);
          if(!old||(snapshot.liquidity_usd??0)>(old.liquidity_usd??0))best.set(key,snapshot);
        }
      }
    }
    const snapshots=[...best.values()];
    report.tracking.covered=[...best.keys()];
    report.snapshots_created=snapshots.length;
    report.status=report.issues.length||report.unmapped_chain_ids.length||report.missing_price_count||snapshots.length<selected.length?"PARTIAL":(snapshots.length?"AVAILABLE":"EMPTY");
    if(profiles.length>report.profiles_used)report.issues.push("PROFILE_LIMIT_APPLIED");
    if(report.unmapped_chain_ids.length)report.issues.push("UNMAPPED_CHAIN_IDS");
    if(report.missing_price_count)report.issues.push("PRICE_FIELD_MISSING");
    this.lastReport=report;
    if(!snapshots.length&&firstError)throw firstError;
    return snapshots;
  }
}
