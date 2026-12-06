import {writeFile} from "node:fs/promises";
import {PUMPSWAP_PROGRAM_ID,decodePumpSwapLogs,decodePumpSwapTransaction,hasScopedPumpSwapInstruction} from "./pumpswap-events.mjs";
import {probeExactRoundTrip} from "./quote-probe.mjs";
import {observePumpSwap} from "./stream.mjs";

const WSOL="So11111111111111111111111111111111111111112";
const FX_URL="https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD";
const REFERENCES={
 NIS:{mint:"8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump",pool:"HDdRBMyVg8BXH8Zwz3EYLhsBfssS3RDncM16xa16bypB"},
 JESUS:{mint:"4nudep46jxo3zfFX17dtVGDSrw2PGGHuVioxXLbypump",pool:"6QBZTrQjWFe5o57yVivdHbjizXoWRV4pw5nZ9iCSgBby"}
};
const iso=x=>new Date(x).toISOString();
const [destination,secondsArg="65",name="NIS"]=process.argv.slice(2),seconds=Number(secondsArg);
if(!destination||!Object.hasOwn(REFERENCES,name)||!Number.isInteger(seconds)||seconds<10||seconds>120)throw Error("USAGE: node pilot.mjs REPORT.json [SECONDS_10_TO_120] [NIS|JESUS]");
const reference=REFERENCES[name];

async function referenceBudget(){
 try{
  const res=await fetch(FX_URL,{method:"GET",redirect:"error",signal:AbortSignal.timeout(6000)});
  if(!res.ok)throw Error("FX_HTTP_"+res.status);
  const body=await res.json(),rate=body.rates?.USD,age=Date.now()-Date.parse(body.date+"T00:00:00Z"),size=Math.floor(49.9*rate*1e6);
  if(body.base!=="EUR"||!Number.isFinite(rate)||rate<=0||rate>10||!Number.isFinite(age)||age<0||age>7*86_400_000||!Number.isSafeInteger(size)||size<=0)throw Error("FX_REFERENCE_INVALID");
  return {status:"EUR_REFERENCE",amountRaw:String(size),eur_stake:50,reserved_eur_fee:0.1,usd_per_eur:rate,rate_date:body.date,
   source:FX_URL,note:"Reference EUR/USD rate, modelled USDC/USD parity"};
 }catch(error){
  return {status:"USDC_DIAGNOSTIC_ONLY",amountRaw:"50000000",eur_stake:null,source:FX_URL,
   reason:error?.cause?.code??error?.message??"FX_UNAVAILABLE"};
 }
}

const budget=referenceBudget();
let liveProbe=null;
async function inspect(target,event){
 const selected=Date.now(),stake=await budget;
 const start=Date.now();
 let quote;
 try{quote=await probeExactRoundTrip({...target,amountRaw:stake.amountRaw});}
 catch{quote={status:"PROBE_FAILED",reason:"QUOTE_PROBE_EXCEPTION",request_count:null};}
 const done=Date.now();
 return {target,event,stake,quote,selected_at:iso(selected),quote_started_at:iso(start),quote_finished_at:iso(done),
  receive_to_quote_verdict_ms:event?done-Date.parse(event.received_at):null,
  event_to_quote_verdict_estimate_ms:event?.estimated_event_to_receive_ms!=null?done-Date.parse(event.received_at)+event.estimated_event_to_receive_ms:null,
  risk_check:"NOT_RUN_IN_OBSERVATION_PILOT",paper_booking:false};
}

const stream=await observePumpSwap({program:PUMPSWAP_PROGRAM_ID,trackedPool:reference.pool,durationMs:seconds*1000,
 maxNotifications:10_000,decodeLogs:decodePumpSwapLogs,decodeTransaction:decodePumpSwapTransaction,hasScopedInstruction:hasScopedPumpSwapInstruction,
 onEvent:row=>{
  if(liveProbe)return;
  if(row.stream==="tracked_pool")liveProbe=inspect(reference,row);
  else if(row.quote_mint===WSOL&&typeof row.base_mint==="string"&&row.base_mint!==WSOL)liveProbe=inspect({pool:row.pool_address,mint:row.base_mint},row);
 }});
const quote=await (liveProbe??inspect(reference,null));
const report={schema:"a02.pumpswap-observation-pilot.v1",mode:"PAPER_ONLY",no_trade:true,paper_bookings:0,
 quote_scope:liveProbe?"FIRST_VERIFIED_EVENT":"STATIC_REFERENCE_DIAGNOSTIC_ONLY",tracked_reference:{name,...reference},stream,quote};
await writeFile(destination,JSON.stringify(report,null,2)+"\n",{encoding:"utf8",flag:"wx"});
console.log(JSON.stringify({reference:name,quote_scope:report.quote_scope,stream:{status:stream.status,reason:stream.reason,handshake_ms:stream.handshake_ms,
 observed_until:stream.observed_until,stats:stream.stats},quote:{status:quote.quote.status,reason:quote.quote.reason,
 request_count:quote.quote.request_count,budget_status:quote.stake.status,receive_to_quote_verdict_ms:quote.receive_to_quote_verdict_ms,
 event_to_quote_verdict_estimate_ms:quote.event_to_quote_verdict_estimate_ms},report:destination},null,2));
