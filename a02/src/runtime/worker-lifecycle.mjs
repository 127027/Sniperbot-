// A child acknowledges actual loop progress, never a timer-only market success.
export function workerLifecycle(stop){
 process.once("SIGINT",stop);process.once("SIGTERM",stop);
 if(typeof process.send==="function"){
  process.on("message",m=>{if(m?.type==="a02-shutdown")stop();});
  process.once("disconnect",stop);
  process.channel?.unref();
 }
 return (phase,reason=null)=>{
  if(process.connected&&typeof process.send==="function"){
   try{process.send({type:"a02-heartbeat",phase,reason},()=>{});}catch{}
  }
 };
}
