import path from 'node:path';
import {createHash} from 'node:crypto';
import {writeJsonAtomic, withFileLock} from '../storage/index.mjs';
import {simulateVerifiedLocalStrategySignal} from '../core/paper-execution-v2.mjs';
import {evaluateTopTen} from '../../research/strategy-2026/a02-top10/top10.mjs';
import {ENTRY_POLICY} from '../../research/strategy-2026/a02-top10/entry-signals.mjs';
import {evaluateExit} from '../../research/strategy-2026/a02-top10/exit-signals.mjs';
import {LocalPaperRuntime, paperStatePath, readPaperState} from './local-paper-runtime.mjs';

const HISTORY_LIMIT = 256;
const EXIT_RECHECK_MS = 20_000;
const SOLANA = 'solana:mainnet-beta';
const iso = value => new Date(value).toISOString();
const assetId = row => `${row.chain}:${row.mint}`;
const signalKey = row => JSON.stringify([row.chain, row.mint, row.pool]);
const owner = position => position.entry_authority === 'LOCAL_STRATEGY';
const checksOf = state => Array.isArray(state.strategy_checks) ? state.strategy_checks : [];

function safeReason(error) {
  const reason = error?.code ?? error?.message;
  return typeof reason === 'string' && /^[A-Z0-9_:.-]{1,120}$/.test(reason) ? reason : 'LOCAL_STRATEGY_EVIDENCE_UNAVAILABLE';
}

export async function publishStrategyStatus(file, status, {writeStatus = writeJsonAtomic, onError} = {}) {
  try {
    await writeStatus(file, status);
    return true;
  } catch (error) {
    onError?.(safeReason(error));
    return false;
  }
}

function portfolioOf(ledger, now) {
  const holdings = ledger.positions.map(position => ({chain: position.chain_id, mint: position.contract_address,
    pool: position.pool_address, openedAt: Date.parse(position.opened_at), entryCents: position.entry_cost_cents,
    quantityRaw: position.quantity_raw, peakNetReturnBps: position.peak_net_return_bps ?? 0}));
  const hourlyBuys = ledger.events.filter(event => {
    const recorded = Date.parse(event.simulated_at);
    return event.action === 'BUY' && recorded <= now && recorded > now - 3_600_000;
  }).length;
  return {cashCents: ledger.cash_cents, entriesLastHour: hourlyBuys, openPositions: holdings};
}

function makeSignal({row, action, now, rank, observationId, expires}) {
  const id = createHash('sha256').update(JSON.stringify([row.chain, row.mint, row.pool, action, observationId])).digest('hex').slice(0, 24);
  const run = `local-strategy-${id}`;
  const asset = assetId(row);
  return {authority: 'LOCAL_STRATEGY', mode: 'PAPER_ONLY', no_trade: true,
    status: 'CONDITIONAL_LOCAL_STRATEGY_SIGNAL', execution_status: 'PAPER_SIMULATION_ONLY',
    chain_id: row.chain, contract_address: row.mint, pool_address: row.pool, asset_id: asset,
    run_id: run, cycle_id: run, signal_id: `${run}:${asset}:${action}`,
    action, rank, generated_at: iso(now), expires_at: iso(expires)};
}

function sellCheck({position, evidence, now}) {
  const [normalized] = portfolioOf({positions: [position], cash_cents: 0, events: []}, now).openPositions;
  return evaluateExit({now, position: normalized, sell: evidence.phase5Sell});
}

export class LocalStrategyRuntime {
  constructor({dataDir, proofAdapter, clock = Date.now, maxChecks = 2} = {}) {
    if (typeof dataDir !== 'string' || typeof proofAdapter?.collect !== 'function' ||
        !Number.isInteger(maxChecks) || maxChecks < 1 || maxChecks > 3) throw new Error('STRATEGY_RUNTIME_CONFIG_INVALID');
    this.dataDir = dataDir;
    this.proofAdapter = proofAdapter;
    this.clock = clock;
    this.maxChecks = maxChecks;
    this.lockPath = path.join(dataDir, 'locks', 'eur-paper-runtime.lock');
    this.paper = new LocalPaperRuntime({dataDir, evidence: proofAdapter, clock});
  }

  async #record({signal, candidate, evidence, initialPosition, error}) {
    return withFileLock(this.lockPath, async () => {
      const state = await readPaperState(this.dataDir);
      if (!state) throw new Error('STRATEGY_PAPER_STATE_MISSING');
      const previous = checksOf(state).find(row => row.signal_id === signal.signal_id);
      if (previous) return previous;

      const now = this.clock();
      let ledger = state.ledger;
      let status = 'BLOCKED';
      let reason = error;
      let exitEvaluation = null;
      if (!reason && now >= Date.parse(signal.expires_at)) reason = 'LOCAL_STRATEGY_SIGNAL_EXPIRED';
      if (!reason && candidate) {
        const verified = {...candidate, risk: evidence.phase5Risk, roundTrip: evidence.roundTrip};
        const final = evaluateTopTen({now, inputKind: 'OBSERVATION', candidates: [verified],
          portfolio: portfolioOf(ledger, now), fx: evidence.fx});
        if (!final.signals.length) {
          const row = final.top10[0] ?? final.excluded[0];
          reason = row?.decision === 'PORTFOLIO_LIMIT' ? 'PORTFOLIO_LIMIT' : row?.reasons?.[0] ?? 'STRATEGY_ENTRY_NOT_APPROVED';
        }
      } else if (!candidate) {
        const currentPosition = ledger.positions.find(row => row.asset_id === signal.asset_id);
        if (!currentPosition || !owner(currentPosition) || currentPosition.entry_signal_id !== initialPosition?.entry_signal_id) {
          reason = 'EXACT_LOCAL_STRATEGY_POSITION_REQUIRED';
        } else {
          exitEvaluation = sellCheck({position: currentPosition, evidence: reason ? {phase5Sell: null} : evidence, now});
          if (!exitEvaluation.actionable) {
            status = exitEvaluation.status;
            reason ??= exitEvaluation.reason;
            if (exitEvaluation.status === 'HOLD' && exitEvaluation.nextPeakNetReturnBps !== currentPosition.peak_net_return_bps) {
              ledger = {...ledger, positions: ledger.positions.map(row => row === currentPosition ?
                {...row, peak_net_return_bps: exitEvaluation.nextPeakNetReturnBps} : row)};
            }
          }
        }
      }

      if (!reason) {
        const applied = simulateVerifiedLocalStrategySignal(ledger, {signal, quote: evidence.quote, risk: evidence.risk}, now);
        ({ledger, status, reason} = applied);
      }

      const receipt = {strategy: 'LOCAL_STRATEGY', mode: 'PAPER_ONLY', signal_id: signal.signal_id,
        cycle_id: signal.cycle_id, asset_id: signal.asset_id, pool_address: signal.pool_address, action: signal.action,
        rank: signal.rank, status, reason: reason ?? exitEvaluation?.reason ?? null, attempted_at: iso(now),
        ...(exitEvaluation ? {exit_reason: exitEvaluation.reason} : {}),
        quote_evidence_id: evidence?.quote?.evidence_id ?? null};
      const attempts = status === 'SIMULATED_FILL' ? [...state.attempts, {...receipt, proof: evidence.proof}] : state.attempts;
      await writeJsonAtomic(paperStatePath(this.dataDir), {...state, ledger, attempts, updated_at: iso(now),
        strategy_checks: [...checksOf(state), receipt].slice(-HISTORY_LIMIT)});
      return receipt;
    }, {timeoutMs: 2000});
  }

  async #check(signal, candidate = null, initialPosition = null) {
    let evidence = null;
    let error = null;
    try { evidence = await this.proofAdapter.collect({signal, position: initialPosition}); }
    catch (failure) { error = safeReason(failure); }
    if (!error && (!evidence || !evidence.quote || signal.action === 'BUY' && !evidence.risk)) error = 'LOCAL_STRATEGY_PROOF_INCOMPLETE';
    return this.#record({signal, candidate, evidence, initialPosition, error});
  }

  async runOnce({candidates, diagnostics = null, advisories = null} = {}) {
    if (!Array.isArray(candidates)) throw new Error('STRATEGY_MARKET_CANDIDATES_INVALID');
    const now = this.clock();
    const state = await readPaperState(this.dataDir) ?? await this.paper.initialize();
    const portfolio = portfolioOf(state.ledger, now);
    const rank = inputs => evaluateTopTen({now, inputKind: 'OBSERVATION', candidates: inputs, portfolio});
    const watch = rank(candidates);
    const meme = rank(candidates.filter(row => row.classification === 'MEME'));
    const candidatesById = new Map(candidates.map(row => [signalKey(row), row]));
    const priorChecks = checksOf(state);
    const processed = new Set(priorChecks.map(row => row.signal_id));
    const sellAttemptAt = new Map(priorChecks.filter(row => row.action === 'SELL').map(row => [row.asset_id, Date.parse(row.attempted_at)]));
    const positions = state.ledger.positions.filter(owner).sort((a, b) =>
      (sellAttemptAt.get(a.asset_id) ?? 0) - (sellAttemptAt.get(b.asset_id) ?? 0));

    const entries = [];
    if (meme.slots > 0) {
      for (const row of meme.top10) {
        const candidate = candidatesById.get(signalKey(row));
        if (!candidate?.market || row.chain !== SOLANA) continue;
        const expires = candidate.market.observedAt + ENTRY_POLICY.marketMaxAgeMs;
        if (expires <= now) continue;
        const signal = makeSignal({row, rank: row.rank, action: 'BUY', now, expires,
          observationId: [candidate.market.sourceId, candidate.market.receivedAt]});
        if (!processed.has(signal.signal_id)) entries.push({signal, candidate});
      }
    }

    const receipts = [];
    const exitBudget = entries.length && this.maxChecks > 1 ? this.maxChecks - 1 : this.maxChecks;
    for (const position of positions) {
      if (receipts.length >= exitBudget) break;
      if (now - (sellAttemptAt.get(position.asset_id) ?? 0) < EXIT_RECHECK_MS) continue;
      const time = this.clock();
      const row = {chain: position.chain_id, mint: position.contract_address, pool: position.pool_address};
      const signal = makeSignal({row, action: 'SELL', rank: null, now: time, expires: time + 60_000,
        observationId: [position.entry_signal_id, Math.floor(time / EXIT_RECHECK_MS)]});
      if (!processed.has(signal.signal_id)) receipts.push(await this.#check(signal, null, position));
    }
    for (const {signal, candidate} of entries) {
      if (receipts.length >= this.maxChecks) break;
      if (this.clock() < Date.parse(signal.expires_at)) receipts.push(await this.#check(signal, candidate));
    }

    const current = await readPaperState(this.dataDir);
    const fills = receipts.filter(row => row.status === 'SIMULATED_FILL');
    const rejectionCounts = {};
    for (const row of watch.excluded) {
      for (const reason of row.reasons) rejectionCounts[reason] = (rejectionCounts[reason] ?? 0) + 1;
    }
    return {schema: 'a02.local-strategy-status.v1', process: 'strategy', mode: 'PAPER_ONLY', no_trade: true,
      generated_at: iso(this.clock()), status: fills.length ? 'PAPER_FILLS' : receipts.length ? 'CHECKED' : 'MONITORING',
      top10: watch.top10, diagnostics, advisories, rejection_counts: rejectionCounts, asset_count: candidates.length, shortlisted_memes: meme.top10.length,
      checked: receipts.length, receipts, buys: fills.filter(row => row.action === 'BUY').length,
      sells: fills.filter(row => row.action === 'SELL').length, cash_cents: current.ledger.cash_cents,
      open_positions: current.ledger.positions.length, strategy_open_positions: current.ledger.positions.filter(owner).length};
  }
}
