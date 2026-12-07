import path from "node:path";
import {buildLocalMarketShadow} from "../core/local-market-shadow.mjs";
import {persistTargetedHistory} from "./targeted-history.mjs";
import {writePaperPoolWatch} from "./paper-pool-sampler.mjs";
import {buildMarketCoverage,persistMarketCoverage} from "./market-coverage.mjs";
import {normalizeDexId} from "../adapters/pool-venue.mjs";
import {ingestDiscoveryReceipts} from "./discovery-inbox.mjs";
import {ingestPoolLeads} from "./pool-event-inbox.mjs";
import {mkdir,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {createCandidate,mergeCandidate,normalizeChainId,normalizeContractAddress,parseUtc,inspectClock} from "../core/index.mjs";
import {DiscoveryJournal,MarketHistoryStore,ShardedIndex,readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {validateCandidate,validateMarketPoint} from "../contracts/index.mjs";
import {inspectFeed,inspectScorecard} from "../contracts/feed-inspection.mjs";
import {screenOpportunityCatalog,selectOpportunityBatch,buildMarketEvidenceBatch} from "../core/opportunity-screen.mjs";
import {selectResearchRefreshBatch} from "../core/research-focus.mjs";

const CATALOG_PATH="catalog/candidates.json";
const HOLDINGS_PATH="portfolio/holdings.json";
const DOT_PATHS=[["dot-1","signals/dot-1.json"],["dot-2","signals/dot-2.json"],["dot-3","signals/dot-3.json"],["dot-4","signals/dot-4.json"]];

async function exists(file){try{await stat(file);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
function nowIso(clock){
 const value=clock(),date=value instanceof Date?value:new Date(value);
 if(!Number.isFinite(date.getTime()))throw new TypeError("CLOCK_RETURNED_INVALID_DATE");
 return date.toISOString();
}
function uniqueBy(items,keyFn){const map=new Map();for(const item of items??[])map.set(keyFn(item),item);return [...map.values()];}
function mergeHistory(existing,local){
 return uniqueBy([...(existing??[]),...(local??[])],p=>JSON.stringify([p.source_id,p.pool_address??null,p.observed_at]))
  .sort((a,b)=>Date.parse(a.observed_at)-Date.parse(b.observed_at)).slice(-100);
}
function mergeSources(existing,incoming){return uniqueBy([...(existing??[]),...(incoming??[])],s=>s.source_id+"|"+s.observed_at);}
function mergeRecoveredCandidate(remote,local){
 if(!remote)return local;if(!local)return remote;
 if(remote.asset_id!==local.asset_id)throw Error("RECOVERY_IDENTITY_MISMATCH");
 const latest=Date.parse(local.last_seen_at)>Date.parse(remote.last_seen_at)?local:remote;
 const first=Date.parse(local.first_discovered_at)<Date.parse(remote.first_discovered_at)?local.first_discovered_at:remote.first_discovered_at;
 const tracking={...remote.tracking};for(const [key,v] of Object.entries(local.tracking??{}))if(!tracking[key]||Date.parse(v.last_attempt_at)>Date.parse(tracking[key].last_attempt_at))tracking[key]=v;
 const poolDiscoveries=uniqueBy([...(remote.pool_discoveries??[]),...(local.pool_discoveries??[])],p=>p.pool_address).sort((a,b)=>Date.parse(a.received_at)-Date.parse(b.received_at)).slice(-16);
 return {...latest,first_discovered_at:first,market_history:mergeHistory(remote.market_history,local.market_history),sources:mergeSources(remote.sources,local.sources),...(poolDiscoveries.length?{pool_discoveries:poolDiscoveries}:{}),...(Object.keys(tracking).length?{tracking}:{})};
}
function validateCatalog(catalog){
 if(!catalog||catalog.schema_version!=="1.0.0"||catalog.mode!=="PAPER_ONLY"||!Array.isArray(catalog.candidates))throw new Error("CANDIDATE_CATALOG_INVALID");
 for(const candidate of catalog.candidates){const errors=validateCandidate(candidate);if(errors.length)throw new Error("CANDIDATE_INVALID:"+errors.join(","));}
}
function validateHoldings(holdings){
 if(!holdings||holdings.schema_version!=="1.0.0"||holdings.mode!=="PAPER_ONLY"||!Array.isArray(holdings.positions))throw new Error("HOLDINGS_INVALID");
 parseUtc(holdings.generated_at,"holdings.generated_at");
 for(const p of holdings.positions){
  if(!p||typeof p.chain_id!=="string"||typeof p.contract_address!=="string"||typeof p.opened_at!=="string"||!Number.isFinite(p.quantity)||p.quantity<=0||!["OPEN","CLOSED"].includes(p.status))throw new Error("HOLDING_POSITION_INVALID");
  parseUtc(p.opened_at,"position.opened_at");
 }
}
function sha256(value){return createHash("sha256").update(value,"utf8").digest("hex");}

function guardHolderEvidence(candidate,now,maxAgeSeconds=900){
 if(candidate.chain_id!=="solana:mainnet-beta")return candidate;
 const evidence=candidate.chain_evidence,holders=evidence?.holders;
 const age=Date.parse(now)-Date.parse(holders?.checked_at);
 const metricKeys=["max_owner_share_observed_pct","top_10_owner_share_observed_pct"];
 const validMetrics=metricKeys.every(key=>Number.isFinite(holders?.[key])&&holders[key]>=0&&holders[key]<=100);
 const valid=holders?.coverage_complete===true&&holders.coverage_status==="COMPLETE"&&holders.coverage_contract==="HELIUS_EMPTY_PAGE_RECONCILED_V1"&&holders.pagination_end_observed===true&&holders.supply_reconciled===true&&holders.status==="SUPPORTED"&&holders.risk_input_status==="AVAILABLE"&&holders.data_fields?.concentration==="SUPPORTED"&&candidate.capabilities?.holders==="SUPPORTED"&&candidate.chain_health==="AVAILABLE"&&Number.isFinite(age)&&age>=0&&age<maxAgeSeconds*1000&&validMetrics;
 if(valid)return candidate;
 const safe={...(holders??{})};
 for(const key of [...metricKeys,"top_holder_concentration_pct","top_10_holder_concentration_pct"])delete safe[key];
 safe.coverage_complete=false;safe.coverage_status="PARTIAL";safe.risk_input_status="UNAVAILABLE";
 safe.status=holders?.status==="NOT_CONFIGURED"?"NOT_CONFIGURED":holders?.status==="UNAVAILABLE"?"UNAVAILABLE":"PARTIAL";
 safe.data_fields={...safe.data_fields,concentration:"UNVERWERTBAR",unique_owner_count:"PARTIAL"};
 safe.coverage_reasons=[...new Set([...(Array.isArray(safe.coverage_reasons)?safe.coverage_reasons:[]),"HOLDER_EVIDENCE_NOT_RISK_ELIGIBLE"])];
 const status=evidence?.status==="SUPPORTED"?"PARTIAL":evidence?.status??"NOT_TESTED";
 return {...candidate,capabilities:{...candidate.capabilities,holders:candidate.capabilities?.holders==="NOT_CONFIGURED"?"NOT_CONFIGURED":"UNAVAILABLE"},chain_evidence:{...evidence,status,holders:safe}};
}

export class MarketCollector{
 constructor({providerRegistry,chainRegistry,transport,dataDir,config={},clock=()=>new Date(),opportunityRefresher=null}={}){
  if(!providerRegistry||typeof providerRegistry.list!=="function")throw new TypeError("PROVIDER_REGISTRY_REQUIRED");
  if(!transport||typeof transport.readFile!=="function"||typeof transport.writeLocalFile!=="function")throw new TypeError("GITHUB_TRANSPORT_REQUIRED");
  if(typeof dataDir!=="string"||!dataDir.trim())throw new TypeError("DATA_DIRECTORY_REQUIRED");
  this.opportunityRefresher=opportunityRefresher;
  this.providerRegistry=providerRegistry;this.chainRegistry=chainRegistry??{get:()=>null};this.transport=transport;
  this.dataDir=path.resolve(dataDir);this.config=config;this.clock=clock;this.chainChecksThisRun=0;this.chainQuotaEvents=[];
  this.index=new ShardedIndex(path.join(this.dataDir,"index"));
  this.journal=new DiscoveryJournal(path.join(this.dataDir,"journal","discovery.jsonl"));
  this.history=new MarketHistoryStore(path.join(this.dataDir,"history"));
  this.recoveredIndex=false;
 }
 async #status(value){await writeJsonAtomic(path.join(this.dataDir,"status","collector.json"),value);return value;}
 async initialize(){await mkdir(this.dataDir,{recursive:true});await this.index.initialize();await this.journal.load();}
 async #checkChainAdapter(chainId,address,existing,receivedAt){
  const fallback={market_data:"SUPPORTED",token_info:"NOT_CONFIGURED",holders:"NOT_CONFIGURED"};
  const adapter=this.chainRegistry.get(chainId);
  if(!adapter)return{chainHealth:"UNAVAILABLE",capabilities:fallback,evidence:{status:"NOT_CONFIGURED",reason:"NO_CHAIN_ADAPTER_REGISTERED"}};
  const prior=existing?.chain_evidence,refresh=this.config.runtime?.chain_evidence_refresh_seconds??900;
  const age=prior?.checked_at?Date.parse(receivedAt)-Date.parse(prior.checked_at):Infinity;
  if(prior?.checked_at&&prior.status!=="NOT_CONFIGURED"&&age>=0&&age<refresh*1000&&!(chainId==="solana:mainnet-beta"&&prior.holders?.coverage_contract!=="HELIUS_EMPTY_PAGE_RECONCILED_V1"))
   return{chainHealth:existing?.chain_health??"DEGRADED",capabilities:{...fallback,...(existing?.capabilities??{}),market_data:"SUPPORTED"},evidence:prior};
  const max=this.config.runtime?.chain_checks_per_run??1;
  if(this.chainChecksThisRun>=max){
   if(prior?.status==="NOT_CONFIGURED")return{chainHealth:existing?.chain_health??"UNAVAILABLE",capabilities:{...fallback,...(existing?.capabilities??{})},evidence:prior};
   return{chainHealth:existing?.chain_health??"DEGRADED",capabilities:{...fallback,token_info:prior?"STALE":"UNAVAILABLE",holders:prior?"STALE":"UNAVAILABLE"},
    evidence:prior?{...prior,status:"STALE",refresh_deferred:true}:{status:"NOT_TESTED",reason:"CHAIN_CHECK_BUDGET_EXHAUSTED"}};
  }
  this.chainChecksThisRun++;
  let health;try{health=await adapter.getHealth();}catch(e){health={health:"UNAVAILABLE",status:e.code??"UNAVAILABLE",reason:e.code??"CHAIN_HEALTH_CHECK_FAILED"};}
  let declared={};try{declared=await adapter.getCapabilities();}catch{declared={token_info:"UNAVAILABLE",holders:"UNAVAILABLE"};}
  const providerId=adapter.providerId??adapter.chainId??"unknown-chain-adapter";
  if(health?.health!=="AVAILABLE"){const quota=adapter.getQuotaReport?.()??[];this.chainQuotaEvents.push(...quota);return{chainHealth:health?.health??"UNAVAILABLE",capabilities:{...fallback,...declared,market_data:"SUPPORTED"},
   evidence:{provider_id:providerId,status:health?.status??"UNAVAILABLE",reason:health?.reason??"CHAIN_UNAVAILABLE",checked_at:nowIso(this.clock),...(quota.length?{quota}: {})}};}
  let tokenInfo,holders;
  try{tokenInfo=await adapter.getTokenInfo(address);}catch(e){tokenInfo={status:e.code??"UNAVAILABLE",reason:e.code??"CHAIN_TOKEN_INFO_FAILED"};}
  try{holders=await adapter.getHolders(address);}catch(e){holders={status:e.code??"UNAVAILABLE",reason:e.code??"CHAIN_HOLDER_QUERY_FAILED"};}
  const cap=v=>v?.status==="SUPPORTED"?"SUPPORTED":v?.status==="PARTIAL"?"STALE":v?.status==="NOT_CONFIGURED"?"NOT_CONFIGURED":"UNAVAILABLE";
  const evidenceStatus=tokenInfo?.status==="SUPPORTED"&&holders?.status==="SUPPORTED"?"SUPPORTED":
   (tokenInfo?.status==="NOT_CONFIGURED"||holders?.status==="NOT_CONFIGURED"?"NOT_CONFIGURED":"PARTIAL");
  const quota=adapter.getQuotaReport?.()??[];this.chainQuotaEvents.push(...quota);
  return{chainHealth:"AVAILABLE",capabilities:{market_data:"SUPPORTED",token_info:cap(tokenInfo),holders:holders?.coverage_complete===false?"UNAVAILABLE":cap(holders)},
   evidence:{provider_id:providerId,status:evidenceStatus,checked_at:nowIso(this.clock),health:{status:"AVAILABLE",slot:health.slot??null},
    token_info:tokenInfo??{status:"UNAVAILABLE"},holders:holders??{status:"UNAVAILABLE"},...(quota.length?{quota}: {})}};
 }
 async runOnce(){
  await this.initialize();this.chainChecksThisRun=0;
  const startedAt=nowIso(this.clock),providers=this.providerRegistry.list();this.chainQuotaEvents=[];
  if(!providers.length)return this.#status({process:"collector",status:"UNAVAILABLE",reason:"NO_MARKET_DATA_PROVIDERS_REGISTERED",generated_at:startedAt,providers:[],snapshots_received:0,snapshots_accepted:0,publication_status:"NOT_ATTEMPTED"});
  // A GitHub read failure must not stop local discovery or market sampling.
  // Without a verified remote base, never publish or dispatch from this pass.
  let remote=null,remoteReadError=null;
  let catalog={schema_version:"1.0.0",generated_at:startedAt,mode:"PAPER_ONLY",candidates:[]};
  try{
   const file=await this.transport.readFile(CATALOG_PATH);if(!file)throw Error("CANDIDATE_CATALOG_MISSING");
   const parsed=JSON.parse(file.content);validateCatalog(parsed);remote=file;catalog=parsed;
  }catch(error){remoteReadError={code:error?.code??"CATALOG_READ_FAILED",message:error?.message??"CATALOG_READ_FAILED",http_status:error?.status??null};}
  const candidates=new Map(catalog.candidates.map(c=>[c.asset_id,c])),providerResults=[];
  // The old collector restarted from the last successful GitHub snapshot after
  // every failed upload. Recover all still-local identities and observations.
  const localPath=path.join(this.dataDir,"catalog","candidates.json");
  const local=await readJson(localPath,null);
  if(local){validateCatalog(local);for(const c of local.candidates)candidates.set(c.asset_id,mergeRecoveredCandidate(candidates.get(c.asset_id),c));}
  if(!this.recoveredIndex){for(const c of await this.index.listRecords()){const errors=validateCandidate(c);if(errors.length)throw Error("LOCAL_INDEX_RECOVERY_INVALID:"+errors.join(","));candidates.set(c.asset_id,mergeRecoveredCandidate(candidates.get(c.asset_id),c));}}
  const discoveryIntake=await ingestDiscoveryReceipts({dataDir:this.dataDir,candidates,index:this.index,journal:this.journal,now:startedAt});
  const poolLeadIntake=await ingestPoolLeads({dataDir:this.dataDir,candidates,index:this.index,journal:this.journal,now:nowIso(this.clock)});
  const remoteById=new Map(catalog.candidates.map(c=>[c.asset_id,c]));
  const recoveredDiff=[...candidates.values()].some(c=>!remoteById.has(c.asset_id)||JSON.stringify(remoteById.get(c.asset_id))!==JSON.stringify(c));
  // Archive the pre-migration snapshots locally once; old Git commits are retained.
  if(remote&&typeof this.transport.writeCatalog==="function"&&!remote.manifestContent){
   const archivePath=path.join(this.dataDir,"catalog","migration","legacy-"+remote.blobSha+".json");
   if(!(await exists(archivePath)))await writeJsonAtomic(archivePath,catalog);
   if(local){const localArchive=path.join(this.dataDir,"catalog","migration","pre-shard-local.json");if(!(await exists(localArchive)))await writeJsonAtomic(localArchive,local);}
  }
  for(const [id,c] of candidates)candidates.set(id,guardHolderEvidence(c,startedAt,this.config.runtime?.chain_evidence_refresh_seconds??900));
  let accepted=0,rejected=0,received=0,trackingUpdates=0;
  const acceptedObservations=[];
  for(const provider of providers){
   const result={provider_id:provider.providerId,status:"UNKNOWN",snapshots_received:0,snapshots_accepted:0,issues:[],data_field_gaps:[]};
   let report={};
   try{
    const health=await provider.getHealth();
    if(health?.status!=="AVAILABLE"){result.status=health?.status??"UNAVAILABLE";result.issues.push("PROVIDER_NOT_AVAILABLE");providerResults.push(result);continue;}
    const snapshots=await provider.getMarketSnapshots({requested_at:startedAt,tracked_candidates:[...candidates.values()]});
    if(!Array.isArray(snapshots))throw Object.assign(new Error("PROVIDER_SNAPSHOTS_NOT_ARRAY"),{code:"INVALID_RESPONSE"});
    report=provider.getLastReport?.()??{};
    result.provider_report=report;result.data_fields=report.data_fields??{};result.quota=report.quota??[];result.discovery_scope=report.discovery_scope??"NOT_REPORTED";
    if(Array.isArray(report.issues))result.issues.push(...report.issues);
    for(const [field,state] of Object.entries(result.data_fields))if(state==="DATENFELD_FEHLT")result.issues.push("DATENFELD_FEHLT:"+field);
    result.snapshots_received=snapshots.length;received+=snapshots.length;
    for(const s of snapshots){
     try{
      const chainId=normalizeChainId(s.chain_id),address=normalizeContractAddress(chainId,s.contract_address);
      parseUtc(s.observed_at,"observed_at");
      const receivedAt=s.received_at??nowIso(this.clock);parseUtc(receivedAt,"received_at");
      if(inspectClock(s.observed_at,Date.parse(receivedAt),(this.config.max_future_clock_skew_seconds??60)*1000).status==="FUTURE")throw new Error("OBSERVATION_TIMESTAMP_IN_FUTURE");
      if(!Number.isFinite(s.price_usd)||s.price_usd<=0)throw new Error("PRICE_USD_INVALID");
      const dexId=normalizeDexId(s.dex_id);
      const point={chain_id:chainId,contract_address:address,observed_at:s.observed_at,received_at:receivedAt,
       source_id:typeof s.source_id==="string"&&s.source_id.trim()?s.source_id:provider.providerId,
       ...(dexId?{dex_id:dexId}:{}),
       ...(s.pool_address?{pool_address:s.pool_address}:{}),
       ...(s.source_url?{source_url:s.source_url}:{}),price_usd:s.price_usd,
       ...(s.liquidity_usd===undefined?{}:{liquidity_usd:s.liquidity_usd}),
       ...(s.volume_5m_usd===undefined?{}:{volume_5m_usd:s.volume_5m_usd}),
       ...(s.volume_1h_usd===undefined?{}:{volume_1h_usd:s.volume_1h_usd}),
       ...(s.buys_5m===undefined?{}:{buys_5m:s.buys_5m}),
       ...(s.sells_5m===undefined?{}:{sells_5m:s.sells_5m}),
       ...(Number.isInteger(s.buys_5m)&&Number.isInteger(s.sells_5m)?{transactions_5m:s.buys_5m+s.sells_5m}:{}),
       ...(s.unique_buyers_5m===undefined?{}:{unique_buyers_5m:s.unique_buyers_5m}),
       ...(s.unique_sellers_5m===undefined?{}:{unique_sellers_5m:s.unique_sellers_5m}),
       ...(s.market_cap_usd===undefined?{}:{market_cap_usd:s.market_cap_usd}),
       ...(s.data_quality?{data_quality:s.data_quality}:{})};
      const pointErrors=validateMarketPoint(point);if(pointErrors.length)throw Error("MARKET_POINT_INVALID:"+pointErrors.join(","));
      for(const [field,state] of Object.entries(s.data_quality??{}))if(state==="DATENFELD_FEHLT")result.data_field_gaps.push({field,status:state});
      const assetId=chainId+":"+address,existing=candidates.get(assetId)??null;
      if(existing)await this.journal.seedFirstDiscoveredAt(chainId,address,existing.first_discovered_at);
      const event=await this.journal.record({chain_id:chainId,contract_address:address,observed_at:s.observed_at,source_id:point.source_id,source_url:point.source_url??null,event_type:"OBSERVED",details:{provider_id:provider.providerId}});
      await this.history.append(point);
      const history=mergeHistory(existing?.market_history,await this.history.readLast(chainId,address,100));
      const chain=await this.#checkChainAdapter(chainId,address,existing,receivedAt);
      const identityStatus=existing?.identity_status==="EXTERNALLY_VERIFIED"?"EXTERNALLY_VERIFIED":(chain.evidence?.token_info?.status==="SUPPORTED"?"TECHNICALLY_VERIFIED":(existing?.identity_status??"UNCONFIRMED"));
      const incoming=createCandidate({chain_id:chainId,contract_address:address,first_discovered_at:existing?.first_discovered_at??event.first_discovered_at,
       last_seen_at:s.observed_at,identity_status:identityStatus,chain_health:chain.chainHealth,capabilities:chain.capabilities,
       lifecycle_status:existing?.lifecycle_status??"DISCOVERED",current_market:point,market_history:history,
       sources:[{source_id:point.source_id,...(point.source_url?{source_url:point.source_url}:{}),observed_at:s.observed_at,retrieved_at:receivedAt,independence_group:provider.providerId}]});
      incoming.chain_evidence=chain.evidence;
      const merged=guardHolderEvidence(existing?mergeCandidate(existing,incoming):incoming,nowIso(this.clock),this.config.runtime?.chain_evidence_refresh_seconds??900);
      merged.market_history=history;merged.sources=mergeSources(existing?.sources,incoming.sources);
      const errors=validateCandidate(merged);if(errors.length)throw new Error("CANDIDATE_INVALID:"+errors.join(","));
      candidates.set(merged.asset_id,merged);await this.index.upsert(merged);accepted++;result.snapshots_accepted++;
      acceptedObservations.push({...point,provider_id:provider.providerId});
     }catch(error){rejected++;result.issues.push(error.code?error.code+":"+error.message:(error.message??"SNAPSHOT_REJECTED"));}
    }
    const missing=Object.values(result.data_fields).includes("DATENFELD_FEHLT");
    result.status=report.status==="PARTIAL"||result.issues.length||missing?"PARTIAL":"AVAILABLE";
   }catch(error){result.status=["RATE_LIMITED","TIMEOUT","UNAVAILABLE","INVALID_RESPONSE","NOT_CONFIGURED"].includes(error.code)?error.code:"FAILED";
    result.issues.push(error.code?error.code+":"+error.message:(error.message??"PROVIDER_FAILED"));}
   // Persist attempt timestamps even when the requested token no longer has a pool.
   // These are scheduler metadata, not price observations.
   const tracking=report.tracking??provider.getLastReport?.()?.tracking;
   if(tracking){
    result.tracking=tracking;
    for(const attempt of tracking.attempted??[]){
     const candidate=candidates.get(attempt.asset_id);if(!candidate)continue;
     const previous=candidate.tracking?.[provider.providerId]?.last_attempt_at;
     if(!previous||Date.parse(attempt.attempted_at)>Date.parse(previous)){
      candidate.tracking={...candidate.tracking,[provider.providerId]:{last_attempt_at:attempt.attempted_at}};
      trackingUpdates++;
     }
    }
   }
   providerResults.push(result);
  }
  let marketCoverage;
  try{
   const report=buildMarketCoverage({now:Date.parse(nowIso(this.clock)),scanStartedAt:startedAt,
    catalogCandidates:candidates.values(),acceptedObservations,providerReports:providerResults});
   await persistMarketCoverage(this.dataDir,report);
   marketCoverage={status:"READY",generated_at:report.generated_at,global_market_coverage:report.global_market_coverage};
  }catch{
   marketCoverage={status:"ERROR",reason:"MARKET_COVERAGE_PERSIST_FAILED"};
  }
  // Research-only local assessment before any GitHub catalog upload. A
  // failed shadow analysis does not block the collector or confer trade authority.
  const shadowPath=path.join(this.dataDir,"opportunities","local-market-shadow.json");
  let localMarketShadow;
  try{
   const assessment=buildLocalMarketShadow({mode:"PAPER_ONLY",candidates:[...candidates.values()]},{nowMs:Date.parse(nowIso(this.clock))});
   await writeJsonAtomic(shadowPath,assessment);
   localMarketShadow={status:assessment.status,generated_at:assessment.generated_at,counts:assessment.counts,no_trade:true};
  }catch(error){
   localMarketShadow={status:"ERROR",generated_at:nowIso(this.clock),reason:error?.code??error?.message??"SHADOW_FAILED",no_trade:true};
   await writeJsonAtomic(shadowPath,{schema_version:"a02.local-market-shadow.v1",mode:"PAPER_ONLY",trade_status:"BLOCKED_RESEARCH_PILOT",...localMarketShadow,leads:[]}).catch(()=>{});
  }
  let paperPoolWatch;
  if(this.config.runtime?.integration_stage==="PAPER_LOCAL"){
   try{paperPoolWatch={status:"READY",targets:await writePaperPoolWatch(this.dataDir,candidates.values(),Date.parse(nowIso(this.clock)))};}
   catch{paperPoolWatch={status:"ERROR",reason:"PAPER_POOL_WATCH_WRITE_FAILED"};}
  }
  let publication=null,publicationError=remoteReadError;
  if(accepted||trackingUpdates||recoveredDiff||(remote&&typeof this.transport.writeCatalog==="function"&&!remote.manifestContent)){
   const output={schema_version:"1.0.0",generated_at:nowIso(this.clock),mode:"PAPER_ONLY",candidates:[...candidates.values()].sort((a,b)=>a.asset_id.localeCompare(b.asset_id))};
   // Compact JSON preserves every field while reducing the API payload.
   const content=JSON.stringify(output)+String.fromCharCode(10);
   await writeJsonAtomic(path.join(this.dataDir,"catalog","candidates.json"),output);
   this.recoveredIndex=true;
   if(remote)try{
    publication=await withFileLock(path.join(this.dataDir,"locks","github-write.lock"),()=>typeof this.transport.writeCatalog==="function"?this.transport.writeCatalog(content,{message:"Update A02 candidate catalog shards from market collector",expectedBlobSha:remote.blobSha}):this.transport.writeLocalFile(CATALOG_PATH,content,{message:"Update A02 candidate catalog from market collector",expectedBlobSha:remote.blobSha}));
   }catch(error){
    publicationError={code:error?.code??"CATALOG_PUBLICATION_FAILED",message:error?.message??"CATALOG_PUBLICATION_FAILED",http_status:error?.status??null,details:error?.details??null,content_bytes:Buffer.byteLength(content,"utf8")};
   }
  }
  this.recoveredIndex=true;
  // Full local screen each collector pass, independent from Dot execution.
  // Preview only: no dispatch is recorded, no trading decision is made.
  let opportunityScreen;
  try{
   const screenCatalog={mode:"PAPER_ONLY",candidates:[...candidates.values()]};
   const screen=screenOpportunityCatalog(screenCatalog,{nowMs:Date.parse(nowIso(this.clock))});
   const preview=selectOpportunityBatch(screen);
   const evidence=buildMarketEvidenceBatch(screenCatalog,screen,preview);
   await writeJsonAtomic(path.join(this.dataDir,"opportunities","screen.json"),screen);
   await writeJsonAtomic(path.join(this.dataDir,"opportunities","preview.json"),{...evidence,dispatch_status:"NOT_DISPATCHED",selection:preview});
   opportunityScreen={status:"SCREENED",generated_at:screen.generated_at,counts:screen.counts,preview_count:preview.selected.length,dispatch_status:"NOT_DISPATCHED",global_market_coverage:"UNKNOWN"};
   if(this.opportunityRefresher){
    const livePath=path.join(this.dataDir,"opportunities","live-evidence.json");
    // Invalidate previous success before new network calls.
    await writeJsonAtomic(livePath,{mode:"PAPER_ONLY",no_trade:true,status:"REFRESHING",generated_at:nowIso(this.clock),dispatch_status:"NOT_DISPATCHED",candidates:[]});
    try{
     // Track real targeted refresh attempts, not previews or Dot dispatches.
     // Persist the attempt before I/O, so a restart cannot keep selecting
     // the same first asset. The base provider rotation still sees thin pools.
     const rotationPath=path.join(this.dataDir,"opportunities","refresh-rotation.json");
     const rotation=await readJson(rotationPath,{schema_version:"a02.refresh-rotation.v1",last_attempt:{}});
     if(rotation.schema_version!=="a02.refresh-rotation.v1"||!rotation.last_attempt||typeof rotation.last_attempt!=="object"||Array.isArray(rotation.last_attempt))throw Error("REFRESH_ROTATION_INVALID");
     const lastAttempt=Object.fromEntries(screen.rows.filter(row=>Number.isFinite(Date.parse(rotation.last_attempt[row.asset_id]))).map(row=>[row.asset_id,rotation.last_attempt[row.asset_id]]));
     // If publication failed, only send fresh evidence for identities
     // already present in the last readable GitHub catalog. Unpublished
     // discoveries remain in the local snapshot/journal, not in Dot inputs.
     const remoteIds=new Set(catalog.candidates.map(c=>c.asset_id));
     const excluded=publicationError&&remote?screen.rows.filter(r=>!remoteIds.has(r.asset_id)).map(r=>r.asset_id):[];
     const chosen=selectResearchRefreshBatch(screen,{limit:this.opportunityRefresher.maxTargets,lastDispatched:lastAttempt,excluded,previousFocus:rotation.focus??[],nowMs:Date.parse(screen.generated_at)});
     for(const id of chosen.selected)lastAttempt[id]=nowIso(this.clock);
     await writeJsonAtomic(rotationPath,{schema_version:"a02.refresh-rotation.v1",last_attempt:lastAttempt,focus:chosen.focus});
     const rows=new Map(screen.rows.map(row=>[row.asset_id,row]));
     const targets=chosen.selected.map(id=>{const row=rows.get(id);return {asset_id:id,chain_id:row.chain_id,contract_address:row.contract_address,pool_address:row.pool_address};});
     const refreshed=await this.opportunityRefresher.refresh(targets);
     // Research history is optional enrichment; a cache error must not hide a valid live refresh.
     let retained;
     try{retained=await persistTargetedHistory(this.dataDir,refreshed,targets,Date.parse(nowIso(this.clock)));}
     catch(error){retained={status:"ERROR",reason:error?.code??error?.message??"TARGET_HISTORY_WRITE_FAILED"};}
     await writeJsonAtomic(livePath,{...refreshed,screen_generated_at:screen.generated_at,selection:chosen,...(!remote?{dispatch_status:"LOCAL_ONLY"}:{})});
     opportunityScreen.live_refresh={status:refreshed.status,generated_at:refreshed.generated_at,counts:refreshed.counts,retained_history:retained,...(!remote?{dispatch_status:"LOCAL_ONLY"}:{})};
    }catch(error){
     const failed={mode:"PAPER_ONLY",no_trade:true,status:"ERROR",generated_at:nowIso(this.clock),dispatch_status:"NOT_DISPATCHED",reason:error?.code??"REFRESH_FAILED",candidates:[]};
     await writeJsonAtomic(livePath,failed);
     opportunityScreen.live_refresh={status:failed.status,generated_at:failed.generated_at,reason:failed.reason};
    }
   }else opportunityScreen.live_refresh={status:"NOT_CONFIGURED"};
  }catch(error){
   opportunityScreen={status:"ERROR",generated_at:nowIso(this.clock),reason:error?.code??error?.message??"SCREEN_FAILED",dispatch_status:"NOT_DISPATCHED"};
   // A previous preview must never be treated as a fresh successful scan.
   await writeJsonAtomic(path.join(this.dataDir,"opportunities","preview.json"),{mode:"PAPER_ONLY",no_trade:true,...opportunityScreen,candidates:[]}).catch(()=>{});
   await writeJsonAtomic(path.join(this.dataDir,"opportunities","live-evidence.json"),{mode:"PAPER_ONLY",no_trade:true,...opportunityScreen,candidates:[]}).catch(()=>{});
  }
  const errorStates=new Set(["FAILED","UNAVAILABLE","TIMEOUT","RATE_LIMITED","INVALID_RESPONSE","NOT_CONFIGURED"]);
  const failed=providerResults.some(p=>errorStates.has(p.status)),partial=providerResults.some(p=>p.status==="PARTIAL");
  let status;
  if(accepted===0&&failed){const states=providerResults.filter(p=>errorStates.has(p.status)).map(p=>p.status);status=states.length&&states.every(x=>x===states[0])?states[0]:"UNAVAILABLE";}
  else if(accepted===0)status="NO_NEW_MARKET_DATA";
  else status=failed||partial||rejected?"PARTIAL":"SUCCESS";
  if(discoveryIntake.invalid_receipts&&status==="SUCCESS")status="PARTIAL";
  if(publicationError)status=accepted>0?"PARTIAL":"ERROR";
  const gapMap=new Map();
  for(const p of providerResults){
   for(const [field,state] of Object.entries(p.data_fields??{}))if(state==="DATENFELD_FEHLT")gapMap.set(p.provider_id+":"+field,{provider_id:p.provider_id,field,status:state});
   for(const gap of p.data_field_gaps??[])gapMap.set(p.provider_id+":"+gap.field,{provider_id:p.provider_id,...gap});
  }
  const dataFieldGaps=[...gapMap.values()];
  return this.#status({process:"collector",status,generated_at:nowIso(this.clock),mode:"PAPER_ONLY",providers:providerResults,
   snapshots_received:received,snapshots_accepted:accepted,snapshots_rejected:rejected,tracking_updates:trackingUpdates,local_catalog_recovered:recoveredDiff,run_duration_seconds:(Date.parse(nowIso(this.clock))-Date.parse(startedAt))/1000,data_field_gaps:dataFieldGaps,market_coverage:marketCoverage,
   discovery_intake:discoveryIntake,pool_event_intake:poolLeadIntake,local_market_shadow:localMarketShadow,opportunity_screen:opportunityScreen,...(paperPoolWatch?{paper_pool_watch:paperPoolWatch}:{}),catalog_read_status:remote?"VERIFIED":"FAILED",publication_status:publicationError?"FAILED":publication?"VERIFIED":"NOT_ATTEMPTED",...(publicationError?{last_error:publicationError}:{}),source_quotas:[...providerResults.flatMap(p=>p.quota??[]),...this.chainQuotaEvents],...(publication?{publication}:{})});
 }
}

export class PaperEngine{
 constructor({transport,dataDir,config={},clock=()=>new Date()}={}){
  if(!transport||typeof transport.readFile!=="function"||typeof transport.writeLocalFile!=="function")throw new TypeError("GITHUB_TRANSPORT_REQUIRED");
  if(typeof dataDir!=="string"||!dataDir.trim())throw new TypeError("DATA_DIRECTORY_REQUIRED");
  this.transport=transport;this.dataDir=path.resolve(dataDir);this.config=config;this.clock=clock;
 }
 async #status(value){await writeJsonAtomic(path.join(this.dataDir,"status","engine.json"),value);return value;}
 async initialize(){await mkdir(this.dataDir,{recursive:true});}
 async #readFeed(dotId,pathName,nowMs,holdingsHash,holdingsGeneratedAt){
  try{return inspectFeed({dotId,path:pathName,file:await this.transport.readFile(pathName),nowMs,holdingsHash,holdingsGeneratedAt,maxHoldingsAgeSeconds:this.config.runtime?.holdings_max_age_seconds??this.config.holdings_max_age_seconds??300});}
  catch(error){return{dot_id:dotId,path:pathName,status:"ERROR",freshness_status:"UNKNOWN",publication_status:"UNKNOWN",actionable:false,issues:[error.code??"READ_FAILED"]};}
 }
 async runOnce(){
  await this.initialize();const now=nowIso(this.clock),nowMs=Date.parse(now);
  // Holdings is a small, independent prerequisite for new research jobs.
  // Never wait on full catalog expansion or obsolete Dot feeds to renew it.
  const holdingsFile=await this.transport.readFile(HOLDINGS_PATH);
  if(!holdingsFile)return this.#status({process:"engine",status:"BLOCKED",reason:"HOLDINGS_MISSING",generated_at:now});
  const holdings=JSON.parse(holdingsFile.content);validateHoldings(holdings);
  const holdingsAgeMs=nowMs-parseUtc(holdings.generated_at,"holdings.generated_at");
  if(inspectClock(holdings.generated_at,nowMs,(this.config.max_future_clock_skew_seconds??60)*1000).status==="FUTURE")return this.#status({process:"engine",status:"BLOCKED",reason:"HOLDINGS_TIMESTAMP_IN_FUTURE",generated_at:now,holdings_generated_at:holdings.generated_at,holdings_age_seconds:holdingsAgeMs/1000});
  const interval=(this.config.runtime?.holdings_publish_interval_seconds??this.config.holdings_publish_interval_seconds??240)*1000,maxAge=this.config.runtime?.holdings_max_age_seconds??this.config.holdings_max_age_seconds??300;
  let publication=null,publishedContent=null;
  if(holdingsAgeMs>=interval){
   const updated={...holdings,generated_at:now},content=JSON.stringify(updated,null,2)+"\n";
   await writeJsonAtomic(path.join(this.dataDir,"portfolio","holdings.json"),updated);
   publication=await withFileLock(path.join(this.dataDir,"locks","github-write.lock"),()=>this.transport.writeLocalFile(HOLDINGS_PATH,content,{message:"Refresh A02 PAPER_ONLY holdings snapshot",expectedBlobSha:holdingsFile.blobSha}));
   publishedContent=content;
  }
  // Persist the verified heartbeat before optional legacy monitoring, so
  // slow catalog expansion cannot hide a successful renewal.
  const effectiveAge=publication?0:holdingsAgeMs;
  const holdingsStatus={generated_at:publication?now:holdings.generated_at,age_seconds:Number((effectiveAge/1000).toFixed(3)),max_age_seconds:maxAge,fresh:effectiveAge>=0&&effectiveAge<=maxAge*1000,publication_status:publication?"VERIFIED":"NOT_DUE",...(publication?{publication}:{})};
  const baseStatus={process:"engine",generated_at:now,mode:"PAPER_ONLY",open_positions:holdings.positions.filter(p=>p.status==="OPEN").length,holdings:holdingsStatus,decision_mapping_status:"NOT_CONFIGURED",decisions_created:0};
  await this.#status({...baseStatus,status:"LEGACY_MONITOR_PENDING",catalog_status:"NOT_CHECKED"});
  let catalog=null,catalogReason=null;
  try{const f=await this.transport.readFile(CATALOG_PATH);if(!f)catalogReason="CANDIDATE_CATALOG_MISSING";else{const c=JSON.parse(f.content);validateCatalog(c);catalog=c;}}catch(e){catalogReason=e?.code??"CATALOG_READ_OR_VALIDATION_FAILED";}
  if(!catalog)return this.#status({...baseStatus,status:"BLOCKED",reason:catalogReason,catalog_status:"UNAVAILABLE",candidate_count:null,dot_feeds:[],scorecard:{status:"NOT_CHECKED",actionable:false},fresh_dot_feeds:0});
  // Bind all legacy feed checks to the effective verified holdings snapshot.
  const holdingsHash=sha256(publishedContent??holdingsFile.content);
  const feeds=await Promise.all(DOT_PATHS.map(([id,p])=>this.#readFeed(id,p,nowMs,holdingsHash,holdingsStatus.generated_at)));
  let scorecard;try{scorecard=inspectScorecard({file:await this.transport.readFile("reports/dot-5-scorecard.json"),feeds,nowMs});}catch(error){scorecard={status:"ERROR",verification_status:"NOT_VERIFIED",actionable:false,issues:[error.code??"READ_FAILED"]};}
  return this.#status({...baseStatus,status:"MONITORING_ONLY",catalog_status:"VERIFIED",candidate_count:catalog.candidates.length,
   dot_feeds:feeds,scorecard,fresh_dot_feeds:feeds.filter(f=>f.freshness_status==="FRESH").length,
   note:"Legacy monitoring only. V2 paper simulation is performed by the separate verified research coordinator."});
 }
}
