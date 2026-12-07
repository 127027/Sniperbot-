import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {LocalPaperRuntime,readPaperState,paperDashboard} from "../src/runtime/local-paper-runtime.mjs";
import {recordHourlyPaperStatus} from "../src/runtime/paper-hourly.mjs";
import {PaperQuoteEvidence} from "../src/adapters/paper-quote-evidence.mjs";
import {DashboardService} from "../src/runtime/dashboard.mjs";
import {writeJsonAtomic} from "../src/storage/index.mjs";
const now=Date.parse("2026-12-03T19:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString();
const mint="So11111111111111111111111111111111111111112",pool="11111111111111111111111111111111",chain="solana:mainnet-beta",asset=chain+":"+mint,usdc="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const report=(action,cycle="cycle-"+action)=>{const run_id="run-"+cycle;return {schema_version:"a02.paper-decision-report.v1",mode:"PAPER_ONLY",no_trade:true,status:"INSUFFICIENT_DATA",cycle_id:cycle,research_signals:{signals:[{asset_id:asset,chain_id:chain,contract_address:mint,pool_address:pool,action,run_id,cycle_id:cycle,signal_id:run_id+":"+asset+":"+action,rank:action==="BUY"?1:null,authority:"DOT_5",mode:"PAPER_ONLY",status:"CONDITIONAL_RESEARCH_SIGNAL",execution_status:"BLOCKED_RESEARCH_PILOT",generated_at:t(-20),expires_at:t(100)}],unreviewed_open_asset_ids:[]}};};
const holder={status:"SUPPORTED",coverage_contract:"HELIUS_EMPTY_PAGE_RECONCILED_V1",coverage_status:"COMPLETE",coverage_complete:true,pagination_end_observed:true,supply_reconciled:true,risk_input_status:"AVAILABLE",data_fields:{concentration:"SUPPORTED"},missing_owner_count:0,missing_amount_count:0,missing_address_count:0,duplicate_account_count:0,conflicting_account_count:0,coverage_reasons:[],accounted_supply_raw:"1000000",max_owner_share_observed_pct:10,top_10_owner_share_observed_pct:50,checked_at:t(-1)};
function providers({badPool=false,badHolder=false,activeAuthority=false,transaction=false}={}){
 const calls=[];let sellAmount="50000000";
 const solanaAdapter={async getClassicMintProof(address){assert.equal(address,mint);return {status:"VERIFIED_CLASSIC_SPL",owner:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",supply_raw:"1000000",decimals:6,mint_authority:activeAuthority?mint:null,freeze_authority:null,checked_at:t(-1)};},async getHolders(address){assert.equal(address,mint);return {...holder,coverage_complete:!badHolder};}};
 const fetchImpl=async(url,o)=>{const u=new URL(url);calls.push({url,method:o.method});assert.equal(o.method,"GET");assert.equal(u.searchParams.has("taker"),false);let value;if(u.hostname==="api.frankfurter.dev")value={base:"EUR",rates:{USD:1.04},date:"2026-12-03"};else{assert.equal(u.hostname,"api.jup.ag");assert.equal(u.pathname,"/swap/v2/order");const inputMint=u.searchParams.get("inputMint"),outputMint=u.searchParams.get("outputMint"),inAmount=u.searchParams.get("amount"),outAmount=inputMint===usdc?"10000000":sellAmount;value={inputMint,outputMint,inAmount,outAmount,otherAmountThreshold:outAmount,transaction:transaction?"unexpected":null,routePlan:[{swapInfo:{ammKey:badPool?mint:pool,inputMint,outputMint,inAmount,outAmount}}]};}return {ok:true,json:async()=>value};};
 const adapter=new PaperQuoteEvidence({solanaAdapter,fetchImpl,clock:()=>now,delay:async()=>{},jupiterKey:null});
 return {adapter,calls,setSell:v=>sellAmount=v};
}
async function temp(fn){const dir=await mkdtemp(path.join(os.tmpdir(),"a02-night-"));try{return await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test("read-only paper adapter binds exact pool, minimum quantity and scoped risk; rejects unsupported evidence",async()=>{
 const p=providers(),s=report("BUY").research_signals.signals[0],x=await p.adapter.collect(s,null);
 assert.equal(p.calls.length,3);assert.equal(x.quote.quantity_raw,"10000000");assert.equal(x.risk.sellability,"QUOTED_NOT_EXECUTED");assert.equal(x.risk.scope,"CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY");assert.equal(x.quote.net_exit_cents,4797);
 for(const opts of [{badPool:true},{badHolder:true},{activeAuthority:true},{transaction:true}])await assert.rejects(providers(opts).adapter.collect(s,null));
});
test("local runtime initializes 500 EUR, persists simulated BUY then SELL, deduplicates after restart, exposes blocked reason",()=>temp(async dir=>{
 const p=providers(),opts={dataDir:dir,evidence:p.adapter,clock:()=>now,maxChecks:2},a=new LocalPaperRuntime(opts);
 await a.initialize();assert.equal((await readPaperState(dir)).ledger.cash_cents,50000);
 const buy=report("BUY"),x=await a.processVerifiedReport(buy);assert.equal(x.status,"PAPER_FILLS");assert.equal(x.buy_count,1);
 let s=await readPaperState(dir);assert.equal(s.ledger.cash_cents,45000);assert.equal(s.ledger.positions.length,1);assert.equal(s.attempts[0].proof.scope,"CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY");
 const before=p.calls.length,b=new LocalPaperRuntime(opts);await b.initialize();assert.deepEqual(await b.processVerifiedReport(buy),x);assert.equal(p.calls.length,before);
 p.setSell("65000000");const y=await b.processVerifiedReport(report("SELL"));assert.equal(y.sell_count,1);s=await readPaperState(dir);assert.equal(s.ledger.cash_cents,51240);assert.equal(s.ledger.realized_pnl_cents,1240);assert.equal(s.ledger.positions.length,0);
 const failed=new LocalPaperRuntime({...opts,evidence:providers({badPool:true}).adapter});assert.equal((await failed.processVerifiedReport(report("BUY","blocked"))).status,"SIGNALS_BLOCKED");
 const ui=paperDashboard(await readPaperState(dir),now);assert.equal(ui.buy_count,1);assert.equal(ui.sell_count,1);assert.equal(ui.realized_pnl_cents,1240);assert.equal(ui.attempts[0].reason,"EXACT_POOL_QUOTE_UNAVAILABLE");assert.equal(ui.unrealized_pnl_cents,null);assert.equal(ui.real_money,false);
}));
test("hourly status does not need GitHub or completed cycle; records gap without fake backfill",()=>temp(async dir=>{
 const p=providers(),a=new LocalPaperRuntime({dataDir:dir,evidence:p.adapter,clock:()=>now});await a.initialize();await a.processVerifiedReport(report("BUY"));
 await writeJsonAtomic(path.join(dir,"status","collector.json"),{status:"PARTIAL",generated_at:t(3590),publication_status:"FAILED"});
 await writeJsonAtomic(path.join(dir,"coordination","research-poll-v2-state.json"),{phase:"WAITING",cycle_id:"next",job:{dot_id:"dot-1"}});
 const x=await recordHourlyPaperStatus(dir,now+3600000);assert.equal(x.buy_count,1);assert.equal(x.sell_count,0);assert.equal(x.cycle_status,"WAITING");assert.equal(x.publication_status,"FAILED");assert.deepEqual(await recordHourlyPaperStatus(dir,now+3600100),x);
 await recordHourlyPaperStatus(dir,now+3*3600000);const h=JSON.parse(await readFile(path.join(dir,"status","paper-hourly.json"),"utf8"));assert.equal(h.rows.length,2);assert.equal(h.rows.at(-1).status,"COLLECTOR_STALE_OR_UNAVAILABLE");
}));
test("dashboard API and actual HTML script show fills, blocked signals and unavailable values",()=>temp(async dir=>{
 const p=providers(),a=new LocalPaperRuntime({dataDir:dir,evidence:p.adapter,clock:()=>now});await a.initialize();await a.processVerifiedReport(report("BUY"));
 let remoteReads=0;
 const transport={async readFile(){remoteReads++;return null;},async getBranchHead(){remoteReads++;return null;}};
 const service=new DashboardService({transport,dataDir:dir,clock:()=>new Date(now),cacheMs:0});
 const local=await service.getLocalPaperState();
 assert.equal(remoteReads,0);
 const state=await service.getState();
 assert.deepEqual(state.local_paper,local.local_paper);
 assert.equal(state.local_paper.cash_cents,45000);assert.equal(state.local_paper.events[0].action,"BUY");assert.equal(state.local_paper.positions.length,1);
 const html=await readFile(new URL("../dashboard/index.html",import.meta.url),"utf8"),ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);assert.equal(new Set(ids).size,ids.length);
 function node(){return {textContent:"",value:"",dataset:{},children:[],append(...x){this.children.push(...x);},replaceChildren(){this.children=[];},addEventListener(){}};}
 const nodes=new Map(ids.map(id=>[id,node()]));const document={getElementById:id=>{if(!nodes.has(id))throw Error("MISSING_DOM_ID:"+id);return nodes.get(id);},createElement:()=>node()};
 let localDown=false,currentRole=1,protocol="V2";
 const sandbox={document,AbortSignal,Intl,fetch:async url=>{
  if(url==="/api/state"||localDown)throw Error("offline fixture");
  assert.equal(url,"/api/strategy");
  const research={dispatch_mode:"POLL",cycle_id:"test-cycle",status:"WAITING",updated_at:"2026-11-30T10:00:00.000Z",roles:[
   {dot_id:"dot-1",status:currentRole===1?"WAITING":"ACCEPTED"},
   {dot_id:"dot-2",status:currentRole===1?"NOT_REACHED":"WAITING"}
  ]};
  return {ok:true,json:async()=>({...local,strategy_mode:"PAPER_LOCAL",status:"MONITORING",research,research_protocol:protocol,
   coordinator_progress:{status:"WAITING",stage:"WAITING",generated_at:"2026-11-30T10:00:30.000Z"},
   market_coverage:{status:"READY",generated_at:"2026-11-30T10:00:30.000Z",global_market_coverage:"UNKNOWN",
    catalog:{known_assets:1,by_chain:[{chain_id:"solana:mainnet-beta",known_assets:1,fresh_90s:1,fresh_300s:1,stale:0}]},
    observations:{accepted:1,unique_pools:1,by_venue:[{chain_id:"solana:mainnet-beta",provider_id:"dexscreener",dex_id:null,accepted:1,unique_pools:1,age:{p95_ms:1000}}]},
    provider_tracking:[{provider_id:"dexscreener",attempted_assets:1,covered_attempted_assets:1,unmatched_attempted_assets:0,deferred_assets:0}]},
   parallel_research:protocol==="V3"?{status:"RETRY_CHECK",reason:"GITHUB_NETWORK_OR_TIMEOUT"}:{status:"NOT_ACTIVATED"}})};
 },setInterval(){}};
 const script=html.split("<script>")[1].split("</script>")[0];const entry='$("candidateSearch").addEventListener';const context=vm.createContext(sandbox);vm.runInContext(script.slice(0,script.indexOf(entry)),context);await vm.runInContext("refreshStrategy()",context);
 assert.match(nodes.get("paperCash").textContent,/450,00/);assert.match(nodes.get("paperPnl").textContent,/0,00/);assert.equal(nodes.get("paperOpen").textContent,1);assert.equal(nodes.get("localPaperEvents").children[0].children[0].textContent,"BUY");assert.equal(nodes.get("localPaperPositions").children[0].children[0].textContent,asset);
 assert.deepEqual(nodes.get("researchSteps").children.slice(0,2).map(x=>x.dataset.state),["WAITING","NOT_REACHED"]);
 assert.match(nodes.get("researchMeta").textContent,/Letzte Auftragsänderung/);
 assert.match(nodes.get("researchProgress").textContent,/Letzte Koordinatorprüfung/);
 assert.equal(nodes.get("researchHeading").textContent,"Research Control · V2");
 assert.match(nodes.get("coverageMeta").textContent,/1 übernommene Kursmessungen.*Gesamtmarktabdeckung unbekannt/);
 assert.equal(nodes.get("coverageVenues").children[0].children[2].textContent,"Unbekannt");
 assert.equal(nodes.get("coverageTracking").children[0].children[1].textContent,"1");
 await vm.runInContext("refresh()",context);assert.match(nodes.get("paperCash").textContent,/450,00/);assert.match(nodes.get("updated").textContent,/GitHub-Daten/);
 currentRole=2;await vm.runInContext("refreshStrategy()",context);
 assert.deepEqual(nodes.get("researchSteps").children.slice(0,2).map(x=>x.dataset.state),["ACCEPTED","WAITING"]);
 protocol="V3";await vm.runInContext("refreshStrategy()",context);
 assert.match(nodes.get("researchHeading").textContent,/V2-Archiv \(inaktiv\)/);
 assert.match(nodes.get("researchMeta").textContent,/V3 konfiguriert · V2-Archivstand/);
 assert.match(nodes.get("researchProgress").textContent,/Letzte V2-Prüfung \(Archiv\)/);
 assert.match(nodes.get("paperResearchHeading").textContent,/V2-Archiv \(inaktiv\)/);
 assert.match(nodes.get("parallelMeta").textContent,/V3 konfiguriert · RETRY_CHECK · GITHUB_NETWORK_OR_TIMEOUT/);
 assert.match(nodes.get("parallelScope").textContent,/ohne Freigabe zur Paper-Buchung/);
 assert.match(nodes.get("paperCash").textContent,/450,00/);
 localDown=true;await vm.runInContext("refreshStrategy()",context);assert.equal(nodes.get("paperCash").textContent,"–");assert.match(nodes.get("localPaperStatus").textContent,/NICHT AKTUELL/);
 assert.match(nodes.get("coverageMeta").textContent,/vorübergehend nicht verfügbar/);
 assert.equal(nodes.get("coverageChains").children.length,1); // Empty table placeholder.
 assert.equal(nodes.get("coverageChains").children[0].children[0].textContent,"Keine Daten vorhanden.");
 assert.equal(nodes.get("researchSteps").children[0].dataset.state,"UNAVAILABLE");
 assert.match(nodes.get("researchHeading").textContent,/V2-Archiv \(inaktiv\)/);
 assert.match(nodes.get("parallelMeta").textContent,/Zuletzt konfiguriert: V3 · UNAVAILABLE/);
 localDown=false;protocol="V2";await vm.runInContext("refreshStrategy()",context);
 assert.equal(nodes.get("researchHeading").textContent,"Research Control · V2");
 assert.equal(nodes.get("parallelScope").textContent,"");
}));
