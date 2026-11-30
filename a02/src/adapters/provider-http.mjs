export class ProviderHttpError extends Error{
  constructor(code,message,details={}){
    super(message);
    this.name="ProviderHttpError";
    this.code=code;
    Object.assign(this,details);
  }
}
function nowIso(clock){
  const value=clock();
  const date=value instanceof Date?value:new Date(value);
  if(!Number.isFinite(date.getTime()))throw new TypeError("PROVIDER_CLOCK_INVALID");
  return date.toISOString();
}
export function asNumber(value){
  if(typeof value!=="number"&&(typeof value!=="string"||!value.trim()))return null;
  const n=typeof value==="number"?value:Number(value);
  return Number.isFinite(n)?n:null;
}
export function asInteger(value){
  const n=asNumber(value);
  return n!==null&&Number.isInteger(n)&&n>=0?n:null;
}
export async function requestJson({url,fetchImpl=globalThis.fetch,headers={},method="GET",body,timeoutMs=10000,rateLimiter=null,sourceId=null,limitPerMinute=null,clock=()=>new Date()}={}){
  if(typeof fetchImpl!=="function")throw new ProviderHttpError("UNAVAILABLE","FETCH_NOT_AVAILABLE");
  let quota=null;
  if(rateLimiter&&sourceId&&limitPerMinute)quota=await rateLimiter.acquire(sourceId,limitPerMinute,60000);
  const requested_at=nowIso(clock);
  let response;
  try{
    const options={method,headers:{accept:"application/json",...headers},signal:AbortSignal.timeout(timeoutMs)};
    if(body!==undefined)options.body=JSON.stringify(body);
    response=await fetchImpl(url,options);
  }catch(error){
    const timedOut=error?.name==="TimeoutError"||error?.name==="AbortError"||error?.code==="ETIMEDOUT";
    throw new ProviderHttpError(timedOut?"TIMEOUT":"UNAVAILABLE",timedOut?"PROVIDER_REQUEST_TIMEOUT":"PROVIDER_NETWORK_ERROR",{cause_code:error?.code??null,quota});
  }
  if(response.status===429){
    const raw=response.headers?.get?.("retry-after");
    const retry=raw&&Number.isFinite(Number(raw))?Number(raw):null;
    throw new ProviderHttpError("RATE_LIMITED","PROVIDER_RATE_LIMITED",{http_status:429,retry_after_seconds:retry,quota});
  }
  if(response.status===401||response.status===403)throw new ProviderHttpError("UNAVAILABLE","PROVIDER_AUTH_FAILED",{http_status:response.status,quota});
  if(!response.ok)throw new ProviderHttpError(response.status>=500?"UNAVAILABLE":"INVALID_RESPONSE","PROVIDER_HTTP_ERROR",{http_status:response.status,quota});
  let data;
  try{data=await response.json();}
  catch{throw new ProviderHttpError("INVALID_RESPONSE","PROVIDER_JSON_INVALID",{http_status:response.status,quota});}
  return{data,requested_at,received_at:nowIso(clock),http_status:response.status,quota};
}
