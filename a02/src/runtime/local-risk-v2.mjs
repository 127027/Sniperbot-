// Bounded local evidence for research only; no positive safety verdict.
import {makeAssetId} from "../core/index.mjs";
import {opportunityPriority} from "../core/opportunity-priority.mjs";
import {qualifiesForTargetedResearch} from "../core/research-capacity.mjs";
const pct=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=100;
const uint=x=>typeof x==="string"&&/^\d{1,100}$/.test(x);
const iso=x=>new Date(x).toISOString();
const at=Date.parse;
const fresh=(x,now)=>Number.isFinite(at(x))&&now>=at(x)&&now-at(x)<=300000;
const code=x=>typeof x==="string"&&/^[A-Z0-9_]{1,100}$/.test(x)?x:"UNAVAILABLE";
export function summarizeHolderEvidence(h,now){
 const complete=h?.status==="SUPPORTED"&&h.coverage_contract==="HELIUS_EMPTY_PAGE_RECONCILED_V1"&&h.coverage_status==="COMPLETE"&&h.coverage_complete===true&&h.pagination_end_observed===true&&h.supply_reconciled===true&&h.risk_input_status==="AVAILABLE"&&h.data_fields?.concentration==="SUPPORTED"&&["missing_owner_count","missing_amount_count","missing_address_count","duplicate_account_count","conflicting_account_count"].every(k=>h[k]===0)&&!h.page_error&&Array.isArray(h.coverage_reasons)&&h.coverage_reasons.length===0&&uint(h.accounted_supply_raw)&&BigInt(h.accounted_supply_raw)>0n&&pct(h.max_owner_share_observed_pct)&&pct(h.top_10_owner_share_observed_pct)&&h.max_owner_share_observed_pct<=h.top_10_owner_share_observed_pct&&fresh(h.checked_at,now);
 return {coverage:complete?"COMPLETE":h?.status==="PARTIAL"||h?.coverage_complete===true?"PARTIAL":"UNAVAILABLE",checked_at:fresh(h?.checked_at,now)?h.checked_at:null,max_owner_pct:complete?h.max_owner_share_observed_pct:null,top10_owner_pct:complete?h.top_10_owner_share_observed_pct:null,reason:complete?"RECONCILED_PROVIDER_SCAN":h?.coverage_complete===true?"INCOMPLETE_OR_STALE_PROOF":code(h?.reason??h?.status)};
}
export class LocalRiskEvidenceV2{
 constructor({solanaAdapter,maxChecks=1,clock=()=>Date.now()}={}){
  if(!Number.isInteger(maxChecks)||maxChecks<0||maxChecks>2)throw Error("RISK_CHECK_LIMIT_INVALID");
  this.solanaAdapter=solanaAdapter;this.maxChecks=maxChecks;this.clock=clock;
 }
 async collect(job){
  if(job?.dot_id!=="dot-4"||!Array.isArray(job.candidates)||job.candidates.length>12)throw Error("RISK_JOB_INVALID");
  const now=this.clock(),rank=c=>{
   const market_history=c.source_series.flatMap(s=>s.points);
   const usable=market_history.filter(p=>p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&c.pool_address&&p.pool_address===c.pool_address&&fresh(p.observed_at,now)&&now-at(p.observed_at)<=120000&&at(p.received_at)<=now&&qualifiesForTargetedResearch(p.liquidity_usd));
   return {c,open:job.open_asset_ids.includes(c.asset_id),fresh:usable.length>0,score:opportunityPriority({...c,market_history},now).score,liquidity:Math.max(0,...usable.map(p=>p.liquidity_usd))};
  };
  const ranked=job.candidates.map(rank).sort((a,b)=>Number(b.open)-Number(a.open)||Number(b.fresh)-Number(a.fresh)||b.score-a.score||b.liquidity-a.liquidity||a.c.asset_id.localeCompare(b.c.asset_id)).map(x=>x.c);
  let n=0;const items=[];
  for(const c of ranked){
   if(makeAssetId(c.chain_id,c.contract_address)!==c.asset_id)throw Error("RISK_ASSET_INVALID");
   const item={asset_id:c.asset_id,provider:null,holder:{coverage:"UNAVAILABLE",checked_at:null,max_owner_pct:null,top10_owner_pct:null,reason:"CHAIN_ADAPTER_UNAVAILABLE"},mint_authority:"UNKNOWN",freeze_authority:"UNKNOWN",sellability:"UNKNOWN",executable_quote:"UNKNOWN"};
   if(c.chain_id==="solana:mainnet-beta"&&this.solanaAdapter){
    item.provider="helius-solana";
    item.holder.reason="CHECK_BUDGET_DEFERRED";
    if(n<this.maxChecks){
     n++;let info=null,h=null;
     try{info=await this.solanaAdapter.getTokenInfo(c.contract_address);}catch(e){item.holder.reason=code(e?.code);}
     try{h=await this.solanaAdapter.getHolders(c.contract_address);}catch(e){item.holder.reason=code(e?.code);}
     const now=this.clock();
     item.holder=summarizeHolderEvidence(h??{reason:item.holder.reason},now);
     // A missing authority field does not prove revocation.
     if(info?.status==="SUPPORTED"&&fresh(info.checked_at,now)){
      if(typeof info.mint_authority==="string"&&info.mint_authority.trim())item.mint_authority="PRESENT_REPORTED";
      if(typeof info.freeze_authority==="string"&&info.freeze_authority.trim())item.freeze_authority="PRESENT_REPORTED";
     }
    }
   }
   items.push(item);
  }
  const end=this.clock();if(end>=at(job.expires_at))throw Error("RISK_JOB_EXPIRED");
  // A slow later check can age an earlier sample out.
  for(const i of items)if(i.holder.checked_at&&!fresh(i.holder.checked_at,end))i.holder={coverage:"PARTIAL",checked_at:null,max_owner_pct:null,top10_owner_pct:null,reason:"INCOMPLETE_OR_STALE_PROOF"};
  return {schema_version:"a02.local-risk.v2",generated_at:iso(end),source_kind:"LAPTOP_CHAIN_PROVIDER",items};
 }
}
