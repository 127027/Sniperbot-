import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {readJson, withFileLock} from '../storage/index.mjs';
import {PaperQuoteEvidence} from '../adapters/paper-quote-evidence.mjs';
import {HeliusSolanaAdapter} from '../adapters/helius-solana-adapter.mjs';
import {SourceRateLimiter} from '../adapters/source-rate-limiter.mjs';
import {LocalStrategyRuntime, publishStrategyStatus} from './local-strategy-runtime.mjs';
import {StrategyPaperProof} from './strategy-paper-proof.mjs';
import {readStrategyCandidateInput} from './strategy-preview.mjs';
import {createStrategyClassificationReader} from './strategy-classification.mjs';
import {createPaperPoolSampler} from './paper-pool-sampler.mjs';
import {workerLifecycle} from './worker-lifecycle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const config = await readJson(path.join(root, 'config', 'defaults.json'), null);
if (config?.mode !== 'PAPER_ONLY' || config.runtime?.integration_stage !== 'PAPER_LOCAL' || config.runtime.data_directory !== '.a02-data') {
  throw new Error('LOCAL_PAPER_STRATEGY_NOT_ENABLED');
}
const dataDir = path.join(root, '.a02-data');
const statusPath = path.join(dataDir, 'status', 'strategy-paper.json');
const intervalMs = 20_000;
const limiter = new SourceRateLimiter({dataDir});
const helius = config.helius ?? {};
const solana = new HeliusSolanaAdapter({apiKey: process.env[helius.api_key_env ?? 'R32_HELIUS_API_KEY'],
  rateLimiter: limiter, requestsPerMinute: helius.requests_per_minute ?? 60,
  tokenChecksPerHour: helius.token_checks_per_hour ?? 12, maxHolderPages: helius.max_holder_pages ?? 3,
  pageSize: helius.holder_page_size ?? 1000});
const provider = new PaperQuoteEvidence({solanaAdapter: solana, rateLimiter: limiter, allowWsolBridge: true});
const strategy = new LocalStrategyRuntime({dataDir, proofAdapter: new StrategyPaperProof({evidence: provider})});
const classification = createStrategyClassificationReader({cachePath: path.join(dataDir, 'strategy', 'meme-reference.json')});
const samplePools = createPaperPoolSampler({dataDir, rateLimiter: limiter});
const stop = new AbortController();
const beat = workerLifecycle(() => stop.abort());
const base = {schema: 'a02.local-strategy-status.v1', process: 'strategy-paper', integration_stage: 'PAPER_LOCAL', mode: 'PAPER_ONLY', no_trade: true};
const safeReason = error => /^[A-Z0-9_:.-]{1,120}$/.test(error?.code ?? error?.message ?? '') ?
  (error.code ?? error.message) : 'PAPER_STRATEGY_CYCLE_FAILED';
const publish = status => publishStrategyStatus(statusPath, status, {
  onError: code => console.error(JSON.stringify({process: base.process, status: 'STATUS_WRITE_FAILED', code})),
});

await withFileLock(path.join(dataDir, 'locks', 'strategy-paper-worker.lock'), async () => {
  while (!stop.signal.aborted) {
    const started = Date.now();
    beat('CHECKING');
    try {
      const [classificationEvidence, poolSampling] = await Promise.all([classification(), samplePools()]);
      const input = await readStrategyCandidateInput(dataDir, Date.now(), {classificationEvidence});
      if (stop.signal.aborted) break;
      const report = await strategy.runOnce({candidates: input.candidates, diagnostics: input.diagnostics});
      const status = {...report, ...base, input_status: input.status, input_reason: input.reason, pool_sampling: poolSampling, duration_ms: Date.now() - started};
      const published = await publish(status);
      console.log(JSON.stringify({process: base.process, status: status.status, input_status: input.status, input_reason: input.reason,
        candidates: status.asset_count, top10: status.top10.length, checked: status.checked, buys: status.buys, sells: status.sells,
        reasons: status.rejection_counts, pool_sampling: poolSampling, duration_ms: status.duration_ms}));
      beat(input.status === 'READY' ? status.status : 'WAITING', published ? input.reason : 'STATUS_WRITE_FAILED');
    } catch (error) {
      const reason = safeReason(error);
      await publish({...base, status: 'ERROR', reason, generated_at: new Date().toISOString()});
      beat('ERROR', reason);
      console.error(JSON.stringify({process: base.process, status: 'ERROR', reason}));
    }
    if (!stop.signal.aborted) await delay(Math.max(1000, intervalMs - (Date.now() - started)), undefined, {signal: stop.signal}).catch(error => {
      if (error.name !== 'AbortError') throw error;
    });
  }
  await publish({...base, status: 'STOPPED', generated_at: new Date().toISOString()});
});
