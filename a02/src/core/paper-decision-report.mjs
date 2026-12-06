import {buildExplicitPaperSignals,currentExplicitSignals} from "./paper-signals-v2.mjs";
// Reporting-only gate for already validated coordinator receipts. No paper orders or real trades.
export function buildPaperDecisionReport({job,result,predecessors,nowMs=Date.now()}){
 const base={schema_version:"a02.paper-decision-report.v1",mode:"PAPER_ONLY",no_trade:true,scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",cycle_id:job?.cycle_id??null,generated_at:new Date(nowMs).toISOString(),buy_recommendations:[],watchlist:[],candidates:[],execution_status:"BLOCKED_RESEARCH_PILOT",planned_stake_eur:50,planned_budget_eur:500};
 const error=reason=>({...base,status:"SYSTEM_ERROR",reasons:[reason]});
 if(job?.dot_id!=="dot-5"||job.mode!=="PAPER_ONLY"||job.no_trade!==true||result?.dot_id!=="dot-5"||result.cycle_id!==job.cycle_id||result.run_id!==job.run_id||!["SUCCESS","PARTIAL"].includes(result.run_status)||!Array.isArray(job.candidates)||job.candidates.length>12||!Array.isArray(result.results)||result.results.length!==job.candidates.length||!Array.isArray(predecessors)||predecessors.length!==4)return error("INCOMPLETE_OR_INVALID_RESEARCH_CHAIN");
 const roleMaps=[];
 for(let i=0;i<4;i++){const p=predecessors[i],role="dot-"+(i+1);if(p?.job?.dot_id!==role||p?.result?.dot_id!==role||p.job.cycle_id!==job.cycle_id||p.result.cycle_id!==job.cycle_id||p.result.run_id!==p.job.run_id||!["SUCCESS","PARTIAL"].includes(p.result.run_status)||!Array.isArray(p.result.results))return error("PREDECESSOR_NOT_VERIFIED:"+role);const m=new Map(p.result.results.map(x=>[x.asset_id,x]));if(m.size!==p.result.results.length)return error("DUPLICATE_PREDECESSOR_ASSET");roleMaps.push(m);}
 const final=new Map(result.results.map(x=>[x.asset_id,x]));if(final.size!==result.results.length||new Set(job.candidates.map(c=>c.asset_id)).size!==job.candidates.length||job.candidates.some(c=>!final.has(c.asset_id)))return error("FINAL_ASSET_MISMATCH");
 const ranks=new Set(),rows=[],watchlist=[];
 for(const c of job.candidates){const id=c.asset_id,a=final.get(id),[market,discovery,event,risk]=roleMaps.map(m=>m.get(id));
 if(a.assessment==="AUDIT_MISMATCH")return error("DOT5_AUDIT_MISMATCH:"+id);
 const rankTags=[...String(a.thesis??"").matchAll(/\bTOP10_RANK=(10|[1-9])\b/g)];if(rankTags.length>1)return error("DUPLICATE_RANK_IN_THESIS:"+id);
 const rank=rankTags.length?Number(rankTags[0][1]):null;
 const adverse=risk?.assessment==="RISK_REJECTED"&&Object.values(risk.risk??{}).includes("ADVERSE");
 if(rank!==null&&(ranks.has(rank)||adverse||market?.assessment!=="EARLY_MOMENTUM"))return error("INCONSISTENT_WATCHLIST_RANK:"+id);if(rank!==null)ranks.add(rank);
 const latest=Math.max(-Infinity,...(c.source_series??[]).flatMap(s=>(s.points??[]).filter(p=>p.pool_address===c.pool_address&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&Date.parse(p.received_at)<=nowMs).map(p=>Date.parse(p.observed_at)).filter(Number.isFinite)));
 const fresh=Number.isFinite(latest)&&latest<=nowMs&&nowMs-latest<=120000;
 const corroboratedRejection=adverse&&((risk.research??[]).some(z=>z.status==="SUPPORTED")||risk.missing_fields?.length===0&&risk.status==="COMPLETE");
 const rejected=corroboratedRejection&&a.assessment==="AUDIT_MATCH";
 const reasons=[];
 if(adverse)reasons.push("RESEARCH_RISK_REJECTED");
 if(!market||market.assessment!=="EARLY_MOMENTUM")reasons.push("POSITIVE_MARKET_THESIS_UNCONFIRMED");
 if(!fresh)reasons.push("FRESH_MARKET_DATA_MISSING");
 if(c.identity_status!=="EXTERNALLY_VERIFIED")reasons.push("EXTERNAL_IDENTITY_NOT_CONFIRMED");
 if(a.assessment!=="AUDIT_MATCH")reasons.push("FINAL_AUDIT_INCOMPLETE");
 if(!discovery||!event)reasons.push("RESEARCH_COVERAGE_INCOMPLETE");
 for(const k of ["holder_coverage","sellability","contract_rights","executable_quote"])if(!risk?.risk?.[k]||risk.risk[k]==="UNKNOWN"||risk.risk[k]==="REVIEW_REQUIRED")reasons.push("RISK_UNVERIFIED:"+k);
 if(!rejected)reasons.push("POSITIVE_MACHINE_RISK_GATE_NOT_IMPLEMENTED","EXECUTABLE_EUR_QUOTE_AND_COST_MODEL_NOT_CONFIGURED","PAPER_EXECUTION_NOT_ENABLED");
 const row={asset_id:id,rank,status:rejected?"REJECTED":"INSUFFICIENT_DATA",market_age_seconds:Number.isFinite(latest)&&latest<=nowMs?Math.round((nowMs-latest)/1000):null,reasons};rows.push(row);
 if(rank!==null)watchlist.push({...row,status:"WATCH_ONLY"});
 }
 watchlist.sort((a,b)=>a.rank-b.rank);
 const allRejected=rows.length>0&&rows.every(r=>r.status==="REJECTED");
 return {...base,status:allRejected?"NO_BUY":"INSUFFICIENT_DATA",reasons:allRejected?["ALL_REVIEWED_ASSETS_REJECTED"]:["BUY_GATE_NOT_READY","NO_POSITIVE_TRADE_AUTHORIZATION"],candidates:rows,watchlist:watchlist.slice(0,10),research_signals:buildExplicitPaperSignals({job,result,predecessors,nowMs})};
}
export function paperDecisionStatus(state,nowMs=Date.now()){
 const base={mode:"PAPER_ONLY",no_trade:true,scope:"BATCH_ONLY",cycle_id:state?.cycle_id??null,buy_recommendations:[],watchlist:[],reasons:[]};
 if(!state)return {...base,status:"NOT_STARTED",reasons:["NO_RESEARCH_CYCLE"]};
 if(["FAILED","EXPIRED","REJECTED","ROLE_NOT_CONNECTED","INVALID"].includes(state.phase)||(!["COMPLETE"].includes(state.phase)&&Number.isFinite(Date.parse(state.job?.expires_at))&&Date.parse(state.job.expires_at)<nowMs))return {...base,status:"SYSTEM_ERROR",reasons:[state.reason??state.phase??"JOB_EXPIRED",...(state.errors??[])]};
 if(state.phase!=="COMPLETE")return {...base,status:"PENDING",reasons:[state.phase??"UNKNOWN_PHASE"]};
 const r=state.paper_decision;
 if(r?.schema_version!=="a02.paper-decision-report.v1"||r.cycle_id!==state.cycle_id||r.mode!=="PAPER_ONLY"||r.no_trade!==true||!["NO_BUY","INSUFFICIENT_DATA","SYSTEM_ERROR"].includes(r.status)||!Array.isArray(r.buy_recommendations)||r.buy_recommendations.length!==0)return {...base,status:"INSUFFICIENT_DATA",reasons:["VERIFIED_PAPER_DECISION_REPORT_MISSING"]};
 return {...r,research_signals:currentExplicitSignals(r.research_signals,nowMs)};
}
