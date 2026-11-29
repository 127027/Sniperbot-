// R32 local pilot: deterministic scanning, virtual orders, independent monitoring.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {Scanner,upsert,normalize,retryAfterUntil} from './scanner.mjs';
import {MintWorker,ProbeBudget} from './mint-checker.mjs';
import {loadEvidence,verifyEvidence} from './mint-evidence.mjs';
import {buildQueue} from './transport.mjs';
import {inspectMint,inspectMintIdentity} from './risk.mjs';
import {fxReference,roundTrip,routeQuote,USDC} from './providers.mjs';
import {decide,qualify,applyBuy,monitor,paperBudgetRaw} from './decision.mjs';
import {fresh,identity} from './paper.mjs';
import {Recorder,readRecordsWindow} from './recorder.mjs';
import {ScanDecoder} from './scan-journal.mjs';
import {mergeSignals,validAdvisory} from './signals.mjs';
import {buildTopN,freshInputs,feedKey,rankVerdict,TOP_N,TOP_N_EXIT_ENABLED} from './top-n.mjs';
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const iso=t=>new Date(t).toISOString();
const blobSha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/i.test(x)?x:null;
export function feedReceipt(dot,packet,seenAt,freshValid){
 const status=packet?.transport_status??'UNKNOWN',ok=['FETCHED','NOT_MODIFIED'].includes(status);
 return {dot,sha:ok?blobSha(packet?.sha):null,queue_sha:ok?blobSha(packet?.feed?.queue_sha):null,
  transport_status:status,read_at:packet?.read_at??seenAt,run_at:ok?packet?.feed?.run_at??null:null,
  fresh_valid:ok&&freshValid===true,error:packet?.error??null};
}
const rank=c=>Math.max(-50,Math.min(200,Number.isFinite(c.market.change_1h_pct)?c.market.change_1h_pct:0))/200+
  Math.log10(1+c.market.volume_1h_usd)/10+Math.log10(1+c.market.liquidity_usd)/10-(c.promoted?0.1:0);
const recent=(t,n,max)=>Number.isFinite(Date.parse(t))&&Date.parse(t)<=n&&n-Date.parse(t)<=max;
export function atomic(file,value){
  fs.writeFileSync(file+'.tmp',JSON.stringify(value,null,2));
  fs.renameSync(file+'.tmp',file);
}
function read(file,fallback){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):fallback;}
function safeUrl(s){try{return new URL(s).protocol==='https:';}catch{return false;}}
export function narrativeMap(feed,now){
  const map=new Map();
  if(feed?.mode!=='PAPER_ONLY'||!Array.isArray(feed.leads))return map;
  for(const x of feed.leads){
    if(x.chain!=='solana'||!MINT.test(x.address??'')||x.meme_classification!=='MEME'||
      !safeUrl(x.classification_source)||!recent(x.observed_at,now,3600000)||
      typeof x.classification_reason!=='string'||!x.classification_reason.trim())continue;
    // A sourced research classification, NOT on-chain risk clearance.
    const prev=map.get(x.address);
    if(!prev||Date.parse(x.observed_at)>Date.parse(prev.meme_observed_at))map.set(x.address,{
      meme_status:'VERIFIED_MEME',meme_source:x.classification_source,meme_observed_at:x.observed_at,
      classification_reason:x.classification_reason});
  }
  return map;
}
// One request queue per provider, with exit requests ahead of entry requests.
// Limits are conservative pilot defaults, not a guarantee of provider entitlement.
export function gatedFetch(fetcher=fetch,{clock=Date.now,sleep=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  const hosts=new Map();
  return (url,opts={},priority=0)=>new Promise((resolve,reject)=>{
    const host=new URL(url).hostname;
    if(!hosts.has(host))hosts.set(host,{queue:[],running:false,next:0,backoffUntil:0});
    const h=hosts.get(host);if(h.backoffUntil>clock()){reject(Error('RATE_BACKOFF '+host));return;}h.queue.push({url,opts,priority,resolve,reject});
    if(h.running)return;
    h.running=true;
    void (async()=>{
      try{
        while(h.queue.length){
          await sleep(Math.max(0,h.next-clock()));
          h.queue.sort((a,b)=>b.priority-a.priority);
          const q=h.queue.shift();
          try{
            // Start timeout after rate-limit queue, not while waiting in queue.
            const r=await fetcher(q.url,{...q.opts,signal:AbortSignal.timeout(10000)});
            h.next=clock()+(host==='api.geckoterminal.com'?6500:host==='api.jup.ag'?2200:host==='api.mainnet-beta.solana.com'?1100:250);
            if(r.status===429){
              h.next=retryAfterUntil(r.headers?.get('retry-after'),clock());
              h.backoffUntil=h.next;
              for(const pending of h.queue.splice(0))pending.reject(Error('RATE_BACKOFF '+host));
            }
            q.resolve(r);
          }catch(e){h.next=clock()+1000;q.reject(e);}
        }
      }finally{h.running=false;}
    })();
  });
}
export class Pilot {
  constructor({dir,clock=Date.now,scanner,readNarratives=async()=>({mode:'PAPER_ONLY',leads:[]}),
      getFx,inspect,quoteRoundtrip,quoteExit,fetcher=fetch,readSignals=async()=>[],inspectIdentity}){
    this.dir=dir;this.clock=clock;fs.mkdirSync(dir,{recursive:true});
    this.file=path.join(dir,'portfolio-pilot.json');
    this.state=read(this.file,fresh());
    if(this.state.version!==1||!Number.isSafeInteger(this.state.cash)||this.state.cash<0||
      typeof this.state.enabled!=='boolean'||!Array.isArray(this.state.positions)||!Array.isArray(this.state.history)||
      this.state.positions.some(p=>p.model!=='QUOTED_PAPER_USDC_USD_PARITY'))
      throw Error('INVALID_PILOT_PORTFOLIO');
    const old=read(path.join(dir,'universe-pilot.json'),{candidates:[],backoff:{}});
    const limited=gatedFetch(fetcher),normal=(u,o)=>limited(u,o,0),entry=(u,o)=>limited(u,o,10),exit=(u,o)=>limited(u,o,20);
    this.recorder=new Recorder(dir,{clock});
    this.scanner=scanner??new Scanner({fetcher:limited,clock,recorder:this.recorder,
      universe:new Map(old.candidates.map(c=>[c.address,c])),backoff:old.backoff,pending_liquidity:old.pending_liquidity});
    this.scanner.recorder=this.recorder;
    this.scanner.isHeld=(chain,address)=>this.state.positions.some(p=>p.chain===chain&&p.address===address);
    this.readNarratives=readNarratives;this.readSignals=readSignals;this.signalFeeds=[];this.getFx=getFx??(()=>fxReference(normal));
    this.inspect=inspect??(a=>inspectMint(a,entry));
    this.quoteRoundtrip=quoteRoundtrip??((a,b)=>roundTrip(a,b,entry,async()=>{}));
    this.quoteExit=quoteExit??((a,q)=>routeQuote(a,USDC,q,exit));
    this.diag={started_at:iso(clock()),loops:{},errors:{},narrative_sha:null,mode:'PAPER_ONLY',
      holder_config:process.env.R32_HELIUS_API_KEY?.trim()?'CONFIGURED':'NOT_CONFIGURED',
      holder_provider:process.env.R32_HELIUS_API_KEY?.trim()?'HELIUS_CONFIGURED_NOT_YET_VERIFIED':'HOLDER_PROVIDER_REQUIRED'};
    this.narratives=new Map();this.fx=null;this.snapshot=this.scanner.snapshot();
    this.buys=[];this.blocked=[];this.busy={};this.save(this.state);
    this.record('session_start',{initial:this.state});
    this.topNFile=path.join(dir,'top-n.json');
    try{this.topN=read(this.topNFile,null);}catch{this.topN=null;}
    if(this.topN?.version!==1||this.topN?.mode!=='PAPER_ONLY'||!Array.isArray(this.topN?.entries))this.topN=null;
    this.qualityPolicy={quality_parts_enforced:false};
    this.qualityPolicyFile=path.join(dir,'quality-policy-local.json');
    try{const p=read(this.qualityPolicyFile,null);if(p&&!this.setQualityPolicy(p,false))throw Error('INVALID_QUALITY_POLICY');}
    catch{this.qualityPolicy={quality_parts_enforced:true};this.diag.quality_policy_load_error='INVALID_LOCAL_POLICY_FAIL_CLOSED';}
    this.diag.quality_parts_enforced=this.qualityPolicy.quality_parts_enforced;
    this.mintEvidence=loadEvidence(dir,clock());
    this.mintWorker=new MintWorker({dir,evidence:this.mintEvidence,budget:new ProbeBudget(dir),clock,
      inspect:inspectIdentity??(a=>inspectMintIdentity(a,(u,o)=>limited(u,o,-10),clock)),canRun:()=>!this.busy.entries&&!this.busy.exits});
  }
  async init(){await this.recorder.init();}
  save(s){atomic(this.file,s);this.state=s;}
  record(kind,data){try{return this.recorder.append(kind,data);}catch(e){this.diag.errors.recorder=String(e.message);throw e;}}
  recordReceipts(receipts,at=this.clock()){
    return this.record('feed_receipts',{at,receipts});
  }
  async hourlyReport(){
    const at=this.clock(),end=Math.floor(at/3600000)*3600000,start=end-3600000;
    if(this.lastHourlyReport===start||start<0)return null;
    let count=0,market=null,merge=null,scanCount=0,firstScanAt=null,lastScanAt=null;
    const receipts=new Map([1,2,3,4,5].map(dot=>[dot,{last:null,count:0,feed:new Set(),queue:new Set()}]));
    const advisories=new Map(),decisions=[],decoder=new ScanDecoder();
    await readRecordsWindow(this.recorder.dir,{start:Math.max(0,start-this.recorder.scanEncoder.interval),end},r=>{
      const isScan=['scan','scan_checkpoint','scan_delta'].includes(r.kind);
      // Warm-up from an independent checkpoint; a leading delta may belong to the preceding hour.
      const snapshot=isScan&&(r.kind!=='scan_delta'||decoder.number>0)?decoder.accept(r):null;
      if(r.at<start)return;
      if(r.kind==='scan_delta'&&!snapshot)throw Error('CHECKPOINT_CHAIN_BROKEN');
      count++;
      if(isScan){
        scanCount++;firstScanAt=firstScanAt===null?r.at:Math.min(firstScanAt,r.at);lastScanAt=lastScanAt===null?r.at:Math.max(lastScanAt,r.at);
        const s=snapshot;
        market=s?{ts:s.ts,coverage:s.coverage,candidates:s.candidates.map(c=>({chain:c.chain,address:c.address,symbol:c.market?.symbol??null,market_stale:c.market_stale}))}:null;
      }
      if(r.kind==='feed_receipts')for(const receipt of r.data.receipts){
        const d=receipts.get(receipt.dot);if(!d)continue;
        d.count++;d.last=receipt;if(receipt.sha)d.feed.add(receipt.sha);if(receipt.queue_sha)d.queue.add(receipt.queue_sha);
      }
      if(r.kind==='entry_summary')decisions.push({at:r.at,...r.data});
      if(r.kind==='signals'){
        merge=r.data.merged??null;
        for(const f of r.data.feeds??[])for(const a of Array.isArray(f.feed?.advisories)?f.feed.advisories:[]){
          if(!a||typeof a!=='object')continue;
          const key=JSON.stringify([f.expected_dot,f.sha,a.address,a.action,a.observed_at,a.rank]);
          advisories.set(key,{dot:f.expected_dot,sha:f.sha??null,chain:a.chain,address:a.address,action:a.action,
            rank:a.rank,observed_at:a.observed_at,thesis:a.thesis});
        }
      }
    });
    const dots=[...receipts].map(([dot,d])=>({dot,status:!d.last?'MISSING':d.last.fresh_valid?'FRESH_VALID':'INVALID_OR_STALE',
      receipt_count:d.count,last:d.last,feed_shas:[...d.feed],queue_shas:[...d.queue]}));
    const trades=this.state.history.filter(h=>Date.parse(h.at)>=start&&Date.parse(h.at)<end);
    const sales=trades.filter(h=>h.action==='SELL');
    const positions=this.state.positions;
    const report={at,hour_start:start,hour_end:end,coverage_status:count?'OBSERVED_ONLY':'NO_JOURNAL_DATA',
      journal_rows:count,dots,market,
      observed_scan_count:scanCount,observed_span_ms:scanCount?lastScanAt-firstScanAt:0,
      first_scan_at:firstScanAt,last_scan_at:lastScanAt,
      received_advisories:[...advisories.values()],merge,
      entry_decisions:decisions,trades,
      pnl:{realized_eur:sales.every(h=>Number.isFinite(h.pnl))?sales.reduce((n,h)=>n+h.pnl,0):null,
        unrealized_as_of:at,unrealized_eur:positions.length===0?0:null,
        unrealized_status:positions.length?'MARK_TIMESTAMP_NOT_VERIFIED':'NO_OPEN_POSITIONS'},
      limitations:'Only locally observed data; missing internal Dot decisions cannot be reconstructed. Merge is last observed, not a boundary quote. Private local report.'};
    const row=this.recorder.appendHourly(report);
    this.lastHourlyReport=start;
    this.diag.hourly_report={hour_start:start,status:row?'WRITTEN':'ALREADY_RECORDED'};
    return row;
  }
  toggle(){const enabled=!this.state.enabled;this.record('toggle',{enabled});this.save({...this.state,enabled});}
  async guard(name,fn){
    if(this.busy[name])return;
    this.busy[name]=true;const start=this.clock();
    try{await fn();delete this.diag.errors[name];this.diag.loops[name]={start:iso(start),end:iso(this.clock()),status:'OK'};}
    catch(e){this.diag.errors[name]=String(e.message);this.diag.loops[name]={start:iso(start),end:iso(this.clock()),status:'FAIL'};}
    finally{this.busy[name]=false;}
  }
  async scan(){return this.guard('scan',async()=>{
    this.snapshot=await this.scanner.cycle();
    atomic(path.join(this.dir,'universe-pilot.json'),this.snapshot);
    this.recorder.appendScan(this.snapshot,this.scanner.removedReasons);
  });}
  async context(){return this.guard('context',async()=>{
    const errors=[];
    try{this.fx=await this.getFx();}catch(e){errors.push('FX '+e.message);}
    try{
      const j=await this.readNarratives();
      this.narratives=narrativeMap(j,this.clock());
      this.diag.narrative_sha=createHash('sha256').update(JSON.stringify(j)).digest('hex');
      for(const [address,n] of this.narratives){
        // Add candidates not discovered by the local sources; preserve original observation separately.
        if(!this.scanner.universe.has(address))upsert(this.scanner.universe,{address,source:n.meme_source,kind:'narrative'},this.clock());
        this.scanner.observeDiscovery(this.scanner.universe.get(address));
      }
    }catch(e){errors.push('NARRATIVE '+e.message);}
    this.record('context',{fx:this.fx,narratives:[...this.narratives],errors});
    if(errors.length)throw Error(errors.join('; '));
  });}
  setQualityPolicy(policy,persist=true){
    if(policy?.version!==1||policy.mode!=='PAPER_ONLY'||typeof policy.quality_parts_enforced!=='boolean')return false;
    if(persist&&(this.qualityPolicy?.quality_parts_enforced!==policy.quality_parts_enforced||!fs.existsSync(this.qualityPolicyFile)))atomic(this.qualityPolicyFile,{version:1,mode:'PAPER_ONLY',quality_parts_enforced:policy.quality_parts_enforced});
    this.qualityPolicy={quality_parts_enforced:policy.quality_parts_enforced};
    this.diag.quality_parts_enforced=policy.quality_parts_enforced;return true;
  }
  currentSignals(){return mergeSignals(this.signalFeeds,this.clock(),{verifyEvidence:q=>verifyEvidence(this.mintEvidence,q),policy:this.qualityPolicy});}
  async signals(){return this.guard('signals',async()=>{
    this.signalFeeds=await this.readSignals();
    const merged=this.currentSignals();
    this.diag.signal_sources=merged.fresh_dots;
    this.diag.legacy_buys_without_parts=merged.legacy_buys_without_parts;
    this.diag.thesis_context_missing=merged.thesis_context_missing;
    const seen=this.clock(),seenAt=iso(seen);
    this.diag.feed_receipts=[1,2,3,4].map(dot=>feedReceipt(dot,this.signalFeeds.find(f=>f.expected_dot===dot),seenAt,merged.fresh_dots.includes(dot)));
    this.recordReceipts(this.diag.feed_receipts,seen);
    for(const f of this.signalFeeds){
      if(!merged.fresh_dots.includes(f.expected_dot))continue;
      for(const a of f.feed.advisories){
        if(!validAdvisory(a,seen)||Date.parse(a.observed_at)>Date.parse(f.feed.run_at))continue;
        try{this.recorder.appendJudgment(f.expected_dot,a,blobSha(f.sha));}
        catch(e){this.diag.errors.market_journal=String(e.message);}
      }
    }
    let adopted=0;
    for(const n of merged.new_identities){
      const old=this.scanner.universe.get(n.address);
      if(!old){upsert(this.scanner.universe,{address:n.address,source:n.source,kind:'dot'},this.clock());adopted++;}
      const c=this.scanner.universe.get(n.address);
      this.scanner.observeDiscovery(c);
      if(c){c.dot_observed_at=n.observed_at;c.dot_source=n.source;c.dot_priority_until=Date.parse(n.observed_at)+90*60000;}
    }
    this.diag.adopted_new_identities=adopted;
    this.record('signals',{feeds:this.signalFeeds,merged});
  });}
  topNTick(){
    const now=this.clock(),inputs=freshInputs(this.signalFeeds,this.diag.feed_receipts??[],now),key=feedKey(inputs);
    const old=this.topN,oldVersions=old?.feed_versions??[];
    const versions=inputs.map(f=>[f.expected_dot,f.sha]);
    // A dropped source alone is not an independent new research observation.
    const newVersion=versions.some(([dot,sha])=>!oldVersions.some(([d,s])=>d===dot&&s===sha));
    if(!old||key!==old.feed_key&&newVersion){
      this.topN={...buildTopN({candidates:this.scanner.snapshot().candidates,feeds:inputs,positions:this.state.positions,now,
        verifyEvidence:q=>verifyEvidence(this.mintEvidence,q),policy:this.qualityPolicy}),feed_versions:versions};
      atomic(this.topNFile,this.topN);
    }
    const usable=this.topN?.feed_key===key&&inputs.length>=3&&recent(this.topN?.computed_at,now,15*60000)&&
      this.topN.entries.every(e=>recent(e.market_retrieved_at,now,5*60000));
    const snapshot=usable?this.topN:{...this.topN,complete:false};
    this.diag.top_n={mode:'SHADOW_ONLY',enabled:TOP_N_EXIT_ENABLED,complete:snapshot.complete===true,
      snapshot_id:snapshot.snapshot_id??null,judged_candidates:snapshot.judged_candidates??0,verdicts:[]};
    // Persist only confirmation metadata. No balance, size, history or order mutation.
    let changed=false;
    const positions=this.state.positions.map(p=>{
      const {verdict,rank}=rankVerdict(snapshot,p,now);
      this.diag.top_n.verdicts.push({id:p.id,verdict,rank:rank?.rank??null});
      if(verdict==='IN'||verdict==='UNKNOWN'){
        if(!p.left_topn_id)return p;
        const {left_topn_id,left_topn_feed_key,left_topn_versions,left_topn_market_at,...rest}=p;
        changed=true;return rest;
      }
      if(verdict==='FIRST'){
        changed=true;return {...p,left_topn_id:snapshot.snapshot_id,left_topn_feed_key:key,
          left_topn_versions:versions,left_topn_market_at:rank.market_retrieved_at};
      }
      if(verdict!=='CONFIRMED'||!versions.some(([dot,sha])=>!(p.left_topn_versions??[]).some(([d,s])=>d===dot&&s===sha))||
        Date.parse(rank.market_retrieved_at)<=Date.parse(p.left_topn_market_at))return p;
      this.recorder.loadMarketIndex();
      const market=this.recorder.marketLast.get(p.chain+':'+p.address);
      if(!market||market.pool_address!==rank.pool_address||!recent(market.retrieved_at,now,5*60000)||
        !Number.isFinite(market.price_usd)||market.price_usd<=0)return p;
      const event_key=JSON.stringify([p.id,p.at,p.left_topn_id]);
      if(!this.recorder.hasShadowExit(event_key)){
        this.record('shadow_exit',{chain:p.chain,address:p.address,rule:'EXIT_LEFT_TOP_N',rank:rank.rank,top_n:TOP_N,
          snapshot_id:snapshot.snapshot_id,first_snapshot_id:p.left_topn_id,price_usd:market.price_usd,
          pool_address:market.pool_address,market_retrieved_at:market.retrieved_at,at:now,executed:false,
          reason_not_executed:'SHADOW_MODE',event_key});
      }
      return p;
    });
    if(changed)this.save({...this.state,positions});
    return snapshot;
  }
  noteHolderCheck(e){
    if(e?.holder_provider==='HELIUS'&&e.risk==='PASS'&&e.source==='https://mainnet.helius-rpc.com/'&&Number.isSafeInteger(e.holder_slot)&&e.holder_slot>0&&recent(e.observed_at,this.clock(),300000)){
      this.diag.holder_provider='HELIUS_VERIFIED';
      this.diag.holder_verified_at=e.observed_at;
      this.diag.holder_last_slot=e.holder_slot;
      this.diag.holder_last_scope=e.scope??null;
    }
  }
  async identityTick(){
    return this.guard('mint_worker',async()=>{
      const merged=this.currentSignals(),now=this.clock();
      const discovered=merged.new_identities.map(n=>({...n,prio:n.has_thesis?1:n.dots?.length>1?3:4}));
      const gates=buildQueue(this.scanner.snapshot(),now).candidates.filter(c=>c.research_lane==='MARKET_GATES_MET').map(c=>({...c,prio:2}));
      this.mintWorker.enqueue([...discovered,...gates]);
      await this.mintWorker.tick();
      this.diag.mint_worker=this.mintWorker.diagnostics();
    });
  }
  async entries(){return this.guard('entries',async()=>{
    const start=this.clock(),hour=Math.floor(start/3600000);
    this.buys=[];this.blocked=[];
    if(!this.fx)throw Error('FX_UNAVAILABLE');
    const merged=this.currentSignals();
    const candidates=merged.buys;
    this.diag.entry_pool=candidates.length;
    this.blocked=[...merged.rejected];
    const cap=10;
    for(const sig of candidates.slice(0,cap)){
      try{
        // Portfolio-independent advice stays visible; expensive checks only for possible new entries.
        this.buys.push(sig);
        if(!this.state.enabled||this.state.cash<5000||this.state.positions.length>=10||
          this.state.positions.some(p=>p.id===identity(sig))||
          this.state.history.some(h=>h.id===identity(sig)&&h.action==='BUY'&&Math.floor(Date.parse(h.at)/3600000)===hour))continue;
        const url='https://api.dexscreener.com/tokens/v1/solana/'+sig.address;
        const pairs=await this.scanner.request(url,10);
        const market=normalize(sig.address,pairs,this.clock());
        this.scanner.observeMarket(sig.chain,sig.address,market,true);
        const c={chain:sig.chain,address:sig.address,dot_signal:sig,fx:this.fx,market,market_stale:!market};
        const early=qualify(c,this.clock()).filter(x=>!['RISK','ROUTE'].includes(x));
        if(early.length){this.blocked.push({address:sig.address,reasons:early});continue;}
        c.risk_evidence=await this.inspect(c.address);
        this.noteHolderCheck(c.risk_evidence);
        if(c.risk_evidence.risk!=='PASS'){this.blocked.push({address:c.address,reasons:['RISK'],detail:c.risk_evidence.error??c.risk_evidence.checks});continue;}
        c.roundtrip=await this.quoteRoundtrip(c.address,paperBudgetRaw(c.fx,this.clock()));
        const now=this.clock();
        const current=this.currentSignals().buys.find(a=>a.address===sig.address);
        if(!current||current.dot!==sig.dot||current.observed_at!==sig.observed_at||current.expires_at!==sig.expires_at){
          this.blocked.push({address:c.address,reasons:['SIGNAL_CHANGED']});continue;
        }
        const {buys,blocked}=decide([c],now);this.blocked.push(...blocked);
        if(!buys.length)continue;
        this.record('entry',{candidate:c,signal:buys[0],decision_at:now});
        const r=applyBuy(this.state,buys[0],c,now);
        if(r.reason==='BOUGHT')this.save(r.state);
        else this.diag.last_local_action={address:c.address,reason:r.reason};
      }catch(e){this.blocked.push({address:sig.address,reasons:['PROVIDER_ERROR'],detail:String(e.message)});}
    }
    this.diag.entry_capacity={eligible:candidates.length,limit:cap,remaining:Math.max(0,candidates.length-cap)};
    this.record('entry_summary',{buys:this.buys,blocked:this.blocked,capacity:this.diag.entry_capacity});
    atomic(path.join(this.dir,'last-entry-pilot.json'),{at:iso(this.clock()),buys:this.buys,blocked:this.blocked});
  });}
  async exits(){return this.guard('exits',async()=>{
    // Independent of entry enabled state, even when scanner/feed fails.
    for(const p of [...this.state.positions]){
      let quote=null,market=null,err=null;
      try{quote=await this.quoteExit(p.address,p.qty_raw);}catch(e){err=String(e.message);}
      // Independent held-position market refresh, never depend on discovery retention.
      try{
        const url='https://api.dexscreener.com/tokens/v1/solana/'+p.address;
        const pairs=await this.scanner.request(url,20);
        market=normalize(p.address,pairs,this.clock());
        this.scanner.observeMarket(p.chain,p.address,market,true);
      }catch(e){err=[err,String(e.message)].filter(Boolean).join('; ');}
      const now=this.clock(), evidence={quote,fx:this.fx,market,signal:this.currentSignals().sells.find(a=>a.address===p.address)};
      this.record('exit',{id:p.id,evidence,decision_at:now});
      const r=monitor(this.state,p.id,evidence,now);
      let state=r.state;
      if(err)state={...state,positions:state.positions.map(x=>x.id===p.id?{...x,last_error:err}:x)};
      this.save(state);
    }
  });}
  view(){
    const s=this.state,now=this.clock();
    const rows=this.scanner.snapshot().candidates.filter(c=>!c.market_stale)
      .sort((a,b)=>(b.market.change_5m_pct??-Infinity)-(a.market.change_5m_pct??-Infinity)).slice(0,10);
    return {state:s,shortlist:rows.map(c=>({symbol:c.market.symbol,chain:c.chain,change:c.market.change_5m_pct,
      status:'Beobachtung · '+(this.narratives.has(c.address)?'Narrativ belegt':'Meme-Evidenz offen')})),
      qualified:this.currentSignals().buys.length,
      invested:s.positions.reduce((n,p)=>n+p.amount,0),last:this.diag.loops.context?.end??null,
      errors:[...Object.values(this.diag.errors),...(this.snapshot.errors??[]).map(e=>e.error)],
      note:'Lokaler Solana-Pilot · virtuelle Quote-Simulation · USDC/USD-Parität und 0,10 EUR je Seite modelliert.',
      diag:{...this.diag,coverage:this.snapshot.coverage,blocked:this.blocked}};
  }
}
