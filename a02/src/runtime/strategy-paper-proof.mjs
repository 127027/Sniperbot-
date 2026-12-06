import {PaperQuoteEvidence} from '../adapters/paper-quote-evidence.mjs';
import {EUR_PAPER_POLICY} from '../core/paper-execution-v2.mjs';

const SOLANA = 'solana:mainnet-beta';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const CLASSIC_SCOPE = 'CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY';
const MAX_SIGNAL_AGE_MS = 90_000;
const MAX_U64 = (1n << 64n) - 1n;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SHA256 = /^[a-f0-9]{64}$/;

const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\s/.test(value);
const address = value => typeof value === 'string' && ADDRESS.test(value);
const amount = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= MAX_U64;
const identity = (value, signal) => value?.asset_id === signal.asset_id && value.chain_id === signal.chain_id &&
  value.contract_address === signal.contract_address && value.pool_address === signal.pool_address;
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const fail = code => { throw Object.assign(new Error(code), {code}); };

function verifyIntent(signal, now) {
  const generated = timestamp(signal?.generated_at), expires = timestamp(signal?.expires_at);
  if (signal?.mode !== 'PAPER_ONLY' || signal.authority !== 'LOCAL_STRATEGY' || signal.no_trade !== true ||
      signal.status !== 'CONDITIONAL_LOCAL_STRATEGY_SIGNAL' || signal.execution_status !== 'PAPER_SIMULATION_ONLY' ||
      !['BUY', 'SELL'].includes(signal.action) || !validId(signal.run_id) || !signal.run_id.startsWith('local-strategy-') ||
      !validId(signal.cycle_id) ||
      !validId(signal.signal_id) || signal.signal_id !== `${signal.run_id}:${signal.asset_id}:${signal.action}` ||
      !Number.isSafeInteger(now) || !Number.isFinite(generated) || !Number.isFinite(expires) ||
      generated > now || expires <= now || expires - generated > MAX_SIGNAL_AGE_MS) fail('LOCAL_STRATEGY_SIGNAL_INVALID');
  if (signal.chain_id !== SOLANA || !address(signal.contract_address) || !address(signal.pool_address) ||
      [USDC, WSOL, signal.pool_address].includes(signal.contract_address) ||
      signal.asset_id !== `${signal.chain_id}:${signal.contract_address}`) fail('LOCAL_STRATEGY_IDENTITY_UNSUPPORTED');
  if (signal.action === 'BUY' && (!Number.isInteger(signal.rank) || signal.rank < 1 || signal.rank > 10)) {
    fail('LOCAL_STRATEGY_BUY_RANK_INVALID');
  }
  return {generated, expires};
}

function exactRoute(side, direction, pool) {
  const pools = side.route_pools;
  if (!Array.isArray(pools) || !pools.every(address)) return false;
  if (side.route_type === 'DIRECT_EXACT_POOL') return pools.length === 1 && pools[0] === pool;
  return side.route_type === 'WSOL_BRIDGE_EXACT_POOL' && pools.length === 2 &&
    pools[0] !== pools[1] && pools[direction === 'BUY' ? 1 : 0] === pool;
}

function verifiedSide(side, {direction, input, output, sized, pool, generated, now}) {
  const requested = timestamp(side?.requested_at), received = timestamp(side?.retrieved_at);
  const expiry = side?.expires_at === null ? Infinity : timestamp(side?.expires_at);
  if (side?.status !== 'QUOTED_NOT_EXECUTED' || side.pool_address !== pool || side.input_mint !== input || side.output_mint !== output ||
      side.in_raw !== sized || !amount(sized) || !amount(side.min_out_raw) || !amount(side.out_raw) ||
      BigInt(side.min_out_raw) > BigInt(side.out_raw) || !exactRoute(side, direction, pool) ||
      !Number.isFinite(requested) || !Number.isFinite(received) || requested < generated || received < requested ||
      received > now || now - received > EUR_PAPER_POLICY.max_quote_age_ms || !(expiry > now) || side.latency_ms !== received - requested) {
    fail('LOCAL_STRATEGY_EXACT_QUOTE_REQUIRED');
  }
  return {...side, status: 'EXACT_POOL_QUOTED', reason: null, side: direction, received_at: side.retrieved_at};
}

/** Use one verified local provider collection for both Phase 5 and the PAPER_ONLY ledger proof. */
export class StrategyPaperProof {
  constructor({evidence, clock = Date.now} = {}) {
    if (!(evidence instanceof PaperQuoteEvidence) || typeof clock !== 'function') fail('LOCAL_STRATEGY_PROOF_CONFIG_INVALID');
    this.evidence = evidence;
    this.clock = clock;
  }

  supportsChain(chain) {
    return chain === SOLANA;
  }

  async collect({signal, position} = {}) {
    const {generated, expires} = verifyIntent(signal, this.clock());
    const isBuy = signal.action === 'BUY';
    if ((isBuy && position) || (!isBuy && (!identity(position, signal) || !amount(position.quantity_raw) ||
        position.entry_authority !== 'LOCAL_STRATEGY'))) {
      fail(isBuy ? 'LOCAL_STRATEGY_POSITION_ALREADY_OPEN' : 'LOCAL_STRATEGY_EXACT_POSITION_REQUIRED');
    }
    const {quote, risk, proof} = await this.evidence.collect(signal, position);
    const now = this.clock();
    if (!Number.isSafeInteger(now) || now >= expires || !identity(quote, signal) ||
        quote.signal_id !== signal.signal_id || quote.scope !== CLASSIC_SCOPE || proof?.scope !== CLASSIC_SCOPE ||
        quote.source_kind !== 'LAPTOP_VERIFIED_QUOTE' || quote.status !== 'QUOTED_NOT_EXECUTED' ||
        !SHA256.test(quote.evidence_id ?? '') || !SHA256.test(quote.fx_evidence_id ?? '') ||
        !Number.isSafeInteger(quote.net_exit_cents) || quote.net_exit_cents < 0 || !amount(quote.quantity_raw)) {
      fail('LOCAL_STRATEGY_VERIFIED_PROOF_REQUIRED');
    }

    const {chain_id: chain, contract_address: mint, pool_address: pool} = signal;
    const fxReceived = timestamp(proof.fx?.retrieved_at);
    if (!Number.isFinite(fxReceived) || fxReceived < generated || fxReceived > now ||
        !Number.isFinite(proof.fx?.usd_per_eur) || proof.fx.usd_per_eur <= 0 || proof.fx.usd_per_eur > 10) {
      fail('LOCAL_STRATEGY_FX_REQUIRED');
    }
    const fx = {rateDate: proof.fx.reference_date, usdPerEur: proof.fx.usd_per_eur, receivedAt: fxReceived};
    const sell = verifiedSide(proof.sell, {direction: 'SELL', input: mint, output: USDC,
      sized: quote.quantity_raw, pool, generated, now});
    if (fxReceived > timestamp(sell.requested_at) || quote.retrieved_at !== sell.received_at) {
      fail('LOCAL_STRATEGY_QUOTE_TIMING_INVALID');
    }
    if (!isBuy) {
      if (quote.quantity_raw !== position.quantity_raw || quote.entry_total_cents !== null || proof.buy !== null || risk !== null) {
        fail('LOCAL_STRATEGY_EXACT_POSITION_REQUIRED');
      }
      const phase5Sell = {chain, mint, pool, observedAt: timestamp(sell.received_at), quantityRaw: quote.quantity_raw,
        netProceedsCents: quote.net_exit_cents, exactPool: true};
      return {quote, risk, proof, roundTrip: null, fx, phase5Risk: null, phase5Sell};
    }

    const checkedAt = timestamp(risk?.checked_at);
    const riskReceived = Math.max(timestamp(proof.holder?.checked_at), timestamp(proof.mint?.checked_at));
    if (!identity(risk, signal) || risk.signal_id !== signal.signal_id || risk.scope !== CLASSIC_SCOPE ||
        !SHA256.test(risk.evidence_id ?? '') || risk.source_kind !== 'LAPTOP_VERIFIED_RISK' ||
        risk.holder_coverage !== 'VERIFIED' || risk.contract_rights !== 'VERIFIED' ||
        risk.sellability !== 'QUOTED_NOT_EXECUTED' || risk.executable_quote !== 'PAPER_ROUTE_QUOTED' ||
        !Number.isFinite(checkedAt) || checkedAt < generated || checkedAt > riskReceived || !(riskReceived <= now) ||
        now - checkedAt > EUR_PAPER_POLICY.max_risk_age_ms || quote.entry_total_cents !== EUR_PAPER_POLICY.stake_cents) {
      fail('LOCAL_STRATEGY_RISK_PROOF_REQUIRED');
    }

    const buy = verifiedSide(proof.buy, {direction: 'BUY', input: USDC, output: mint,
      sized: proof.buy?.in_raw, pool, generated, now});
    if (fxReceived > timestamp(buy.requested_at) || timestamp(buy.received_at) > timestamp(sell.requested_at) ||
        buy.min_out_raw !== quote.quantity_raw) fail('LOCAL_STRATEGY_QUOTE_TIMING_OR_SIZE_INVALID');
    const roundTrip = {scope: 'WALLETLESS_QUOTE_ONLY', status: 'EXACT_ROUND_TRIP_QUOTED', reason: null, mint, pool,
      requested_usdc_raw: buy.in_raw, reverse_token_raw: quote.quantity_raw, quoted_minimum_return_usdc_raw: sell.min_out_raw,
      quoted_minimum_delta_usdc_raw: (BigInt(sell.min_out_raw) - BigInt(buy.in_raw)).toString(), request_count: 2,
      started_at: buy.requested_at, finished_at: sell.received_at,
      elapsed_ms: timestamp(sell.received_at) - timestamp(buy.requested_at), buy, sell};
    const phase5Risk = {chain, mint, pool, status: 'PASS', observedAt: checkedAt, receivedAt: riskReceived};
    return {quote, risk, proof, roundTrip, fx, phase5Risk, phase5Sell: null};
  }
}
