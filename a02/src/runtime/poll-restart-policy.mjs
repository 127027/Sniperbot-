// Local-only restart policy. Never abandon an active job or automatically switch transports.
export function pollRestartPolicy(state,now=Date.now()){
 if(!state)return "RESUME";
 if(!["COMPLETE","FAILED","EXPIRED","REJECTED"].includes(state.phase))return "RESUME";
 if(state.job?.dispatch_mode!=="POLL"||state.mode!=="PAPER_ONLY"||state.no_trade!==true)throw Error("POLL_RESTART_STATE_INVALID");
 const t=Date.parse(state.updated_at);if(!Number.isFinite(t)||!Number.isFinite(now))throw Error("POLL_RESTART_TIME_INVALID");
 // A failed or expired task also gets backoff, so network/provider errors never create a tight loop.
 return now>=t+60000?"NEXT":"WAIT";
}
