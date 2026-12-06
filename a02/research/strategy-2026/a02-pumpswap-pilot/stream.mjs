import {performance} from "node:perf_hooks";

export const SOLANA_WSS="wss://api.mainnet.solana.com/";
export const SOLANA_RPC="https://api.mainnet.solana.com/";
const address=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const signature=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x);
const bounded=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
const iso=x=>new Date(x).toISOString();
const canCreate=logs=>logs.some(line=>line==="Program log: Instruction: CreatePool");
const canSwap=logs=>logs.some(line=>/^Program log: Instruction: (Buy|Sell|BuyExactQuoteIn|SellExactBaseIn)$/.test(line));

async function getTransaction(fetchImpl,id){
 const response=await fetchImpl(SOLANA_RPC,{method:"POST",headers:{"content-type":"application/json"},redirect:"error",signal:AbortSignal.timeout(6000),
  body:JSON.stringify({jsonrpc:"2.0",id:1,method:"getTransaction",params:[id,{encoding:"json",commitment:"confirmed",maxSupportedTransactionVersion:0}]})});
 if(!response.ok)throw Error("SOLANA_RPC_HTTP_"+response.status);
 const data=await response.json();
 if(data?.error)throw Error("SOLANA_RPC_READ_REJECTED");
 return data?.result??null;
}

export function observePumpSwap({program,trackedPool,newPoolsOnly=false,decodeLogs,decodeTransaction=null,hasScopedInstruction=null,onEvent=()=>{},
 durationMs=60_000,maxNotifications=6000,maxCpiReads=3,Socket=globalThis.WebSocket,fetchImpl=globalThis.fetch,clock=Date.now}={}){
 if(!address(program)||typeof newPoolsOnly!=="boolean"||(!newPoolsOnly&&(!address(trackedPool)||program===trackedPool))||typeof decodeLogs!=="function"||
  !bounded(durationMs,10,120_000)||!bounded(maxNotifications,1,12_000)||!bounded(maxCpiReads,0,3))throw Error("STREAM_CONFIG_INVALID");
 const started=clock(),stopwatch=performance.now();
 const requested=new Map([[11,{kind:"new_pools",address:program}]]);if(!newPoolsOnly)requested.set(12,{kind:"tracked_pool",address:trackedPool});
 const active=new Map(),notices=new Set(),eventsSeen=new Set(),pending=new Set();
 const stats={notifications:0,successful:0,failed_transaction:0,duplicates:0,invalid:0,filtered:0,decoded_events:0,
  create_events:0,tracked_swaps:0,observer_callback_errors:0,cpi_reads:0,cpi_unavailable:0,cpi_failures:0};
 const reads={new_pools:0,tracked_pool:0};
 const acknowledgements=[],events=[];
 let firstSlot=null,lastSlot=null,handshake=null,finished=false;
 const knownEvent=(event,from,notice)=>event&&event.signature===notice.signature&&event.slot===notice.slot&&address(event.pool_address)&&
  (from==="new_pools"?event.event_type==="CreatePoolEvent":event.pool_address===trackedPool&&["BuyEvent","SellEvent"].includes(event.event_type));
 function record(decoded,kind,notice,receipt,evidence){
  if(!Array.isArray(decoded))return 0;
  let valid=0;
  for(const event of decoded){
   if(!knownEvent(event,kind,notice))continue;
   valid++;
   const key=JSON.stringify([event.signature,event.pool_address,event.event_type,event.log_index??null,event.instruction_index??null,event.inner_instruction_index??null]);
   if(eventsSeen.has(key)||events.length>=100)continue;
   eventsSeen.add(key);
   const eventTime=Number.isSafeInteger(event.event_timestamp_seconds)?event.event_timestamp_seconds*1000:null;
   const parsedAt=clock();
   const row={...event,stream:kind,evidence,received_at:iso(receipt),parsed_at:iso(parsedAt),receive_to_parse_ms:Math.max(0,parsedAt-receipt),
    estimated_event_to_receive_ms:eventTime!==null&&eventTime>0&&eventTime<=receipt&&receipt-eventTime<=600_000?receipt-eventTime:null};
   stats.decoded_events++;
   if(kind==="new_pools")stats.create_events++;else stats.tracked_swaps++;
   events.push(row);
   try{onEvent(row);}catch{stats.observer_callback_errors++;}
  }
  return valid;
 }
 return new Promise(resolve=>{
  const ws=new Socket(SOLANA_WSS);
  const timer=setTimeout(()=>void finish("TIME_LIMIT"),durationMs);
  async function finish(reason){
   if(finished)return;
   finished=true;
   clearTimeout(timer);
   const observedUntil=clock();
   try{ws.close();}catch{}
   await Promise.allSettled([...pending]);
   resolve({status:active.size===requested.size?"OBSERVED":active.size?"PARTIAL_SUBSCRIPTION":"UNAVAILABLE",reason,
    started_at:iso(started),observed_until:iso(observedUntil),finished_at:iso(clock()),
    elapsed_ms:Math.round(performance.now()-stopwatch),handshake_ms:handshake,first_slot:firstSlot,last_slot:lastSlot,
    commitment:"confirmed",acknowledgements,coverage:"BOUNDED_WEBSOCKET_SAMPLE",stats:{...stats,cpi_reads_by_stream:reads},events});
  }
  ws.addEventListener("open",()=>{
   if(finished)return;
   handshake=Math.round(performance.now()-stopwatch);
   for(const [id,r] of requested)ws.send(JSON.stringify({jsonrpc:"2.0",id,method:"logsSubscribe",params:[{mentions:[r.address]},{commitment:"confirmed"}]}));
  });
  ws.addEventListener("error",()=>void finish("SOCKET_ERROR"));
  ws.addEventListener("close",()=>void finish("SOCKET_CLOSED"));
  ws.addEventListener("message",message=>{
   if(finished)return;
   const receipt=clock();
   let data;
   try{data=JSON.parse(message.data);}catch{stats.invalid++;return;}
   if(requested.has(data?.id)){
    const r=requested.get(data.id);
    if(Number.isSafeInteger(data.result)&&data.result>=0){active.set(data.result,r.kind);acknowledgements.push({stream:r.kind,at:iso(receipt),from_start_ms:receipt-started});}
    else acknowledgements.push({stream:r.kind,at:iso(receipt),status:"SUBSCRIPTION_REJECTED",rpc_code:data.error?.code??null});
    return;
   }
   if(data?.method!=="logsNotification")return;
   stats.notifications++;
   const finishIfCapped=()=>{if(stats.notifications>=maxNotifications)void finish("NOTIFICATION_LIMIT");};
   const kind=active.get(data.params?.subscription),slot=data.params?.result?.context?.slot,value=data.params?.result?.value;
   if(!kind||!Number.isSafeInteger(slot)||slot<0||!signature(value?.signature)||!Array.isArray(value.logs)){stats.invalid++;finishIfCapped();return;}
   const id=JSON.stringify([kind,value.signature]);
   if(notices.has(id)){stats.duplicates++;finishIfCapped();return;}
   notices.add(id);
   firstSlot=firstSlot===null?slot:Math.min(slot,firstSlot);lastSlot=lastSlot===null?slot:Math.max(slot,lastSlot);
   if(value.err!==null){stats.failed_transaction++;finishIfCapped();return;}
   stats.successful++;
   if(!(kind==="new_pools"?canCreate(value.logs):canSwap(value.logs))){stats.filtered++;finishIfCapped();return;}
   const notice={signature:value.signature,slot,err:value.err,logs:value.logs};
   let decoded=[];
   try{decoded=decodeLogs(notice);}catch{stats.invalid++;}
   const found=record(decoded,kind,notice,receipt,"SCOPED_PROGRAM_LOG");
   const budget=kind==="new_pools"?(newPoolsOnly?maxCpiReads:(maxCpiReads>1?1:0)):Math.max(0,maxCpiReads-(maxCpiReads>1?1:0));
   if(!found&&decodeTransaction&&reads[kind]<budget&&(!hasScopedInstruction||hasScopedInstruction(value.logs,{includeSwaps:kind==="tracked_pool"}))){
    stats.cpi_reads++;
    reads[kind]++;
    const work=getTransaction(fetchImpl,value.signature).then(transaction=>{
     if(!transaction){stats.cpi_unavailable++;return;}
     if(transaction.slot!==slot||transaction.meta?.err!==null){stats.cpi_failures++;return;}
     const verified=decodeTransaction({signature:value.signature,slot,transaction});
     if(!record(verified,kind,notice,receipt,"CONFIRMED_INNER_INSTRUCTION"))stats.cpi_unavailable++;
    }).catch(()=>{stats.cpi_failures++;});
    pending.add(work);void work.finally(()=>pending.delete(work));
   }
   finishIfCapped();
  });
 });
}
