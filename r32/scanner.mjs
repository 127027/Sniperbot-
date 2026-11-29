// Local, read-only Solana discovery pilot. No trading or risk approvals.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {USDC, WSOL} from './providers.mjs';

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const TTL = 86400000;
const LIMIT = 2000;
const numeric = x => x !== null && x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null;
const valid = x => typeof x === 'string' && MINT.test(x) && x !== USDC && x !== WSOL;
const gt = 'https://api.geckoterminal.com/api/v2/networks/solana/';
const ds = 'https://api.dexscreener.com/';
export const sources = [
  {url:gt+'new_pools?page=1',kind:'new_pool'},
  {url:gt+'new_pools?page=2',kind:'new_pool'},
  {url:gt+'trending_pools?page=1',kind:'trending'},
  {url:ds+'token-profiles/latest/v1',kind:'profile'},
  {url:ds+'token-boosts/latest/v1',kind:'boost'}
];
export function extract(j, src, now=Date.now()) {
  if (src.kind === 'new_pool' || src.kind === 'trending') {
    if (!Array.isArray(j?.data)) throw Error('INVALID_POOL_RESPONSE');
    return j.data.flatMap(p => {
      const id = p.relationships?.base_token?.data?.id;
      const address = typeof id === 'string' && id.startsWith('solana_') ? id.slice(7) : null;
      const a=p.attributes??{}, pool=a.address??(typeof p.id==='string'&&p.id.startsWith('solana_')?p.id.slice(7):null);
      const price=numeric(a.base_token_price_usd), liquidity=numeric(a.reserve_in_usd);
      const seed=typeof pool==='string'&&MINT.test(pool)&&price>0&&liquidity!==null&&liquidity>=0?{
        symbol:null,pool,price_usd:price,liquidity_usd:liquidity,volume_1h_usd:numeric(a.volume_usd?.h1),
        change_5m_pct:numeric(a.price_change_percentage?.m5),change_1h_pct:numeric(a.price_change_percentage?.h1),
        buys_5m:numeric(a.transactions?.m5?.buys),sells_5m:numeric(a.transactions?.m5?.sells),
        pair_created_at:Number.isFinite(Date.parse(a.pool_created_at))?Date.parse(a.pool_created_at):null,
        observed_at:null,fetched_at:new Date(now).toISOString(),source:src.url,
        kind:'DISCOVERY_POOL_SNAPSHOT',executable:false
      }:null;
      return valid(address) ? [{address,source:src.url,kind:src.kind,...(seed?{seed}:{})}] : [];
    });
  }
  if (!Array.isArray(j)) throw Error('INVALID_PROFILE_RESPONSE');
  return j.filter(p=>p.chainId==='solana' && valid(p.tokenAddress))
    .map(p=>({address:p.tokenAddress,source:src.url,kind:src.kind}));
}
export function upsert(universe, x, now) {
  if (!valid(x.address)) return;
  const old = universe.get(x.address);
  const takeSeed=x.seed&&(!old?.seed||now-Date.parse(old.seed.fetched_at)>300000||old.seed_liquidity_usd==null);
  universe.set(x.address, {
    ...old, chain:'solana', address:x.address,
    first_seen:old?.first_seen ?? now, last_seen:now,
    last_attempt:old?.last_attempt ?? 0, last_refresh:old?.last_refresh ?? 0,
    sources:[...new Set([...(old?.sources??[]),x.source])],
    discovery_kinds:[...new Set([...(old?.discovery_kinds??[]),x.kind])],
    promoted:old?.promoted===true || x.kind==='boost',
    meme_status:'UNVERIFIED',
    ...(takeSeed?{seed:x.seed,seed_fetched_at:x.seed.fetched_at,seed_liquidity_usd:x.seed.liquidity_usd,seed_source:x.seed.source}:{})
  });
}
export function prune(universe, now, limit=LIMIT) {
  const removed=new Map();
  for (const [id,c] of universe) if (now-c.last_seen>TTL){universe.delete(id);removed.set(id,'TTL');}
  const sorted=[...universe.values()].sort((a,b)=>b.last_seen-a.last_seen);
  for (const c of sorted.slice(limit)){universe.delete(c.address);removed.set(c.address,'LIMIT');}
  return removed;
}
export function nextBatch(universe,n=60,now=Date.now()) {
  const rows=[...universe.values()].sort((a,b)=>a.last_attempt-b.last_attempt||Number(b.seed_liquidity_usd!=null)-Number(a.seed_liquidity_usd!=null)||a.first_seen-b.first_seen);
  const priority=rows.filter(c=>c.dot_priority_until>now&&now-c.last_attempt>=60000).slice(0,Math.floor(n/3));
  const ids=new Set(priority.map(c=>c.address));
  return [...priority,...rows.filter(c=>!ids.has(c.address))].slice(0,n);
}
export function normalize(address,pairs,now) {
  const p=pairs.filter(x=>x.chainId==='solana' && x.baseToken?.address===address &&
    typeof x.pairAddress==='string' && MINT.test(x.pairAddress) && numeric(x.priceUsd)>0)
    .sort((a,b)=>(numeric(b.liquidity?.usd)??0)-(numeric(a.liquidity?.usd)??0))[0];
  if(!p) return null;
  return {symbol:p.baseToken.symbol??null,pool:p.pairAddress,price_usd:numeric(p.priceUsd),
    liquidity_usd:numeric(p.liquidity?.usd),volume_1h_usd:numeric(p.volume?.h1),
    change_5m_pct:numeric(p.priceChange?.m5),change_1h_pct:numeric(p.priceChange?.h1),
    buys_5m:numeric(p.txns?.m5?.buys),sells_5m:numeric(p.txns?.m5?.sells),
    pair_created_at:numeric(p.pairCreatedAt),retrieved_at:new Date(now).toISOString(),
    observation_kind:'DEX_SCREENER_EXACT',market_source:ds+'tokens/v1/solana/'+address,
    provider_quote_time:null,risk:'UNKNOWN',sellability:'UNKNOWN',
    status:'INDICATIVE_NOT_EXECUTABLE'};
}
export function retryAfterUntil(raw,answeredAt){
  if(typeof raw!=='string'||!raw.trim())return answeredAt+60000;
  const sec=Number(raw);
  if(Number.isFinite(sec)&&sec>=0)return answeredAt+Math.max(60,sec)*1000;
  const date=Date.parse(raw);
  return Number.isFinite(date)?Math.max(answeredAt+60000,date):answeredAt+60000;
}
const liquidityKey=(address,pool)=>'solana:'+address+':'+pool;
export class Scanner {
  constructor({fetcher=fetch,clock=Date.now,universe=new Map(),backoff={},pending_liquidity=[],recorder=null,isHeld=()=>false}={}) {
    this.fetcher=fetcher; this.clock=clock; this.universe=universe; this.backoff=backoff;
    this.recorder=recorder;this.isHeld=isHeld;this.journalErrors=[];
    // Invalidate legacy untyped observations, including persisted discovery rows.
    for(const c of this.universe.values()) if(c.market&&!['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(c.market.observation_kind)){
      delete c.market;c.last_refresh=0;c.last_attempt=0;c.last_error='LEGACY_MARKET_REQUIRES_REFRESH';
    }
    this.pending_liquidity=new Map();
    for(const p of Array.isArray(pending_liquidity)?pending_liquidity:[]){
      if(p?.chain==='solana'&&valid(p.address)&&MINT.test(p.pool??'')&&Number.isFinite(p.created_at))
        this.pending_liquidity.set(liquidityKey(p.address,p.pool),p);
    }
    this.errors=[]; this.receipts=[]; this.busy=false;
    this.batchBudget=10; this.maxBatchBudget=50;
  }
  observeMarket(chain,address,row,priority=false){
    if(!this.recorder||!row)return null;
    try{return this.recorder.appendMarket(chain,address,row,{priority:priority||this.isHeld(chain,address)});}
    catch(e){this.journalErrors.push(String(e.message));return null;}
  }
  observeDiscovery(candidate){
    if(!this.recorder||!candidate)return null;
    try{return this.recorder.appendFirstSeen(candidate);}
    catch(e){this.journalErrors.push(String(e.message));return null;}
  }
  async request(url,priority=0) {
    const host=new URL(url).hostname, now=this.clock();
    if((this.backoff[host]??0)>now) throw Error('RATE_BACKOFF '+host);
    const r=await this.fetcher(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{accept:'application/json'}},priority);
    if(r.status===429) {
      const answeredAt=this.clock();
      this.backoff[host]=retryAfterUntil(r.headers?.get('retry-after'),answeredAt);
    }
    if(!r.ok) throw Error('HTTP '+r.status+' '+host);
    return r.json();
  }
  collectPending(){
    const now=this.clock();
    for(const [key,p] of this.pending_liquidity){
      if(!this.universe.has(p.address)||now-p.created_at>TTL)this.pending_liquidity.delete(key);
    }
    for(const c of this.universe.values()){
      if(!c.market||c.market.liquidity_usd!=null||!MINT.test(c.market.pool??'')||now-c.last_refresh>300000)continue;
      const key=liquidityKey(c.address,c.market.pool);
      if(!this.pending_liquidity.has(key))this.pending_liquidity.set(key,{chain:'solana',address:c.address,pool:c.market.pool,created_at:now});
    }
  }
  async refreshPending(start,attemptedKeys){
    this.collectPending();
    const pending=[...this.pending_liquidity.entries()].filter(([k])=>!attemptedKeys.has(k))
      .sort((a,b)=>(a[1].last_attempt??0)-(b[1].last_attempt??0));
    for(let i=0;i<Math.min(pending.length,120);i+=30){
      if(this.clock()-start>=50000)break;
      const gecko=(this.backoff['api.geckoterminal.com']??0)<=this.clock();
      if(!gecko&&(this.backoff['api.dexscreener.com']??0)>this.clock())break;
      const group=pending.slice(i,i+30);
      const url=gecko?gt+'pools/multi/'+[...new Set(group.map(([,p])=>p.pool))].join(','):
        ds+'tokens/v1/solana/'+[...new Set(group.map(([,p])=>p.address))].join(',');
      for(const [key,p] of group){attemptedKeys.add(key);p.last_attempt=this.clock();}
      try{
        const data=await this.request(url,5),at=this.clock();
        const leads=gecko?extract(data,{url,kind:'trending'},at):null;
        if(!gecko&&!Array.isArray(data))throw Error('INVALID_PAIRS_RESPONSE');
        let matched=0;
        for(const [key,p] of group){
          const c=this.universe.get(p.address);
          let row=null;
          if(gecko){
            const lead=leads.find(x=>x.address===p.address&&x.seed?.pool===p.pool);
            if(lead){
              const {observed_at,fetched_at,source,kind,executable,...values}=lead.seed;
              row={...values,symbol:c?.market?.pool===p.pool?c.market.symbol??null:null,retrieved_at:new Date(at).toISOString(),
                observation_kind:'GECKO_EXACT_POOL',market_source:url,provider_quote_time:null,risk:'UNKNOWN',sellability:'UNKNOWN',status:'INDICATIVE_NOT_EXECUTABLE'};
            }
          }else row=normalize(p.address,data.filter(x=>x.pairAddress===p.pool),at);
          if(row)this.observeMarket('solana',p.address,row);
          if(!row||!Number.isFinite(row.liquidity_usd)||row.liquidity_usd<0)continue;
          // Never overwrite a different selected pool or mix source snapshots.
          if(c?.market?.pool===p.pool){c.market=row;c.last_refresh=at;delete c.last_error;}
          this.pending_liquidity.delete(key);matched++;
        }
        this.receipts.push({url,at:new Date(at).toISOString(),requested:group.length,matched,kind:'liquidity_fallback'});
      }catch(e){this.errors.push({url,error:String(e.message)});}
    }
  }
  async cycle() {
    if(this.busy) return {status:'BUSY'};
    this.busy=true; this.errors=[]; this.receipts=[];this.journalErrors=[];
    try {
      const attemptedLiquidity=new Set(),cycleStarted=this.clock();
      await this.refreshPending(cycleStarted,attemptedLiquidity);
      for(const src of sources) {
        try {
          const leads=extract(await this.request(src.url),src,this.clock());
          for(const lead of leads){upsert(this.universe,lead,this.clock());this.observeDiscovery(this.universe.get(lead.address));}
          this.receipts.push({url:src.url,at:new Date(this.clock()).toISOString(),leads:leads.length});
        } catch(e) {this.errors.push({url:src.url,error:String(e.message)});}
      }
      this.removedReasons=prune(this.universe,this.clock());
      const batch=nextBatch(this.universe,this.batchBudget*30,this.clock());
      let failed=false, attempted=0;
      for(let i=0;i<batch.length;i+=30) {
        const group=batch.slice(i,i+30);
        const url=ds+'tokens/v1/solana/'+group.map(c=>c.address).join(',');
        // A backoff skip does not count as an attempted refresh.
        if((this.backoff['api.dexscreener.com']??0)>this.clock() || this.clock()-cycleStarted>=50000) break;
        attempted++;
        for(const c of group) c.last_attempt=this.clock();
        try {
          const pairs=await this.request(url);
          if(!Array.isArray(pairs)) throw Error('INVALID_PAIRS_RESPONSE');
          for(const c of group) {
            const at=this.clock(), row=normalize(c.address,pairs,at);
            if(row) {
              this.observeMarket(c.chain,c.address,row);
              // A null DEX liquidity reading is not a zero and must not erase
              // a fresh observation of the same pool. Preserve the complete
              // original snapshot (including its timestamp), not a mixed row.
              const keep=row.liquidity_usd===null&&c.market?.pool===row.pool&&
                ['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(c.market.observation_kind)&&Number.isFinite(c.market.liquidity_usd)&&
                at-c.last_refresh<=300000;
              if(!keep){c.market=row;c.last_refresh=at;}
              delete c.last_error;
            }
            else if(!(c.market?.observation_kind==='GECKO_EXACT_POOL'&&at-c.last_refresh<=300000))
              c.last_error='NO_EXACT_BASE_POOL';
          }
          this.receipts.push({url,at:new Date(this.clock()).toISOString(),requested:group.length,
            matched:group.filter(c=>!c.last_error).length});
        } catch(e) {
          failed=true;
          for(const c of group) c.last_error=String(e.message);
          this.errors.push({url,error:String(e.message)});
        }
      }
      await this.refreshPending(cycleStarted,attemptedLiquidity);
      if(failed || (this.backoff['api.dexscreener.com']??0)>this.clock() || this.clock()-cycleStarted>=50000) this.batchBudget=Math.max(2,Math.floor(this.batchBudget/2));
      else if(attempted===this.batchBudget) this.batchBudget=Math.min(this.maxBatchBudget,this.batchBudget+5);
      return this.snapshot();
    } finally {this.busy=false;}
  }
  snapshot() {
    const now=this.clock();
    const entries=[...this.universe.values()].map(c=>({...c,
      market_stale:!c.market || !['DEX_SCREENER_EXACT','GECKO_EXACT_POOL'].includes(c.market.observation_kind) || !!c.last_error || now-c.last_refresh>300000}));
    return {mode:'PAPER_ONLY',scope:'SOLANA_DISCOVERY_PILOT',ts:Math.floor(now/1000),
      candidates:entries,backoff:this.backoff,pending_liquidity:[...this.pending_liquidity.values()],errors:this.errors,receipts:this.receipts,journal_errors:[...this.journalErrors],
      coverage:{identities:entries.length,fresh_market:entries.filter(c=>!c.market_stale).length},
      refresh_budget:{addresses_per_cycle:this.batchBudget*30,max_addresses_per_cycle:this.maxBatchBudget*30},
      status:'OBSERVATION_ONLY'};
  }
}
export async function runLocalScanner(dir,once=false) {
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'universe.json');
  const saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{candidates:[],backoff:{}};
  const {Recorder}=await import('./recorder.mjs');
  const recorder=new Recorder(dir);
  await recorder.init();
  const scanner=new Scanner({recorder,universe:new Map(saved.candidates.filter(c=>valid(c.address)).map(c=>[c.address,c])),backoff:saved.backoff,pending_liquidity:saved.pending_liquidity});
  do {
    const result=await scanner.cycle();
    fs.writeFileSync(file+'.tmp',JSON.stringify(result,null,2));
    fs.renameSync(file+'.tmp',file);
    console.log(JSON.stringify({ts:result.ts,coverage:result.coverage,errors:result.errors}));
    if(!once) await new Promise(r=>setTimeout(r,60000));
  } while(!once);
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const dir=process.env.R32_DATA_DIR||path.join(process.env.LOCALAPPDATA||os.homedir(),'MemeSniperR32');
  await runLocalScanner(dir,process.argv.includes('--once'));
}
