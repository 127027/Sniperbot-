import {requestJson,asNumber} from "./provider-http.mjs";

const DEFAULT_ENDPOINT="https://mainnet.helius-rpc.com/";
function isoMs(clock){const value=clock();const d=value instanceof Date?value:new Date(value);if(!Number.isFinite(d.getTime()))throw new TypeError("HELIUS_CLOCK_INVALID");return d.getTime();}
function asBigInt(value){
  if(typeof value==="bigint")return value;
  if(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0)return BigInt(value);
  if(typeof value==="string"&&/^\d+$/.test(value))return BigInt(value);
  return null;
}
function percentage(part,total){
  if(total<=0n)return null;
  return Number((part*1000000n)/total)/10000;
}

export class HeliusSolanaAdapter{
  constructor({apiKey=process.env.R32_HELIUS_API_KEY,endpoint=DEFAULT_ENDPOINT,fetchImpl=globalThis.fetch,rateLimiter=null,
    clock=()=>new Date(),timeoutMs=12000,requestsPerMinute=60,tokenChecksPerHour=12,maxHolderPages=3,pageSize=1000,healthCacheMs=30000}={}){
    this.chainId="solana:mainnet-beta";this.providerId="helius-solana";
    this.apiKey=typeof apiKey==="string"&&apiKey.trim()?apiKey.trim():null;
    this.endpoint=endpoint;this.fetchImpl=fetchImpl;this.rateLimiter=rateLimiter;this.clock=clock;this.timeoutMs=timeoutMs;
    this.requestsPerMinute=requestsPerMinute;this.tokenChecksPerHour=tokenChecksPerHour;this.maxHolderPages=maxHolderPages;this.pageSize=pageSize;this.healthCacheMs=healthCacheMs;
    this.healthCache=null;this.supplyCache=new Map();this.quotaEvents=[];this.tokenCheckAt=new Map();this.tokenCheckBlocked=new Map();
    this.capabilities={token_info:this.apiKey?"UNAVAILABLE":"NOT_CONFIGURED",holders:this.apiKey?"UNAVAILABLE":"NOT_CONFIGURED"};
  }
  async #rpc(method,params){
    if(!this.apiKey)throw Object.assign(new Error("HELIUS_API_KEY_NOT_CONFIGURED"),{code:"NOT_CONFIGURED"});
    const url=this.endpoint+"?api-key="+encodeURIComponent(this.apiKey);
    const response=await requestJson({url,fetchImpl:this.fetchImpl,method:"POST",
      headers:{"content-type":"application/json"},body:{jsonrpc:"2.0",id:"a02-"+method,method,params},
      timeoutMs:this.timeoutMs,rateLimiter:this.rateLimiter,sourceId:"helius:rpc",limitPerMinute:this.requestsPerMinute,clock:this.clock});
    if(response.quota)this.quotaEvents.push(response.quota);
    const body=response.data;
    if(body?.error){
      const message=String(body.error.message??"");
      const code=/rate|limit|429|too many/i.test(message)?"RATE_LIMITED":Number(body.error.code)===-32601?"UNAVAILABLE":"INVALID_RESPONSE";
      throw Object.assign(new Error(code==="RATE_LIMITED"?"HELIUS_RATE_LIMITED":code==="UNAVAILABLE"?"HELIUS_METHOD_UNSUPPORTED":"HELIUS_RPC_ERROR"),
        {code,rpc_error_code:body.error.code??null});
    }
    if(!body||!("result" in body))throw Object.assign(new Error("HELIUS_RPC_RESULT_MISSING"),{code:"INVALID_RESPONSE"});
    return{result:body.result,received_at:response.received_at,quota:response.quota};
  }
  async #ensureTokenCheck(mint){
    const now=isoMs(this.clock),last=this.tokenCheckAt.get(mint),blocked=this.tokenCheckBlocked.get(mint);
    if(blocked!==undefined&&now-blocked<60000)throw Object.assign(new Error("HELIUS_TOKEN_CHECK_RATE_LIMITED"),{code:"RATE_LIMITED"});
    if(last!==undefined&&now-last<60000)return;
    try{
      if(this.rateLimiter){
        const quota=await this.rateLimiter.acquire("helius:token-check",this.tokenChecksPerHour,3600000);
        this.quotaEvents.push(quota);
      }
      this.tokenCheckAt.set(mint,now);this.tokenCheckBlocked.delete(mint);
    }catch(error){
      if(error.quota)this.quotaEvents.push(error.quota);
      this.tokenCheckBlocked.set(mint,now);throw error;
    }
  }
  async getHealth(){
    if(!this.apiKey)return{health:"UNAVAILABLE",status:"NOT_CONFIGURED",reason:"R32_HELIUS_API_KEY_MISSING"};
    const now=isoMs(this.clock);
    if(this.healthCache&&now-this.healthCache.at_ms<this.healthCacheMs)return this.healthCache.value;
    try{
      const response=await this.#rpc("getSlot",[{commitment:"confirmed"}]);
      if(!Number.isInteger(response.result))throw Object.assign(new Error("HELIUS_SLOT_INVALID"),{code:"INVALID_RESPONSE"});
      const value={health:"AVAILABLE",status:"AVAILABLE",slot:response.result,checked_at:response.received_at};
      this.healthCache={at_ms:now,value};return value;
    }catch(error){
      const value={health:"UNAVAILABLE",status:error.code??"UNAVAILABLE",reason:error.code??"HELIUS_RPC_FAILED"};
      this.healthCache={at_ms:now,value};return value;
    }
  }
  getQuotaReport(){const out=this.quotaEvents.splice(0);return out;}
  async getCapabilities(){
    if(!this.apiKey)return{token_info:"NOT_CONFIGURED",holders:"NOT_CONFIGURED"};
    return{...this.capabilities};
  }
  // Explicit null authority proof; absent DAS fields are not revocation.
  async getClassicMintProof(mint){
    if(!this.apiKey)return {status:"NOT_CONFIGURED"};
    await this.#ensureTokenCheck(mint);
    const {result,received_at}=await this.#rpc("getAccountInfo",[mint,{encoding:"jsonParsed",commitment:"confirmed"}]);
    const v=result?.value,p=v?.data?.parsed,i=p?.info;
    if(v?.owner!=="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"||p?.type!=="mint"||i?.isInitialized!==true||typeof i.supply!=="string"||!/^\d+$/.test(i.supply)||BigInt(i.supply)<=0n||!Number.isInteger(i.decimals)||i.decimals<0||i.decimals>18||!Object.hasOwn(i,"mintAuthority")||!Object.hasOwn(i,"freezeAuthority")||!Number.isSafeInteger(result.context?.slot))return {status:"UNVERIFIED_CLASSIC_SPL"};
    return {status:"VERIFIED_CLASSIC_SPL",owner:v.owner,supply_raw:i.supply,decimals:i.decimals,mint_authority:i.mintAuthority,freeze_authority:i.freezeAuthority,slot:result.context.slot,checked_at:received_at};
  }
  async getTokenInfo(mint){
    if(!this.apiKey)return{status:"NOT_CONFIGURED",reason:"R32_HELIUS_API_KEY_MISSING"};
    await this.#ensureTokenCheck(mint);
    const supplyResponse=await this.#rpc("getTokenSupply",[mint,{commitment:"confirmed"}]);
    const supply=supplyResponse.result?.value;
    if(!supply||typeof supply.amount!=="string"||!Number.isInteger(supply.decimals))
      throw Object.assign(new Error("HELIUS_TOKEN_SUPPLY_INVALID"),{code:"INVALID_RESPONSE"});
    this.supplyCache.set(mint,{value:supply,received_at:supplyResponse.received_at});
    let asset=null,metadataStatus="DATENFELD_FEHLT";
    try{
      const assetResponse=await this.#rpc("getAsset",{id:mint,displayOptions:{showFungible:true}});
      asset=assetResponse.result??null;
      if(asset)metadataStatus="SUPPORTED";
    }catch(error){metadataStatus=error.code??"UNAVAILABLE";}
    this.capabilities.token_info="SUPPORTED";
    const metadata=asset?.content?.metadata??{};
    return{
      status:"SUPPORTED",checked_at:supplyResponse.received_at,decimals:supply.decimals,supply_raw:supply.amount,
      ...(asNumber(supply.uiAmountString??supply.uiAmount)!==null?{supply_ui:asNumber(supply.uiAmountString??supply.uiAmount)}:{}),
      ...(typeof metadata.name==="string"?{name:metadata.name}:{}),
      ...(typeof metadata.symbol==="string"?{symbol:metadata.symbol}:{}),
      ...(asset?.token_info?.mint_authority?{mint_authority:asset.token_info.mint_authority}:{}),
      ...(asset?.token_info?.freeze_authority?{freeze_authority:asset.token_info.freeze_authority}:{}),
      metadata_status:metadataStatus,
      data_fields:{supply:"SUPPORTED",decimals:"SUPPORTED",name:typeof metadata.name==="string"?"SUPPORTED":"DATENFELD_FEHLT",
        symbol:typeof metadata.symbol==="string"?"SUPPORTED":"DATENFELD_FEHLT"}
    };
  }
  async getHolders(mint){
    if(!this.apiKey)return{status:"NOT_CONFIGURED",reason:"R32_HELIUS_API_KEY_MISSING"};
    try{
      await this.#ensureTokenCheck(mint);
      // Only reuse a recent supply sample; an old denominator is unsafe.
      let cached=this.supplyCache.get(mint);
      const age=cached?isoMs(this.clock)-Date.parse(cached.received_at):Infinity;
      if(!cached||age<0||age>60000){
        const supplyResponse=await this.#rpc("getTokenSupply",[mint,{commitment:"confirmed"}]);
        const value=supplyResponse.result?.value;
        if(!value||typeof value.amount!=="string")throw Object.assign(new Error("HELIUS_TOKEN_SUPPLY_INVALID"),{code:"INVALID_RESPONSE"});
        cached={value,received_at:supplyResponse.received_at};this.supplyCache.set(mint,cached);
      }
      const totalSupply=asBigInt(cached.value.amount);
      const accounts=new Map(),owners=new Map();
      let missingOwnerCount=0,missingAmountCount=0,missingAddressCount=0,duplicateCount=0,conflictCount=0,emptyPage=false,pagesRead=0,rowsReceived=0,pageError=null;
      for(let page=1;page<=this.maxHolderPages;page++){
        let rows;
        try{
          const response=await this.#rpc("getTokenAccounts",{mint,page,limit:this.pageSize,displayOptions:{}});
          rows=response.result?.token_accounts;
          if(!Array.isArray(rows)||rows.length>this.pageSize)throw Object.assign(new Error("HELIUS_TOKEN_ACCOUNTS_INVALID"),{code:"INVALID_RESPONSE"});
        }catch(error){
          if(pagesRead===0)throw error;
          pageError=error.code??"UNAVAILABLE";break;
        }
        pagesRead++;rowsReceived+=rows.length;
        // The API total is not proof of global coverage. Only an explicit empty page ends this scan.
        if(rows.length===0){emptyPage=true;break;}
        for(const account of rows){
          const id=account?.address,owner=account?.owner??account?.owner_address;
          const amount=asBigInt(account?.amount??account?.amount_raw??account?.token_amount?.amount);
          const validId=typeof id==="string"&&id.trim().length>0;
          const validOwner=typeof owner==="string"&&owner.trim().length>0;
          if(!validId)missingAddressCount++;
          if(!validOwner)missingOwnerCount++;
          if(amount===null||amount<0n)missingAmountCount++;
          if(!validId||!validOwner||amount===null||amount<0n)continue;
          if(accounts.has(id)){
            duplicateCount++;
            const prior=accounts.get(id);
            if(prior.owner!==owner||prior.amount!==amount)conflictCount++;
            continue;
          }
          accounts.set(id,{owner,amount});
          if(amount>0n)owners.set(owner,(owners.get(owner)??0n)+amount);
        }
      }
      const accounted=[...accounts.values()].reduce((sum,a)=>sum+a.amount,0n);
      const supplyReconciled=totalSupply!==null&&totalSupply>0n&&accounted===totalSupply;
      const complete=emptyPage&&!pageError&&missingOwnerCount===0&&missingAmountCount===0&&missingAddressCount===0&&duplicateCount===0&&conflictCount===0&&supplyReconciled;
      const balances=[...owners.values()].sort((a,b)=>a===b?0:a>b?-1:1);
      const topHolderPct=complete&&balances.length?percentage(balances[0],totalSupply):null;
      const top10Pct=complete&&balances.length?percentage(balances.slice(0,10).reduce((a,b)=>a+b,0n),totalSupply):null;
      const usable=complete&&topHolderPct!==null&&top10Pct!==null;
      this.capabilities.holders=usable?"SUPPORTED":"UNAVAILABLE";
      const reasons=[];
      if(!emptyPage)reasons.push(pageError?"PAGE_ERROR":"PAGE_LIMIT_REACHED");
      if(missingOwnerCount||missingAmountCount||missingAddressCount)reasons.push("INVALID_ACCOUNT_FIELDS");
      if(duplicateCount)reasons.push("DUPLICATE_ACCOUNTS");
      if(conflictCount)reasons.push("CONFLICTING_ACCOUNTS");
      if(!supplyReconciled)reasons.push("SUPPLY_NOT_RECONCILED");
      return{
        status:usable?"SUPPORTED":"PARTIAL",checked_at:new Date(isoMs(this.clock)).toISOString(),
        coverage_contract:"HELIUS_EMPTY_PAGE_RECONCILED_V1",token_account_count:accounts.size,rows_received:rowsReceived,
        unique_owner_count:owners.size,pages_read:pagesRead,max_pages:this.maxHolderPages,
        coverage_complete:usable,coverage_status:usable?"COMPLETE":"PARTIAL",coverage_reasons:reasons,
        pagination_end_observed:emptyPage,supply_reconciled:supplyReconciled,accounted_supply_raw:accounted.toString(),
        missing_owner_count:missingOwnerCount,missing_amount_count:missingAmountCount,missing_address_count:missingAddressCount,
        duplicate_account_count:duplicateCount,conflicting_account_count:conflictCount,...(pageError?{page_error:pageError}:{}),
        risk_input_status:usable?"AVAILABLE":"UNAVAILABLE",
        ...(usable?{max_owner_share_observed_pct:topHolderPct,top_10_owner_share_observed_pct:top10Pct}:{}),
        concentration_basis:"AGGREGATED_OWNERS_IN_RETURNED_TOKEN_ACCOUNTS",
        data_fields:{unique_owner_count:usable?"SUPPORTED":"PARTIAL",concentration:usable?"SUPPORTED":"UNVERWERTBAR"}
      };
    }catch(error){
      this.capabilities.holders=error.code==="NOT_CONFIGURED"?"NOT_CONFIGURED":"UNAVAILABLE";
      return{status:error.code??"UNAVAILABLE",reason:error.code??"HELIUS_HOLDER_QUERY_FAILED"};
    }
  }
}
