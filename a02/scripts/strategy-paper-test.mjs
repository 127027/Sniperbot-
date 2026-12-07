import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir, realpath} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {readJson, withFileLock, writeJsonAtomic} from '../src/storage/index.mjs';
import {PaperQuoteEvidence} from '../src/adapters/paper-quote-evidence.mjs';
import {HeliusSolanaAdapter} from '../src/adapters/helius-solana-adapter.mjs';
import {SourceRateLimiter} from '../src/adapters/source-rate-limiter.mjs';
import {readStrategyCandidateInput} from '../src/runtime/strategy-preview.mjs';
import {createStrategyClassificationReader} from '../src/runtime/strategy-classification.mjs';
import {StrategyPaperProof} from '../src/runtime/strategy-paper-proof.mjs';
import {LocalStrategyRuntime} from '../src/runtime/local-strategy-runtime.mjs';

const root = await realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const {values} = parseArgs({options: {
  'source-data': {type: 'string'}, run: {type: 'string'}, cycles: {type: 'string', default: '1'},
  'classification-file': {type: 'string'}, 'refresh-classification': {type: 'boolean'},
}});
const cycles = Number(values.cycles);
const config = await readJson(path.join(root, 'config', 'defaults.json'), null);
if (config?.mode !== 'PAPER_ONLY' || !values['source-data'] || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(values.run ?? '') ||
    !Number.isInteger(cycles) || cycles < 1 || cycles > 12) {
  throw new Error('Usage: node scripts/strategy-paper-test.mjs --source-data COLLECTOR_DIR --run ID [--cycles 1-12]');
}

const source = await realpath(path.resolve(values['source-data']));
const testRoot = path.join(root, '.a02-paper-test');
const data = path.join(testRoot, values.run);
const within = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
if (within(source, data) || within(testRoot, source)) throw new Error('PAPER_TEST_SOURCE_OUTPUT_OVERLAP');
await mkdir(testRoot, {recursive: true});
if (path.relative(root, await realpath(testRoot)) !== '.a02-paper-test') throw new Error('PAPER_TEST_ROOT_REDIRECTED');
await mkdir(data, {recursive: true});
if (path.relative(testRoot, await realpath(data)) !== values.run) throw new Error('PAPER_TEST_DATA_REDIRECTED');

const limiter = new SourceRateLimiter({dataDir: data});
const helius = new HeliusSolanaAdapter({apiKey: process.env[config.helius?.api_key_env ?? 'R32_HELIUS_API_KEY'],
  rateLimiter: limiter, requestsPerMinute: config.helius?.requests_per_minute ?? 60,
  tokenChecksPerHour: config.helius?.token_checks_per_hour ?? 12,
  maxHolderPages: config.helius?.max_holder_pages ?? 3, pageSize: config.helius?.holder_page_size ?? 1000});
const provider = new PaperQuoteEvidence({solanaAdapter: helius, rateLimiter: limiter, allowWsolBridge: true});
const runtime = new LocalStrategyRuntime({dataDir: data, proofAdapter: new StrategyPaperProof({evidence: provider})});
const readClassification = createStrategyClassificationReader({cachePath: path.join(data, 'meme-reference.json')});
const classificationEvidence = values['classification-file'] ? await readJson(path.resolve(values['classification-file']), null) :
  await readClassification({refresh: values['refresh-classification'] === true});

await withFileLock(path.join(data, 'locks', 'strategy-test-run.lock'), async () => {
  const reports = [];
  for (let cycle = 1; cycle <= cycles; cycle++) {
    if (cycle > 1) await delay(20_000);
    const now = Date.now();
    const input = await readStrategyCandidateInput(source, now, {classificationEvidence});
    const report = await runtime.runOnce({candidates: input.candidates, diagnostics: input.diagnostics});
    reports.push({...report, cycle, input_status: input.status, input_reason: input.reason});
    await writeJsonAtomic(path.join(data, 'status', 'strategy-paper-test.json'), {
      schema: 'a02.strategy-paper-test.v1', mode: 'PAPER_ONLY', no_trade: true, reports,
    });
    console.log(JSON.stringify({process: 'strategy-paper-test', mode: 'PAPER_ONLY', cycle, input_status: input.status,
      input_reason: input.reason, status: report.status, candidates: report.asset_count, top10: report.top10.length,
      checked: report.checked, buys: report.buys, sells: report.sells, cash_cents: report.cash_cents, open_positions: report.open_positions}));
  }
});
