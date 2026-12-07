// Read-only quote adapter for a narrowly scoped classic SPL paper model.
// No taker, wallet, signing or execution endpoint. A quote does NOT establish
// real sellability. Reject routes that do not bind the exact researched pool.
import {createHash} from "node:crypto";
import {summarizeHolderEvidence} from "../runtime/local-risk-v2.mjs";
const USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL="So11111111111111111111111111111111111111112";
const SPL="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const mint=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const raw=x=>typeof x==="string"&&/^[1-9][0-9]{0,30}$/.test(x);
const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const at=Date.parse,iso=n=>new Date(n).toISOString();
const fail=code=>{throw Object.assign(Error(code),{code});};
const fresh=(t,n,ms)=>Number.isFinite(at(t))&&at(t)<=n&&n-at(t)<=ms;

function exactPoolRoute(plan,{input,output,amount,pool,quotedOut,allowBridge}){
 if(!Array.isArray(plan)||plan.length<1||plan.length>(allowBridge?2:1))return null;
 const legs=[];
 for(const step of plan){
  const {swapInfo:leg,percent,bps}=step??{};
  if(!mint(leg?.ammKey)||!raw(leg.inAmount)||!raw(leg.outAmount)||(percent!=null&&percent!==100)||
   (bps!=null&&bps!==10000)||(plan.length===2&&percent==null&&bps==null))return null;
  legs.push(leg);
 }
 const [first,second]=legs,last=legs.at(-1),route_pools=legs.map(leg=>leg.ammKey);
 if(first.inputMint!==input||first.inAmount!==amount||last.outputMint!==output||BigInt(quotedOut)>BigInt(last.outAmount))return null;
 if(!second)return first.ammKey===pool?{route_type:"DIRECT_EXACT_POOL",route_pools}:null;

 // Exact Stage 4 semantics: each full-weight leg participates in one linear WSOL path.
 if(input===WSOL||output===WSOL||first.ammKey===second.ammKey||first.outputMint!==WSOL||
  second.inputMint!==WSOL||first.outAmount!==second.inAmount)return null;
 if(!(input===USDC&&second.ammKey===pool)&&!(output===USDC&&first.ammKey===pool))return null;
 return {route_type:"WSOL_BRIDGE_EXACT_POOL",route_pools};
}

export class PaperQuoteEvidence{
 constructor({fetchImpl=globalThis.fetch,rateLimiter,solanaAdapter,clock=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms)),jupiterKey=process.env.A02_JUPITER_API_KEY,allowWsolBridge=false}={}){
  this.fetchImpl=fetchImpl;this.rateLimiter=rateLimiter;this.solanaAdapter=solanaAdapter;this.clock=clock;this.delay=delay;this.jupiterKey=jupiterKey;
  this.allowWsolBridge=allowWsolBridge===true;
 }
 async #get(url,source,limit,headers={},timed=false){
  if(this.rateLimiter)await this.rateLimiter.acquire(source,limit);
  const requested=timed?this.clock():null;
  const x=await this.fetchImpl(url,{method:"GET",redirect:"error",signal:AbortSignal.timeout(10000),headers:{accept:"application/json",...headers}});
  if(!x.ok)fail(source==="jupiter:paper"?"JUPITER_HTTP_"+x.status:"FX_HTTP_"+x.status);
  const body=await x.json();
  return timed?{body,requested,received:this.clock()}:body;
 }
 async #fx(){
  const url="https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD",j=await this.#get(url,"frankfurter:paper",10),now=this.clock();
  if(j.base!=="EUR"||!Number.isFinite(j.rates?.USD)||j.rates.USD<=0||j.rates.USD>10||!/^\d{4}-\d{2}-\d{2}$/.test(j.date??"")||!fresh(j.date+"T00:00:00Z",now,7*86400000))fail("FX_REFERENCE_INVALID");
  return {usd_per_eur:j.rates.USD,reference_date:j.date,retrieved_at:iso(now),source:url,model:"DAILY_FX_USDC_USD_PARITY"};
 }
 async #route(input,output,amount,pool,allowBridge){
  if(!mint(input)||!mint(output)||input===output||!mint(pool)||!raw(amount))fail("ROUTE_IDENTITY_INVALID");
  const url="https://api.jup.ag/swap/v2/order?"+new URLSearchParams({inputMint:input,outputMint:output,amount,slippageBps:"100",swapMode:"ExactIn"});
  const {body:j,requested,received}=await this.#get(url,"jupiter:paper",this.jupiterKey?50:25,this.jupiterKey?{"x-api-key":this.jupiterKey}:{},true);
  if(!j||j.error||j.errorCode||j.errorMessage||j.transaction||j.swapTransaction||j.taker||j.wallet||j.userPublicKey||j.signature||
   j.inputMint!==input||j.outputMint!==output||j.inAmount!==amount||(j.swapMode!=null&&j.swapMode!=="ExactIn")||
   !raw(j.outAmount)||!raw(j.otherAmountThreshold)||BigInt(j.otherAmountThreshold)>BigInt(j.outAmount))fail("EXACT_POOL_QUOTE_UNAVAILABLE");
  const route=exactPoolRoute(j.routePlan,{input,output,amount,pool,quotedOut:j.outAmount,allowBridge});
  if(!route)fail("EXACT_POOL_QUOTE_UNAVAILABLE");
  if(!Number.isSafeInteger(requested)||!Number.isSafeInteger(received)||received<requested)fail("QUOTE_CLOCK_INVALID");
  const expiry=j.expireAt==null?null:typeof j.expireAt==="string"?at(j.expireAt):NaN;
  if(expiry!==null&&(!Number.isFinite(expiry)||expiry<=received))fail("QUOTE_EXPIRED");
  return {source:url,requested_at:iso(requested),retrieved_at:iso(received),latency_ms:received-requested,expires_at:expiry===null?null:iso(expiry),
   input_mint:input,output_mint:output,in_raw:amount,out_raw:j.outAmount,min_out_raw:j.otherAmountThreshold,pool_address:pool,
   ...route,quote_id:j.quoteId??j.requestId??null,status:"QUOTED_NOT_EXECUTED"};
 }
 async collect(signal,position){
  const n=this.clock(),s=signal,common={asset_id:s?.asset_id,chain_id:s?.chain_id,contract_address:s?.contract_address,pool_address:s?.pool_address,signal_id:s?.signal_id};
  if(s?.mode!=="PAPER_ONLY"||s.chain_id!=="solana:mainnet-beta"||!mint(s.contract_address)||!mint(s.pool_address)||s.contract_address===USDC||!["BUY","SELL"].includes(s.action)||!fresh(s.generated_at,n,900000)||!(at(s.expires_at)>n))fail("UNSUPPORTED_OR_EXPIRED_PAPER_SIGNAL");
  const allowBridge=this.allowWsolBridge&&s.authority==="LOCAL_STRATEGY"&&s.no_trade===true;
  let risk=null,holder=null,mintInfo=null;
  if(s.action==="BUY"){
   if(!this.solanaAdapter?.getClassicMintProof)fail("LOCAL_RISK_ADAPTER_NOT_CONFIGURED");
   mintInfo=await this.solanaAdapter.getClassicMintProof(s.contract_address);
   if(mintInfo.status!=="VERIFIED_CLASSIC_SPL"||mintInfo.owner!==SPL||mintInfo.mint_authority!==null||mintInfo.freeze_authority!==null)fail("CLASSIC_SPL_AUTHORITY_PROOF_REQUIRED");
   const h=await this.solanaAdapter.getHolders(s.contract_address);holder=summarizeHolderEvidence(h,this.clock());
   if(holder.coverage!=="COMPLETE"||h.accounted_supply_raw!==mintInfo.supply_raw||holder.max_owner_pct>20||holder.top10_owner_pct>65)fail("FULL_HOLDER_PROOF_OR_CONCENTRATION_LIMIT");
  }else if(!position||position.asset_id!==s.asset_id||position.pool_address!==s.pool_address||!raw(position.quantity_raw))fail("EXACT_OPEN_POSITION_REQUIRED");
  const fx=await this.#fx();
  let buy=null,quantity=position?.quantity_raw;
  if(s.action==="BUY"){
   const amount=Math.floor(49.9*fx.usd_per_eur*1e6);
   if(!Number.isSafeInteger(amount)||amount<=0)fail("PAPER_BUDGET_INVALID");
   buy=await this.#route(USDC,s.contract_address,String(amount),s.pool_address,allowBridge);
   quantity=buy.min_out_raw;
   await this.delay(2200);
  }
  const sell=await this.#route(s.contract_address,USDC,quantity,s.pool_address,allowBridge),now=this.clock();
  if(now>=at(s.expires_at)||buy&&(!fresh(buy.retrieved_at,now,60000)||buy.expires_at&&at(buy.expires_at)<=now))fail("SIGNAL_OR_BUY_QUOTE_EXPIRED");
  const net=Math.max(0,Math.floor(Number(BigInt(sell.min_out_raw))/1e6/fx.usd_per_eur*100)-10);
  if(!Number.isSafeInteger(net))fail("PAPER_PROCEEDS_INVALID");
  const proof={buy,sell,fx,mint:mintInfo,holder,scope:"CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY",limitations:["USDC_USD_PARITY_ASSUMPTION","DAILY_FX_REFERENCE","MODELED_10_CENT_FEE_PER_SIDE","MINIMUM_QUOTED_OUTPUT_NOT_REAL_FILL","NO_ACTUAL_SELLABILITY_OR_LP_CONTROL_PROOF"]};
  const quote={...common,source_kind:"LAPTOP_VERIFIED_QUOTE",status:"QUOTED_NOT_EXECUTED",evidence_id:hash(proof),fx_evidence_id:hash(fx),retrieved_at:sell.retrieved_at,quantity_raw:quantity,entry_total_cents:s.action==="BUY"?5000:null,net_exit_cents:net,scope:proof.scope};
  if(s.action==="BUY"){
   if(!fresh(mintInfo.checked_at,now,300000)||!fresh(holder.checked_at,now,300000)||at(mintInfo.checked_at)<at(s.generated_at)||at(holder.checked_at)<at(s.generated_at))fail("LOCAL_RISK_PROOF_STALE");
   risk={...common,source_kind:"LAPTOP_VERIFIED_RISK",evidence_id:hash({mintInfo,holder}),checked_at:iso(Math.min(at(mintInfo.checked_at),at(holder.checked_at))),scope:proof.scope,holder_coverage:"VERIFIED",contract_rights:"VERIFIED",sellability:"QUOTED_NOT_EXECUTED",executable_quote:"PAPER_ROUTE_QUOTED"};
  }
  return {quote,risk,proof};
 }
}
