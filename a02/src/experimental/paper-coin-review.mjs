const DOTS = Object.freeze(Array.from({length:5}, (_,i) => "dot-"+(i+1)));
const MAX_SLOTS = 10;
const MAX_AGE = 120_000;
const MIN_HOUR_BASELINE_AGE = 55*60_000;
const HOUR = 60*60_000;
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const finite = n => typeof n === "number" && Number.isFinite(n);
const positive = n => finite(n) && n > 0;
const ms = x => typeof x === "string" && Number.isFinite(Date.parse(x)) &&
  new Date(Date.parse(x)).toISOString() === x ? Date.parse(x) : NaN;
const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const valid = x => typeof x?.asset_id === "string" && typeof x?.chain_id === "string" &&
  typeof x?.contract_address === "string" && typeof x?.pool_address === "string" &&
  !!x.chain_id && !!x.contract_address && !!x.pool_address &&
  x.asset_id === x.chain_id+":"+x.contract_address &&
  ((x.chain_id === "solana:mainnet-beta" && base58.test(x.contract_address) && base58.test(x.pool_address)) ||
    (/^eip155:[1-9][0-9]*$/.test(x.chain_id) && /^0x[0-9a-f]{40}$/.test(x.contract_address) &&
    /^0x[0-9a-f]{40}$/.test(x.pool_address)));

function rise(candidate, now) {
  const {baseline:b, latest:l} = candidate;
  if (!valid(candidate) || !valid(b) || !valid(l) || typeof b.provider !== "string" || !b.provider.trim() || b.provider !== l.provider ||
      ![b,l].every(p => p.asset_id === candidate.asset_id && p.pool_address === candidate.pool_address) ||
      !positive(b.price_usd) || !positive(l.price_usd)) return null;
  const t0 = ms(b.observed_at), t1 = ms(l.observed_at);
  if (!finite(t0) || !finite(t1) || t1 > now || now-t1 > MAX_AGE ||
      now-t0 > HOUR || t1-t0 < MIN_HOUR_BASELINE_AGE) return null;
  const multiple = l.price_usd/b.price_usd;
  return finite(multiple) && multiple >= 1.5 ? (multiple-1)*100 : null;
}

// Side-effect-free planning only. No transport, trade calls or synthetic research.
export function planPaperCoinReviews({cycle_id, as_of, candidates, positions}) {
  const now=ms(as_of);
  if (typeof cycle_id !== "string" || !cycle_id || !finite(now) ||
      !Array.isArray(candidates) || !Array.isArray(positions) || positions.length > MAX_SLOTS ||
      positions.some(x => !valid(x)) || new Set(positions.map(x=>x.asset_id)).size !== positions.length)
    throw Error("INVALID_PAPER_COIN_REVIEW_INPUT");

  const taken = new Set(positions.map(x=>x.asset_id));
  const drops = Object.create(null);
  const reject = key => { drops[key]=(drops[key]??0)+1; };
  const prospects = [];
  for (const x of candidates) {
    if (!valid(x)) { reject("IDENTITY_UNVERIFIED"); continue; }
    if (taken.has(x.asset_id)) { reject("ALREADY_OPEN"); continue; }
    if (x.classification !== "MEME" && x.classification !== "PUMP") { reject("CLASSIFICATION_MISSING"); continue; }
    if (!finite(x.potential_score) || x.potential_score < 0 || x.potential_score > 100) {
      reject("POTENTIAL_SCORE_MISSING_OR_INVALID"); continue;
    }
    const change = rise(x,now);
    if (change === null) { reject("NO_VALID_50_PERCENT_HOUR_MOVE"); continue; }
    prospects.push({x,change});
  }
  prospects.sort((a,b) => b.x.potential_score-a.x.potential_score ||
    b.change-a.change || cmp(a.x.asset_id,b.x.asset_id) ||
    cmp(a.x.pool_address,b.x.pool_address) || cmp(a.x.latest.provider,b.x.latest.provider) ||
    cmp(a.x.latest.observed_at,b.x.latest.observed_at));
  const jobs = DOTS.map(dot_id => ({mode:"PAPER_ONLY",no_trade:true,cycle_id,dot_id,as_of,tasks:[]}));
  const identity = x => ({asset_id:x.asset_id,chain_id:x.chain_id,contract_address:x.contract_address,pool_address:x.pool_address});
  const enqueue = task => jobs.reduce((a,b)=>a.tasks.length<=b.tasks.length?a:b).tasks.push(task);
  [...positions].sort((a,b)=>cmp(a.asset_id,b.asset_id)).forEach(x=>enqueue({
    ...identity(x),intent:"POSITION_REVIEW",expected:["HOLD","SELL","INSUFFICIENT_EVIDENCE"]}));
  let remaining = MAX_SLOTS-positions.length;
  for (const {x,change} of prospects) {
    if (!remaining) { reject("CAPACITY"); continue; }
    if (taken.has(x.asset_id)) { reject("DUPLICATE_ASSET"); continue; }
    taken.add(x.asset_id); remaining--;
    enqueue({...identity(x),intent:"ENTRY_REVIEW",move_percent:change,potential_score:x.potential_score,
      evidence:{provider:x.latest.provider,baseline_at:x.baseline.observed_at,baseline_usd:x.baseline.price_usd,
        latest_at:x.latest.observed_at,latest_usd:x.latest.price_usd},
      expected:["BUY","NO_BUY","INSUFFICIENT_EVIDENCE"]});
  }
  return {schema_version:"a02.paper.coin-review.preview.v1",mode:"PAPER_ONLY",no_trade:true,
    position_slots:positions.length,entry_slots:MAX_SLOTS-positions.length-remaining,empty_slots:remaining,jobs,drops};
}

const https = value => {
  try {
    const u=new URL(value);
    return typeof value==="string" && value.length<=2048 && u.protocol==="https:" &&
      !!u.hostname && !u.username && !u.password;
  } catch { return false; }
};

// Advisory validation, not a receipt or a simulated execution gate.
export function validatePaperCoinReviewResult(job, result, as_of) {
  const err = [];
  if (!job || !result || result.mode!=="PAPER_ONLY" || result.no_trade!==true ||
      result.cycle_id!==job.cycle_id || result.dot_id!==job.dot_id ||
      !DOTS.includes(job.dot_id) || !Array.isArray(job.tasks) || job.tasks.length>2 ||
      !Array.isArray(result.decisions) || result.decisions.length!==job.tasks.length ||
      !finite(ms(as_of)) || !finite(ms(job.as_of)) || ms(as_of)<ms(job.as_of))
    return {valid:false,errors:["RESULT_BINDING_INVALID"]};
  const seen=new Set();
  for (const d of result.decisions) {
    const t=job.tasks.find(t=>t.asset_id===d?.asset_id);
    if (!t || !valid(d) || d.pool_address!==t.pool_address || seen.has(d.asset_id) ||
        !t.expected.includes(d.decision) || typeof d.reason!=="string" ||
        !d.reason.trim() || d.reason.length>4000) {
      err.push("DECISION_INVALID"); continue;
    }
    seen.add(d.asset_id);
    const needsSource=d.decision==="BUY" || d.decision==="SELL" || d.decision==="HOLD";
    const e=d.evidence;
    if (needsSource && (!https(e?.url) || !finite(ms(e?.observed_at)) || ms(e.observed_at)>ms(as_of)))
      err.push("EVIDENCE_UNVERIFIED");
    if (d.decision==="BUY" && e?.observed_at && ms(as_of)-ms(e.observed_at)>MAX_AGE)
      err.push("BUY_EVIDENCE_STALE");
  }
  return {valid:!err.length,errors:err};
}
