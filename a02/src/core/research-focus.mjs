// Bounded research focus; no trade authorization. Keep priority leads for repeat observations and reserve rotation.
export function selectResearchRefreshBatch(screen,{limit=10,lastDispatched={},excluded=[],previousFocus=[],nowMs=Date.parse(screen?.generated_at),focusMs=300000}={}){
 if(!Number.isSafeInteger(limit)||limit<1||limit>10||!Array.isArray(screen?.rows)||!Array.isArray(previousFocus)||!Number.isFinite(nowMs)||!Number.isSafeInteger(focusMs)||focusMs<60000||focusMs>600000)throw Error("FOCUS_INPUT_INVALID");
 const blocked=new Set(excluded),eligible=screen.rows.filter(r=>!blocked.has(r.asset_id)&&r.pool_address&&["DEMAND_LEAD","EARLY_EXPLORATION","ROTATION"].includes(r.lane)&&Number.isFinite(Date.parse(r.latest_observed_at))&&Date.parse(r.latest_observed_at)<=nowMs&&nowMs-Date.parse(r.latest_observed_at)<=300000);
 const byId=new Map(eligible.map(r=>[r.asset_id,r]));if(byId.size!==eligible.length)throw Error("FOCUS_DUPLICATE_ASSET");
 const capacity=Math.floor(limit*2/3),focus=[],selected=new Set();
 const priority=r=>r.lane==="DEMAND_LEAD"?2:r.lane==="EARLY_EXPLORATION"?1:0;
 const age=r=>Number.isFinite(Date.parse(lastDispatched[r.asset_id]))?Date.parse(lastDispatched[r.asset_id]):-Infinity;
 const prioritySort=(a,b)=>priority(b)-priority(a)||(b.score??0)-(a.score??0)||a.asset_id.localeCompare(b.asset_id);
 const keep=previousFocus.filter(f=>byId.has(f?.asset_id)&&priority(byId.get(f.asset_id))>0&&Date.parse(f.until)>nowMs&&Date.parse(f.until)<=nowMs+focusMs).sort((a,b)=>prioritySort(byId.get(a.asset_id),byId.get(b.asset_id)));
 for(const f of keep){if(focus.length>=capacity)break;if(selected.has(f.asset_id))continue;focus.push({asset_id:f.asset_id,until:f.until});selected.add(f.asset_id);}
 for(const r of eligible.filter(r=>priority(r)>0).sort(prioritySort)){if(focus.length>=capacity)break;if(selected.has(r.asset_id))continue;focus.push({asset_id:r.asset_id,until:new Date(nowMs+focusMs).toISOString()});selected.add(r.asset_id);}
 const rotation=eligible.filter(r=>!selected.has(r.asset_id)).sort((a,b)=>age(a)===age(b)?prioritySort(a,b):age(a)-age(b)).slice(0,limit-focus.length);
 for(const r of rotation)selected.add(r.asset_id);
 return {selected:[...selected],focus,priority_selected:focus.length,rotation_selected:rotation.length,eligible:eligible.length,deferred:eligible.length-selected.size,refresh_required:screen.rows.filter(r=>r.lane==="REFRESH_REQUIRED").length,thin_pool_watch:screen.rows.filter(r=>r.lane==="THIN_POOL_WATCH").length};
}
