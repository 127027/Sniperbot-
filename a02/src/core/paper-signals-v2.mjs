// Explicit AI advice, not a trading authorization. V2 compatibility adapter.
// Called only by the coordinator after independent verification of all receipts.
// No wallet, order, network, or ledger mutation. A rank never implies BUY.
const keys=["holder_coverage","sellability","contract_rights","executable_quote"];
const at=Date.parse;
const support=x=>Array.isArray(x?.research)&&x.research.some(z=>z.status==="SUPPORTED"&&typeof z.url==="string"&&z.url.startsWith("https://"));
const conflict=x=>x?.assessment==="CONFLICT"||x?.assessment==="AUDIT_MISMATCH"||x?.research?.some(z=>z.status==="CONFLICT");
export function parsePaperSignal(thesis){
 if(typeof thesis!=="string")return {action:null,error:null};
 const lines=thesis.split(/\r?\n/),tags=lines.filter(x=>/PAPER_SIGNAL/i.test(x));
 if(!tags.length)return {action:null,error:null};
 if(tags.length!==1||!/^PAPER_SIGNAL=(BUY|SELL)$/.test(lines[0]))return {action:null,error:"SIGNAL_MARKER_INVALID"};
 return {action:lines[0].slice(13),error:null};
}
export function buildExplicitPaperSignals({job,result,predecessors,nowMs=Date.now()}){
 const out={signals:[],issues:[],unreviewed_open_asset_ids:[],status:"NO_EXPLICIT_SIGNAL",execution_status:"BLOCKED_RESEARCH_PILOT"};
 if(job?.dot_id!=="dot-5"||job.mode!=="PAPER_ONLY"||job.no_trade!==true||result?.dot_id!=="dot-5"||result.mode!=="PAPER_ONLY"||result.no_trade!==true||result.cycle_id!==job.cycle_id||result.run_id!==job.run_id||!["SUCCESS","PARTIAL"].includes(result.run_status)||!Array.isArray(job.candidates)||!Array.isArray(job.open_asset_ids)||!Array.isArray(result.results)||!Array.isArray(predecessors)||predecessors.length!==4)return {...out,status:"INPUT_UNVERIFIED"};
 const observed=at(result.generated_at),created=at(job.created_at),deadline=at(job.expires_at);
 if(![observed,created,deadline,nowMs].every(Number.isFinite)||observed<created||observed>nowMs||deadline<=created||observed>=deadline)return {...out,status:"INPUT_UNVERIFIED"};
 const expires=Math.min(deadline,observed+900000);
 const open=new Set(job.open_asset_ids),assets=new Map(job.candidates.map(c=>[c.asset_id,c])),final=new Map(result.results.map(x=>[x.asset_id,x]));
 if(assets.size!==job.candidates.length||final.size!==result.results.length||assets.size!==final.size||[...assets.keys()].some(id=>!final.has(id)))return {...out,status:"INPUT_UNVERIFIED"};
 const maps=[];
 for(let i=0;i<4;i++){const p=predecessors[i],role="dot-"+(i+1);if(p?.job?.dot_id!==role||p?.result?.dot_id!==role||p.job.cycle_id!==job.cycle_id||p.result.cycle_id!==job.cycle_id||p.result.run_id!==p.job.run_id||!["SUCCESS","PARTIAL"].includes(p.result.run_status)||!Array.isArray(p.result.results))return {...out,status:"INPUT_UNVERIFIED"};const m=new Map(p.result.results.map(x=>[x.asset_id,x]));if(m.size!==p.result.results.length)return {...out,status:"INPUT_UNVERIFIED"};maps.push(m);}
 out.unreviewed_open_asset_ids=[...open].filter(id=>!assets.has(id));
 for(const [id,c] of assets){
  const a=final.get(id),[market,discovery,event,risk]=maps.map(m=>m.get(id)),parsed=parsePaperSignal(a.thesis);
  const issue=reason=>out.issues.push({asset_id:id,reason});
  if(parsed.error){issue(parsed.error);continue;}
  if(!parsed.action)continue;
  if(nowMs>=expires){issue("SIGNAL_EXPIRED");continue;}
  if(a.status==="FAILED"||a.assessment!=="AUDIT_MATCH"||!support(a)||conflict(a)||!c.pool_address||!market||!discovery||!event||!risk||[market,discovery,event,risk].some(x=>x.status==="FAILED"||conflict(x))){issue("SIGNAL_EVIDENCE_INCOMPLETE_OR_CONFLICT");continue;}
  const reasons=[];
  const rankTags=[...String(a.thesis).matchAll(/\bTOP10_RANK=(10|[1-9])\b/g)];
  const rank=rankTags.length===1?Number(rankTags[0][1]):null;
  if(parsed.action==="BUY"){
   if(open.has(id)){issue("ALREADY_OPEN");continue;}
   if(rank===null||market.assessment!=="EARLY_MOMENTUM"||risk.assessment==="RISK_REJECTED"||Object.values(risk.risk??{}).includes("ADVERSE")){issue("BUY_THESIS_OR_RISK_CONTRADICTED");continue;}
   if(c.identity_status!=="EXTERNALLY_VERIFIED")reasons.push("IDENTITY_REVALIDATION_REQUIRED");
   for(const k of keys)if(!risk.risk?.[k]||["UNKNOWN","REVIEW_REQUIRED"].includes(risk.risk[k]))reasons.push("RISK_UNVERIFIED:"+k);
  }else{
   if(!open.has(id)){issue("NO_OPEN_POSITION");continue;}
   if(rankTags.length){issue("SELL_WITH_BUY_RANK");continue;}
  }
  reasons.push("FRESH_LOCAL_QUOTE_AND_COST_MODEL_REQUIRED","PAPER_EXECUTION_NOT_ENABLED");
  out.signals.push({signal_id:job.run_id+":"+id+":"+parsed.action,asset_id:id,chain_id:c.chain_id,contract_address:c.contract_address,pool_address:c.pool_address,action:parsed.action,rank:parsed.action==="BUY"?rank:null,authority:"DOT_5",mode:"PAPER_ONLY",cycle_id:job.cycle_id,run_id:job.run_id,generated_at:result.generated_at,expires_at:new Date(expires).toISOString(),status:"CONDITIONAL_RESEARCH_SIGNAL",execution_status:"BLOCKED_RESEARCH_PILOT",reasons});
 }
 const counts=new Map();for(const s of out.signals)if(s.action==="BUY")counts.set(s.rank,(counts.get(s.rank)??0)+1);
 out.signals=out.signals.filter(s=>{if(s.action==="BUY"&&counts.get(s.rank)>1){out.issues.push({asset_id:s.asset_id,reason:"DUPLICATE_BUY_RANK"});return false;}return true;}).sort((a,b)=>Number(b.action==="SELL")-Number(a.action==="SELL")||(a.rank??0)-(b.rank??0)||a.asset_id.localeCompare(b.asset_id));
 out.status=out.signals.length?"CONDITIONAL_SIGNALS":out.issues.length?"SIGNALS_REJECTED":"NO_EXPLICIT_SIGNAL";
 return out;
}
export function currentExplicitSignals(section,nowMs){
 if(!section||!Array.isArray(section.signals))return {signals:[],issues:[],unreviewed_open_asset_ids:[],status:"NO_EXPLICIT_SIGNAL",execution_status:"BLOCKED_RESEARCH_PILOT"};
 const signals=section.signals.filter(s=>Number.isFinite(at(s.expires_at))&&Number.isFinite(at(s.generated_at))&&at(s.generated_at)<=nowMs&&nowMs<at(s.expires_at)&&s.mode==="PAPER_ONLY"&&s.execution_status==="BLOCKED_RESEARCH_PILOT"&&["BUY","SELL"].includes(s.action)&&s.authority==="DOT_5");
 return {...section,signals,status:section.signals.length&&!signals.length?"SIGNALS_EXPIRED":section.status};
}
