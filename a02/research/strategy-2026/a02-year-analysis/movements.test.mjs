import assert from 'node:assert/strict';
import test from 'node:test';
import {detectMovements,MAX_MOVEMENT_MS} from './movements.mjs';

const base=Date.parse('2026-01-01T00:00:00.000Z');
const at=ms=>new Date(base+ms).toISOString();
const s=n=>n*1000;
const tuple={chain_id:'solana:mainnet-beta',contract_address:'MintA',pool_address:'PoolA',source_id:'fixture'};
function p(ms,price,fields={}){
  return {...tuple,observed_at:at(ms),received_at:at(ms+1),price_usd:price,...fields};
}

test('one continuous doubling retains the rolling minimum, first crossing, and sampled peak',()=>{
  const [episode]=detectMovements([
    p(0,30),p(s(60),10,{liquidity_usd:1000,volume_24h_usd:20}),p(s(120),15),
    p(s(180),20,{liquidity_usd:2200,volume_24h_usd:35}),p(s(240),30,{liquidity_usd:3050}),
    p(s(300),22),p(s(360),19)
  ]);
  assert.equal(episode.anchor.price_usd,10);
  assert.equal(episode.anchor.volume_24h_usd,20);
  assert.equal(episode.first_double.price_usd,20);
  assert.equal(episode.first_double.volume_24h_usd,35);
  assert.equal(episode.peak.price_usd,30);
  assert.equal(episode.peak.liquidity_usd,3050);
  assert.equal(episode.growth_pct,200);
  assert.equal(episode.first_double_growth_pct,100);
  assert.equal(episode.duration_ms,s(120));
  assert.equal(episode.peak_duration_ms,s(180));
  assert.equal(episode.visible_delay_ms,s(120));
  assert.equal(episode.threshold_observation_delay_ms,1);
  assert.equal(episode.end.reason,'BELOW_DOUBLE');
  assert.equal(episode.end.censored,false);
  assert.equal(episode.end.observation.price_usd,19);
  assert.equal(episode.scope,'OBSERVED_USD_MOVEMENT_ONLY');
});

test('price resets seed a new independent rise without reusing the original low',()=>{
  const episodes=detectMovements([p(0,10),p(s(1),21),p(s(2),22),p(s(3),19),p(s(4),21),p(s(5),38)]);
  assert.equal(episodes.length,2);
  assert.deepEqual(episodes.map(e=>e.anchor.price_usd),[10,19]);
  assert.deepEqual(episodes.map(e=>e.first_double.price_usd),[21,38]);
  assert.equal(episodes[1].end.reason,'DATA_END');
  assert.equal(episodes[1].end.censored,true);
});

test('the 24-hour rolling comparison is inclusive and never reuses a sustained plateau',()=>{
  const rows=[p(0,10),p(MAX_MOVEMENT_MS,20),p(MAX_MOVEMENT_MS+1,60),p(MAX_MOVEMENT_MS+2,61),
    p(MAX_MOVEMENT_MS+3,19),p(MAX_MOVEMENT_MS+4,38),p(MAX_MOVEMENT_MS+5,37)];
  const episodes=detectMovements(rows);
  assert.equal(episodes.length,2);
  assert.equal(episodes[0].duration_ms,MAX_MOVEMENT_MS);
  assert.equal(episodes[0].peak.price_usd,20);
  assert.equal(episodes[0].end.reason,'ANCHOR_WINDOW_EXPIRED');
  assert.equal(episodes[1].anchor.price_usd,19);
  assert.equal(detectMovements([p(0,10),p(MAX_MOVEMENT_MS+1,20)]).length,0);
});

test('report interval uses receipt of first doubling and excludes future marks',()=>{
  const rows=[p(0,10),p(s(90),20,{received_at:at(s(130))}),p(s(150),50,{received_at:at(s(200))})];
  const options={start:at(s(100)),end:at(s(130))};
  const [episode]=detectMovements(rows,options);
  assert.equal(episode.first_double.observed_at,at(s(90)));
  assert.equal(episode.first_double.received_at,at(s(130)));
  assert.equal(episode.peak.price_usd,20);
  assert.equal(episode.end.at,at(s(130)));
  assert.equal(episode.end.censored,true);
  assert.equal(episode.end.reason,'WINDOW_END');
  assert.equal(detectMovements(rows,{start:at(s(130)+1),end:at(s(300))}).length,0);
  assert.equal(detectMovements(rows,{start:at(s(100)),end:at(s(130)-1)}).length,0);
});

test('identities, pools and providers are never mixed to create movement',()=>{
  const different=[{chain_id:'eip155:1'},{contract_address:'MintB'},{pool_address:'poola'}, {source_id:'Other'}];
  const foreign=different.map((id,i)=>p(s(i+1),40+i,id));
  assert.equal(detectMovements([p(0,10),...foreign]).length,0);
  const independent=[...foreign,p(s(6),80,{chain_id:'eip155:1'})];
  const [movement]=detectMovements(independent);
  assert.equal(movement.chain_id,'eip155:1');
  assert.equal(movement.anchor.price_usd,40);
});

test('an older point received after the fact cannot create a lower baseline',()=>{
  const rows=[p(s(20),100),p(s(1),10,{received_at:at(s(21))}),p(s(22),101),p(s(23),101,{high_usd:999,low_usd:1})];
  assert.equal(detectMovements(rows).length,0);
  assert.equal(detectMovements([p(s(20),100),p(s(21),300,{received_at:at(s(19))})]).length,0);
});

test('simultaneous conflicting ticks contribute no price and later disputes end an active episode',()=>{
  assert.equal(detectMovements([p(0,10),p(s(1),25),p(s(1),15)]).length,0);
  const rows=[p(0,10),p(s(1),20),p(s(1),20,{received_at:at(s(2))}),
    p(0,12,{received_at:at(s(3))}),p(s(4),30)];
  const episodes=detectMovements(rows);
  assert.equal(episodes.length,1);
  assert.equal(episodes[0].first_double.price_usd,20);
  assert.equal(episodes[0].peak.price_usd,20);
  assert.equal(episodes[0].end.reason,'CONFLICTING_TIMESTAMP');
  assert.equal(episodes[0].end.censored,true);
  assert.equal(episodes[0].end.observation,null);
  assert.equal(episodes[0].end.at,at(s(3)));
});

test('invalid input values are ignored and invalid report bounds fail clearly',()=>{
  const rows=[p(0,10),p(s(1),200,{observed_at:'2026-02-31T00:00:00Z'}),p(s(2),Infinity),
    p(s(3),200,{received_at:'2026-01-01T00:00:03'}),p(s(4),300,{pool_address:''})];
  assert.equal(detectMovements(rows).length,0);
  assert.throws(()=>detectMovements(rows,{start:at(2),end:at(1)}),/MOVEMENT_WINDOW_INVALID/);
});
