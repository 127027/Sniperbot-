import path from "node:path";
import { readJson } from "../storage/index.mjs";
import { validateMarketPoint } from "../contracts/index.mjs";
import { readPaperState } from "./local-paper-runtime.mjs";
import { strategyMemeClassifications } from "./strategy-classification.mjs";
import { planPaperCoinReviews } from "../experimental/paper-coin-review.mjs";

const at = Date.parse;
const HOUR = 3_600_000;
const MIN_BASELINE = 3_300_000;
const MAX_LATEST_AGE = 120_000;
const SUPPORTED = new Set(["dexscreener","geckoterminal"]);
const fresh = (timestamp, now, max) => Number.isFinite(at(timestamp)) &&
  at(timestamp) <= now && now-at(timestamp) <= max;
const score = (gain, liquidity, volume) => Math.round(
  40*Math.max(0,Math.min(gain,300))/300 + 35*Math.min(Math.log10(1+liquidity)/6,1) +
  25*Math.min(Math.log10(1+volume)/6,1)
);
const iso = t => new Date(t).toISOString();
const exact = (c,pool) => ({
  asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,pool_address:pool
});

export function buildPaperCoinReviewFromLaptop({catalog,state,classificationEvidence,now,cycle_id}) {
  if (!Number.isFinite(now)) throw Error("REVIEW_NOW_INVALID");
  if (state?.mode!=="PAPER_ONLY" || state.no_trade!==true || state.ledger?.mode!=="PAPER_ONLY" ||
      !Array.isArray(state.ledger?.positions)) throw Error("PAPER_REVIEW_LEDGER_UNAVAILABLE");
  const positions=state.ledger.positions.map(p=>exact(p,p.pool_address));
  const classes=strategyMemeClassifications(classificationEvidence,now);
  const catalogReady=catalog?.schema_version==="1.0.0" && catalog.mode==="PAPER_ONLY" &&
    Array.isArray(catalog.candidates) && catalog.candidates.length<=100000 &&
    fresh(catalog.generated_at,now,300_000);
  const diag={catalog_ready:catalogReady,seen:0,classified:0,fresh_exact_pool:0,hour_anchor:0};
  const candidates=[];
  for(const c of catalogReady?catalog.candidates:[]){
    diag.seen++;
    if(c?.chain_id!=="solana:mainnet-beta" || !classes.has(c.contract_address)) continue;
    diag.classified++;
    const last=c.current_market,pool=last?.pool_address,provider=last?.source_id,t1=at(last?.observed_at);
    if(!pool || !SUPPORTED.has(provider)) continue;
    const valid=(p)=>p && p.chain_id===c.chain_id && p.contract_address===c.contract_address &&
      p.pool_address===pool && p.source_id===provider && p.data_quality?.observation_time_basis==="REQUEST_STARTED_AT" &&
      validateMarketPoint(p).length===0 && at(p.received_at)>=at(p.observed_at) && at(p.received_at)<=now;
    if(!fresh(last.observed_at,now,MAX_LATEST_AGE) || !valid(last)) continue;
    const points=new Map([[t1,last]]), conflicts=new Set();
    for(const p of Array.isArray(c.market_history)?c.market_history:[]){
      if(!valid(p)||at(p.received_at)>at(last.received_at)) continue;
      const t=at(p.observed_at);
      if(t>t1 || now-t>HOUR) continue;
      const previous=points.get(t);
      if(previous && previous.price_usd!==p.price_usd) conflicts.add(t);
      else if(!previous) points.set(t,p);
    }
    if(conflicts.has(t1)) continue;
    diag.fresh_exact_pool++;
    const chosen=[...points.entries()].filter(([t])=>!conflicts.has(t)&&t1-t>=MIN_BASELINE)
      .sort((a,b)=>a[0]-b[0])[0]?.[1];
    if(!chosen) continue;
    diag.hour_anchor++;
    if (chosen.price_usd<=0 || last.price_usd<=0 ||
        !Number.isFinite(last.liquidity_usd) || last.liquidity_usd<0 ||
        !Number.isFinite(last.volume_5m_usd) || last.volume_5m_usd<0) continue;
    const identity=exact(c,pool);
    const point=(p)=>({...identity,provider,observed_at:iso(at(p.observed_at)),price_usd:p.price_usd});
    candidates.push({...identity,classification:"MEME",
      potential_score:score((last.price_usd/chosen.price_usd-1)*100,last.liquidity_usd,last.volume_5m_usd),
      baseline:point(chosen),latest:point(last)});
  }
  return {...planPaperCoinReviews({cycle_id,as_of:iso(now),candidates,positions}),
    wiring:"LOCAL_REVIEW_PREVIEW_ONLY",diagnostics:diag,coverage:"VERIFIED_SOLANA_MEME_REFERENCE_ONLY"};
}
export async function readLaptopPaperCoinReview(dataDir,{now=Date.now(),cycle_id}={}) {
  const [catalog,state,classificationEvidence]=await Promise.all([
    readJson(path.join(dataDir,"catalog","candidates.json"),null),
    readPaperState(dataDir),
    readJson(path.join(dataDir,"strategy","meme-reference.json"),null)
  ]);
  return buildPaperCoinReviewFromLaptop({catalog,state,classificationEvidence,now,cycle_id});
}
