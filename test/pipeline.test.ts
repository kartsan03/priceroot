import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { run as versionedRun } from '../src/run.ts';
import { FixtureClient, FixtureMiss } from '../src/fixtures.ts';
import { evaluate as versionedEvaluate, percentile, summarize, markdownTable } from '../src/eval.ts';
import { extractEvents } from '../src/events.ts';
import { buildOutputs } from '../src/outputs.ts';
import { demo } from '../src/demo.ts';
import { fixtureDir, recorded } from './helpers.ts';
import { extraction, temp, trade } from './helpers.ts';

test('deterministic pipeline honors stake order and max-events, records ambiguous RPC category and evidence', async () => {
  const r = recorded[0], http = new FixtureClient(fixtureDir), coins = await http.cg('/coins/list', { include_platform: true });
  const ext = extraction({ events: ['1', '100', '0.1'].map((amount, i) => ({ ...r.event, id: `row-${i}`, amount })), trades: r.wallet_trades, coins });
  const result = await run({ wallet: r.wallet, from: '2026-11-04', to: '2026-12-04', maxEvents: 2 }, { http, extraction: ext });
  assert.deepEqual(result.rows.map(r => r.event.id), ['row-1', 'row-0']);
  assert.equal(result.summary.investigated, 2); assert.equal(result.summary.remaining[0].event.id, 'row-2');
  assert.ok(result.rows.every(r => r.classification.status === 'confirmed' && r.decision.category === 'unknown'));
  assert.ok(result.rows.every(r => r.tier.tier === 'exact_trade'));
  assert.equal('cost_usd' in result.summary, false);
});
test('held-out evaluation hides wallet prices, excludes own tx, and computes both truths independently', async () => {
  const r = recorded.find((r: any) => r.event.symbol === 'BTC'), client = new FixtureClient(fixtureDir);
  const coins = await client.cg('/coins/list', { include_platform: true });
  const truth = trade('truth', { block_timestamp: r.event.time, tx_hash: r.event.tx_hash, from_token_address: 'So11111111111111111111111111111111111111112',
    to_token_address: r.event.mint, price_to_in_usd: 10, pool_address: null });
  const ext = extraction({ trades: [truth], coins });
  const result = await evaluate(ext, client, r.wallet);
  assert.equal(result.n, 1); assert.equal(result.priced, 1); assert.equal(result.results[0].tier.tier, 'nearest_trades');
  const price = result.results[0].tier.price_usd;
  truth.attributes.price_to_in_usd = 100;
  const again = await evaluate(ext, client, r.wallet);
  assert.equal(again.results[0].tier.price_usd, price);
  assert.equal(again.results[0].market, result.results[0].market);
  assert.notEqual(again.results[0].own_fill_error_percent, result.results[0].own_fill_error_percent);
  assert.equal(percentile([], 0.5), null); assert.equal(percentile([0, 10], 0.5), 5);
});
test('eval excludes non-SOL/stable quotes and listed output tokens from heldout rows', async () => {
  const client = new FixtureClient(fixtureDir);
  const ext = extraction({ coins: [{ id: 'listed', symbol: 'L', name: 'L', platforms: { solana: 'ListedMint' } }],
    trades: [trade('wrong-quote', { from_token_address: 'ListedMint' }), trade('listed-output', { from_token_address: 'So11111111111111111111111111111111111111112', to_token_address: 'ListedMint' })] });
  assert.equal((await evaluate(ext, client, recorded[0].wallet)).n, 0);
});
test('per-cause metrics distinguish point/refusal/range and use finite point-only errors for each truth', () => {
  const rows = [
    { tier: { result_type: 'point' }, own_fill_error_percent: 10, market_error_percent: 2 },
    { tier: { result_type: 'point' }, own_fill_error_percent: 20, market_error_percent: null },
    { tier: { result_type: 'range' }, own_fill_error_percent: 100, market_error_percent: 50 },
    { tier: { result_type: 'refusal' }, own_fill_error_percent: null, market_error_percent: null },
  ];
  const s = summarize(rows);
  assert.deepEqual([s.n, s.priced, s.refused, s.range_only], [4, 2, 1, 1]);
  assert.equal(s.own_fill.p50, 15); assert.equal(s.own_fill.p90, 19); assert.equal(s.market.n, 1);
  assert.match(markdownTable({ normal: s }), /normal \| 4 \| 2 \| 1 \| 1/);
});
test('fixture-backed eval and CLI write JSON/markdown/HTML/CSVs fully offline', async t => {
  const dir = await temp(t), wallet = '2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828';
  for (const command of ['src/cli.ts', 'src/eval.ts']) {
    const child = spawnSync(process.execPath, [command, '--method', 'v1', '--fixtures', fixtureDir, command.includes('eval') ? '--wallets' : '--wallet', wallet,
      '--from', '2026-11-04', '--to', '2026-12-04', '--out', dir], { encoding: 'utf8', env: { ...process.env, COINGECKO_API_KEY: '', SOLANA_RPC_URL: '' } });
    assert.equal(child.status, 0, child.stderr);
  }
  const names = await readdir(dir);
  for (const name of ['events.csv', 'report.html', 'eval.json', 'eval.md']) assert.ok(names.includes(name));
  const report = JSON.parse(await readFile(join(dir, 'eval.json'), 'utf8'));
  assert.equal(report.overall.n, 1); assert.equal(report.overall.refused, 1);
});
test('pipeline fixture misses remain fatal instead of becoming successful empty results', async () => {
  const client = new FixtureClient(fixtureDir);
  const ext = extraction({ events: [{ ...recorded[0].event, mint: 'UnrecordedMint' }] });
  await assert.rejects(run({ wallet: recorded[0].wallet, from: '2026-11-04', to: '2026-12-04' }, { http: client, extraction: ext }), FixtureMiss);
});
test('synthetic demo still runs the real tier/output pipeline and CLI fully offline', async t => {
  const result = await demo();
  assert.deepEqual(result.rows.map(r => r.tier.tier), ['exact_trade', 'could_not_determine', 'candle_range']);
  assert.equal(result.summary.coingecko_calls, 0); assert.ok(result.summary.warnings[0].includes('SYNTHETIC'));
  assert.ok(buildOutputs(result)['koinly/SyntheticTradeMint.csv']);
  const dir = await temp(t);
  const child = spawnSync(process.execPath, ['src/cli.ts', '--demo', '--out', dir], { encoding: 'utf8', env: { ...process.env, COINGECKO_API_KEY: '' } });
  assert.equal(child.status, 0, child.stderr);
  assert.match(await readFile(join(dir, 'report.html'), 'utf8'), /SYNTHETIC OFFLINE DEMO/);
});

function run(options: Parameters<typeof versionedRun>[0], deps?: Parameters<typeof versionedRun>[1]) { return versionedRun({ ...options, method: 'v1' }, deps); }

function evaluate(...args: Parameters<typeof versionedEvaluate>) { args[4] = { ...args[4], method: 'v1' }; return versionedEvaluate(...args); }
