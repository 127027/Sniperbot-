// Versioned Dot advisory validation, no network or portfolio access.
export const MAX_TTL=90*60000;
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const time=x=>typeof x==='string'?Date.parse(x):NaN;
const validIdentity=x=>x?.chain==='solana'&&typeof x.address==='string'&&MINT.test(x.address);
const nonempty=x=>typeof x==='string'&&x.trim().length>0&&x.length<=4000;
const https=x=>{try{const u=new URL(x);return u.protocol==='https:'&&!u.username&&!u.password;}catch{return false;}};
const recent=(x,now,max=MAX_TTL)=>Number.isFinite(time(x))&&time(x)<=now&&now-time(x)<=max;
export function validAdvisory(a,now){
 return validIdentity(a)&&a.mode==='PAPER_ONLY'&&['BUY','SELL'].includes(a.action)&&
  recent(a.observed_at,now)&&time(a.expires_at)>now&&time(a.expires_at)-time(a.observed_at)<=MAX_TTL&&
  nonempty(a.thesis)&&Array.isArray(a.sources)&&a.sources.length>0&&a.sources.length<=10&&a.sources.every(https)&&
  Array.isArray(a.risks)&&a.risks.every(nonempty)&&Number.isInteger(a.rank)&&a.rank>=1&&a.rank<=10;
}
export const DEFAULT_POLICY=Object.freeze({quality_parts_enforced:false});
const PARTS={evidence:25,novelty:20,liquidity:20,narrative:20,risk:15};
function qualityError(a,required){
 const p=a.quality_parts;
 if(p===undefined&&!required)return null;
 if(!p||typeof p!=='object'||Array.isArray(p))return 'QUALITY_PARTS_MISSING';
 for(const [k,max] of Object.entries(PARTS)){
  if(!Number.isFinite(p[k])||p[k]<0||p[k]>max)return 'QUALITY_PART_INVALID:'+k;
 }
 if(a.quality_score!==Object.keys(PARTS).reduce((sum,k)=>sum+p[k],0))return 'QUALITY_SCORE_NOT_SUM';
 if(a.unrated!==undefined&&(!Array.isArray(a.unrated)||new Set(a.unrated).size!==a.unrated.length||a.unrated.some(k=>!Object.hasOwn(PARTS,k)||p[k]!==0)||a.unrated.length&&!nonempty(a.reason)))return 'INVALID_UNRATED';
 return null;
}
// This validates the structure of a sourced assertion, not the truth of external content.
function externalMemeSource(s){
 if(!https(s))return false;
 const u=new URL(s),h=u.hostname.toLowerCase();
 return !['github.com','api.github.com','raw.githubusercontent.com','mainnet.helius-rpc.com','api.mainnet-beta.solana.com'].includes(h)&&
 !h.endsWith('.githubusercontent.com')&&h.includes('.')&&!h.endsWith('.localhost')&&!/^\d+(\.\d+){3}$/.test(h);
}
function memeClaim(a,now){
 const m=a.meme_evidence;
 return m?.chain===a.chain&&m.address===a.address&&m.classification==='MEME'&&
  externalMemeSource(m.source)&&a.sources.includes(m.source)&&nonempty(m.reason)&&
  recent(m.observed_at,now)&&time(m.observed_at)<=time(a.observed_at);
}
const scored=a=>Number.isFinite(a.quality_score)&&a.quality_score>=0&&a.quality_score<=100;
const buyOrder=(a,b)=>Number(scored(b))-Number(scored(a))||
 (scored(a)&&scored(b)?b.quality_score-a.quality_score:0)||
 a.rank-b.rank||time(b.observed_at)-time(a.observed_at)||a.dot-b.dot||a.address.localeCompare(b.address);
// Each envelope is {expected_dot,feed}; caller binds expected_dot to its fixed file path.
// An unexpired SELL takes priority over BUY; absence of a signal never means SELL.
// Fresh objections veto only an explicit target dot or all BUYs if target_dot is null.
export function mergeSignals(inputs,now,{verifyEvidence,policy=DEFAULT_POLICY}={}){
 const byAddress=new Map(),objections=[],rejected=[],freshDots=[],notMeme=[],newIdentities=new Map();
 for(const {expected_dot,feed:f} of inputs){
  if(!Number.isInteger(expected_dot)||expected_dot<1||expected_dot>4||f?.dot!==expected_dot||
    f?.version!==1||f.mode!=='PAPER_ONLY'||!recent(f.run_at,now)||
    !Array.isArray(f.advisories)||f.advisories.length>20){rejected.push({dot:expected_dot,reason:'INVALID_OR_STALE_FEED'});continue;}
  freshDots.push(expected_dot);
  for(const n of (Array.isArray(f.new_identities)?f.new_identities.slice(0,30):[])){
   if(validIdentity(n)&&https(n.source)&&recent(n.observed_at,now)&&time(n.observed_at)<=time(f.run_at)){
    const old=newIdentities.get(n.address);
    const dots=[...new Set([...(old?.dots??[]),expected_dot])];
    const has_thesis=old?.has_thesis===true||nonempty(n.thesis)||Array.isArray(f.research)&&f.research.some(r=>r.address===n.address&&r.chain==='solana'&&r.verdict==='PROPOSE_BUY'&&nonempty(r.thesis));
    const latest=!old||time(n.observed_at)>time(old.observed_at)?{chain:'solana',address:n.address,source:n.source,observed_at:n.observed_at,dot:expected_dot}:old;
    newIdentities.set(n.address,{...latest,dots,has_thesis});
   }
  }
  let buyCount=0;
  for(let a of f.advisories){
   if(!validAdvisory(a,now)||time(a.observed_at)>time(f.run_at)||a.action==='BUY'&&++buyCount>10){
    rejected.push({dot:expected_dot,address:a?.address??null,reason:'INVALID_ADVISORY'});continue;
   }
   // Adjustment metadata is owned exclusively by the local validator.
   if(Object.hasOwn(a,'quality_adjustment')){const {quality_adjustment,...clean}=a;a=clean;}
   if(a.action==='BUY'){
    const strength=a.address_confirmation_strength;
    if(strength==='TECHNICAL_CONFIRMED'){
     let v;
     try{v=typeof verifyEvidence==='function'?verifyEvidence({chain:a.chain,address:a.address,now}):{identity:'UNKNOWN',reason:'NO_VERIFIER'};}catch{v={identity:'UNKNOWN',reason:'VERIFIER_ERROR'};}
     if(v?.identity!=='VERIFIED'||v.reason!=='OK'||v.chain!==a.chain||v.address!==a.address){
      rejected.push({dot:expected_dot,address:a.address,reason:'TECHNICAL_CONFIRMED_REJECTED:'+(v?.identity==='VERIFIED'?'KEY_OR_PROOF_MISMATCH':v?.reason??'INVALID_VERIFIER_RESULT')});continue;
     }
     if(!memeClaim(a,now)||!a.risks.length){
      rejected.push({dot:expected_dot,address:a.address,reason:'TECHNICAL_CONFIRMED_MEME_EVIDENCE_OR_RISK_MISSING'});continue;
     }
    }else if(!['TWO_INDEPENDENT','ONE_PLUS_MIRROR'].includes(strength)){
     rejected.push({dot:expected_dot,address:a.address,reason:strength?'ADDRESS_CONFIRMATION_INSUFFICIENT:'+String(strength).slice(0,40):'ADDRESS_CONFIRMATION_MISSING'});continue;
    }
    const q=qualityError(a,policy?.quality_parts_enforced===true||strength==='TECHNICAL_CONFIRMED');
    if(q){rejected.push({dot:expected_dot,address:a.address,reason:q});continue;}
    if(strength==='TECHNICAL_CONFIRMED'&&a.quality_parts.evidence>12){
     rejected.push({dot:expected_dot,address:a.address,reason:'TECHNICAL_EVIDENCE_SCORE_CAP'});continue;
    }
    if(strength==='ONE_PLUS_MIRROR'&&a.quality_parts?.evidence>12){
     const original=a.quality_score, evidence=a.quality_parts.evidence;
     a={...a,quality_parts:{...a.quality_parts,evidence:12},quality_score:original-evidence+12,
      quality_adjustment:{reason:'MIRROR_EVIDENCE_CAP',original_score:original,original_evidence:evidence}};
    }
    if(a.quality_score!==undefined&&!scored(a)){
     rejected.push({dot:expected_dot,address:a.address,reason:'INVALID_QUALITY_SCORE'});continue;
    }
   }
   const x={...a,dot:expected_dot};
   if(!byAddress.has(a.address))byAddress.set(a.address,[]);
   byAddress.get(a.address).push(x);
  }
  for(const o of Array.isArray(f.objections)?f.objections:[]){
   if(validIdentity(o)&&nonempty(o.reason)&&recent(o.observed_at,now)&&time(o.observed_at)<=time(f.run_at)&&
    (o.target_dot===null||Number.isInteger(o.target_dot)&&o.target_dot>=1&&o.target_dot<=4)&&
    o.target_dot!==expected_dot)objections.push({...o,dot:expected_dot});
  }
  for(const n of Array.isArray(f.not_meme)?f.not_meme:[]){
   if(validIdentity(n)&&nonempty(n.reason)&&recent(n.observed_at,now)&&time(n.observed_at)<=time(f.run_at))notMeme.push(n);
  }
 }
 const buys=[],sells=[];
 for(const [address,list] of byAddress){
  const ordered=list.sort((a,b)=>time(b.observed_at)-time(a.observed_at)||a.rank-b.rank||a.dot-b.dot);
  const sell=ordered.find(a=>a.action==='SELL');
  if(sell){sells.push(sell);continue;}
  const buy=ordered.sort((a,b)=>scored(a)||scored(b)?buyOrder(a,b):time(b.observed_at)-time(a.observed_at)||a.rank-b.rank||a.dot-b.dot).find(a=>!notMeme.some(n=>n.address===address)&&!objections.some(o=>o.address===address&&o.dot!==a.dot&&(o.target_dot===null||o.target_dot===a.dot)));
  if(buy)buys.push(buy);else rejected.push({address,reason:'VETOED'});
 }
 buys.sort(buyOrder);
 return {buys:buys.slice(0,10),sells,legacy_buys_without_parts:buys.filter(a=>a.quality_parts===undefined).map(a=>({dot:a.dot,address:a.address})),thesis_context_missing:buys.filter(a=>!MINT.test(a.pool_address??'')||!recent(a.market_observed_at,now)||time(a.market_observed_at)>time(a.observed_at)||!https(a.market_source)).map(a=>({dot:a.dot,address:a.address})),new_identities:[...newIdentities.values()],fresh_dots:[...new Set(freshDots)],rejected};
}
