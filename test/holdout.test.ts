import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { csv, parseCsv, readRows, rowColumns } from '../src/evalpack.ts';
import { main } from '../src/holdout.ts';
import { ModelFailure } from '../src/llm.ts';
import type { ModelClient } from '../src/llm.ts';
import { reply } from './fake-model.ts';
import { env, event, temp, time, trade, wallet } from './helpers.ts';

const mint = event.mint, at = Date.parse(time) / 1000;
const point = { tier: 'nearest_trades', result_type: 'point', price_usd: 2, band: null, mid_usd: null, cause: null };
const finish = () => reply('finish', { proposed_outcome: point, memo: 'Priced at $2 via nearest_trades.' });
const rowsResult = async (dir: string) => parseCsv(await readFile(join(dir, 'rows_result.csv'), 'utf8'));
const row = (id: string, token = mint, truth: number | null = 2) => ({
  run: 'fresh', universe: 'test', wallet, mint: token, event_id: id, event_time: time, tx_hash: 'own', kind: 'swap',
  amount: '10', counterparty: 'Pool', market_truth_usd: truth,
});

function data(future: number | null = null) {
  const paths: string[] = [], rpcMethods: string[] = [];
  return { paths, rpcMethods, client: { calls: 0, evidence: new Map(), async cg(path, params) {
    this.calls++;
    paths.push(path);
    if (path === '/coins/list') return [];
    const token = path.split('/')[5];
    if (path.endsWith('/info')) return { data: { attributes: { address: token } } };
    if (path.endsWith('/pools')) return { data: [
      { id: 'solana_Pool', attributes: { address: 'Pool', pool_created_at: '2026-05-01T00:00:00Z',
        reserve_in_usd: future, base_token_price_usd: future }, relationships: { base_token: { data: { id: 'solana_' + token } } } },
      ...(future === null ? [] : [{ id: 'future', attributes: { pool_created_at: new Date((at + 1) * 1000).toISOString() } }]),
    ] };
    if (path.endsWith('/trades/range')) {
      const make = (offset: number, price: number, id = String(offset)) => trade(id, { to_token_address: token,
        block_timestamp: new Date((at + offset) * 1000).toISOString(), price_to_in_usd: price });
      return { data: [...(token === 'no-trades' ? [] : [-3, -4, -5].map(offset => make(offset, 2))),
        ...(future === null ? [] : [make(-3, future, 'own'), ...[-2, 0, 1, 2, 3].map(offset => make(offset, future))])] };
    }
    if (path.endsWith('/ohlcv/hour')) {
      assert.equal(params.before_timestamp, at);
      return { data: { attributes: { ohlcv_list: [
        ...(future === null ? [] : [[at + 3600, future, future, future, future, 1], [at, future, future, future, future, 1]]),
        ...(token === 'no-hour' ? [] : [[at - 3600, 3, 3, 3, 3, 1]]), [at - 7200, 9, 9, 9, 9, 1],
      ] } } };
    }
    throw new Error('Unexpected request: ' + path);
  }, async rpc(_signature, method = 'getTransaction') {
    rpcMethods.push(method);
    assert.equal(method, 'getAccountInfo');
    return { result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: {} } } } } };
  } } };
}

test('holdout selection freezes PackRow columns and filters truth and cause before sorting and capping each mint', async t => {
  const dir = await temp(t), rule = join(dir, 'rule.json'), out = join(dir, 'rows.csv');
  const heldout = (id: string, offset: number, cause_class = 'normal', market: number | null = 2, token = mint) => ({
    event: { ...event, id, mint: token, time: new Date((at + offset) * 1000).toISOString() },
    tier: point, cause_class, market, market_trade_count: 3, own_fill: 2.25,
    market_evidence: [{ url: 'https://pro-api.coingecko.com/api/v3/trades/range?api_key=fake&from=1' }],
  });
  async function batch(name: string, results: any[]) {
    const path = join(dir, name);
    await mkdir(join(path, 'wallets'), { recursive: true });
    await writeFile(join(path, 'summary.json'), JSON.stringify({ universe_sha256: name, wallets: [{ wallet }] }));
    await writeFile(join(path, 'wallets', wallet + '.json'), JSON.stringify({ run: { rows: [{ event }] }, eval: { results } }));
    return path;
  }
  const first = await batch('first', [heldout('launch', -5, 'launch_window'), heldout('d', 1), heldout('b', 0), heldout('missing', -4, 'normal', null)]);
  const second = await batch('second', [heldout('a', 0), heldout('first', -1), heldout('other-mint', -3, 'normal', 4, 'other')]);
  await writeFile(rule, JSON.stringify({ exclude_cause_classes: ['launch_window'], require_market_truth: true, max_per_mint: 3, order: 'event_time' }));
  await main(['--select', first, second, '--rule', rule, '--out', out]);
  assert.equal((await readFile(out, 'utf8')).split('\n')[0], rowColumns.join(','));
  const rows = await readRows(out);
  assert.deepEqual(rows.map(r => r.event_id), ['other-mint', 'first', 'a', 'b']);
  assert.equal(rows[2].market_truth_source, '/trades/range?from=1');
  assert.equal(rows[2].market_trade_count, 3);
  assert.equal(rows[2].agent_market_error_pct, 0);
  assert.equal(rows[2].naive_price_usd, null);
});

test('all holdout arms exclude future trades and unfinished candles, including model tool calls and fixture replay', async t => {
  env(t, 'COST_CAP_USD', '1');
  const dir = await temp(t), file = join(dir, 'rows.csv'), record = join(dir, 'record'), out = join(dir, 'out');
  await writeFile(file, csv([row('a')], rowColumns));
  const before = data(), after = data(999);
  const plan = [
    reply('fetch_candles', {}), reply('check_quote', { price_usd: 2 }), reply('resolve_ticker', { query: 'DROP' }),
    reply('inactive_coin_lookup', { query: 'DROP' }), reply('counter_leg', {}), reply('fetch_trades', { window_seconds: 60 }), finish(),
  ];
  const model: ModelClient = { complete: async req => plan[req.messages.filter(m => m.role === 'assistant').length] };
  const args = ['--rows', file, '--out', out];
  await main([...args, '--record', record], { client: before.client, model });
  const clean = await rowsResult(out);
  const summary = await main([...args, '--fixtures', record], { client: after.client });
  assert.deepEqual(await rowsResult(out), clean);
  assert.deepEqual(clean.map(r => [r.arm, r.status, r.price_usd]), [['fixed', 'priced', '2'], ['model', 'priced', '2'], ['hourly', 'priced', '3']]);
  assert.equal(clean[1].model_agreed, 'true');
  assert.ok(Number(clean[1].validator_added_checks) > 0);
  assert.equal(clean[1].memo_replaced, 'false');
  assert.equal(clean[1].latency_ms, '7');
  assert.equal(Number(clean[1].coingecko_calls), summary!.totals.coingecko_calls.model);
  assert.deepEqual(after.paths.filter(p => p.includes('/ohlcv/')), [`/onchain/networks/solana/tokens/${mint}/ohlcv/hour`]);
  assert.ok(!after.paths.includes('/onchain/search/pools'));
  assert.deepEqual(after.rpcMethods, ['getAccountInfo']);
});

test('holdout counts missing truth and unmatched prices with explicit error and coverage denominators', async t => {
  env(t, 'COST_CAP_USD', '1');
  const dir = await temp(t), file = join(dir, 'rows.csv'), out = join(dir, 'out');
  await writeFile(file, csv([row('both'), row('no-hour', 'no-hour'), row('no-truth', mint, null), row('no-trades', 'no-trades')], rowColumns));
  const summary = await main(['--rows', file, '--out', out], { client: data(999).client, model: { complete: async () => finish() } });
  assert.deepEqual(JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')), summary);
  assert.equal((await rowsResult(out)).length, 12);
  assert.equal(summary!.all_three_priced_n, 2);
  for (const [arm, s] of Object.entries(summary!.arms)) {
    assert.equal(s.n, 4);
    assert.equal(s.coverage_n, 4);
    assert.equal(s.coverage, 3 / 4);
    assert.equal(s.priced, 3);
    assert.equal(s.range + s.error + s.not_run, 0);
    assert.equal(s.refusals, 1);
    assert.deepEqual(s.refusals_by_cause, { thin_evidence: 1 });
    assert.equal(s.own_priced.n, 2);
    assert.equal(s.matched.n, 1);
    const error = arm === 'hourly' ? 50 : 0;
    assert.deepEqual(s.matched, { n: 1, median: error, p90: error, max: error, share_gt_20: error ? 1 : 0 });
  }
});

test('hourly-only holdout picks the previous full hour on a trade inside an hour', async t => {
  const dir = await temp(t), file = join(dir, 'rows.csv'), out = join(dir, 'out');
  await writeFile(file, csv([{ ...row('a'), event_time: new Date((at + 15 * 60) * 1000).toISOString() }], rowColumns));
  const source = data(999);
  const summary = await main(['--rows', file, '--out', out, '--arms', 'hourly'], { client: source.client });
  assert.deepEqual(Object.keys(summary!.arms), ['hourly']);
  assert.equal(summary!.all_three_priced_n, null);
  assert.deepEqual((await rowsResult(out)).map(r => [r.arm, r.price_usd]), [['hourly', '3']]);
  assert.deepEqual(source.rpcMethods, []);
});

test('holdout records cost-capped and model-failed rows while the other arms continue', async t => {
  env(t, 'COST_CAP_USD', '1');
  const dir = await temp(t), file = join(dir, 'rows.csv'), record = join(dir, 'record'), out = join(dir, 'out');
  await writeFile(file, csv(['first', 'second', 'third'].map(id => row(id)), rowColumns));
  const args = ['--rows', file, '--out', out], model = { complete: async () => ({ ...finish(), cost_usd: 0.02 }) };
  await main([...args, '--record', record], { client: data().client, model });
  process.env.COST_CAP_USD = '0.03';
  const capped = await main([...args, '--fixtures', record], { client: data().client });
  const modelRows = (await rowsResult(out)).filter(r => r.arm === 'model');
  assert.deepEqual(modelRows.map(r => r.status), ['priced', 'not_run', 'not_run']);
  assert.deepEqual(modelRows.map(r => Number(r.model_cost_usd)), [0.02, 0, 0]);
  assert.equal(modelRows[2].coingecko_calls, '0');
  assert.equal(capped!.model_stop_reason, 'cost_cap');
  assert.equal(capped!.totals.model_cost_usd, 0.02);
  assert.equal(capped!.arms.model.coverage, 1 / 3);
  assert.equal(capped!.arms.fixed.priced, 3);
  assert.equal(capped!.arms.hourly.priced, 3);
  assert.equal(capped!.all_three_priced_n, 1);

  const failed = await main([...args, '--record', record], { client: data().client,
    model: { complete: async () => { throw new ModelFailure('model timeout', 0.005, 12); } } });
  // A failed model call falls back to the rules for that row only; the arm keeps going and marks each fallback.
  const failedRows = (await rowsResult(out)).filter(r => r.arm === 'model');
  assert.deepEqual(failedRows.map(r => r.status), ['priced', 'priced', 'priced']);
  assert.deepEqual(failedRows.map(r => r.model_fallback), ['model timeout', 'model timeout', 'model timeout']);
  assert.equal(failed!.totals.model_cost_usd, 0.015);
  assert.equal(failed!.arms.model.n, 3);
  assert.equal(failed!.arms.model.model_fallbacks, 3);
  assert.equal(failed!.arms.fixed.priced, 3);
  assert.equal(failed!.model_stop_reason, undefined);
  process.env.COST_CAP_USD = '0.001';
  const cappedFailure = await main([...args, '--fixtures', record], { client: data().client });
  assert.equal(cappedFailure!.arms.model.not_run, 3);
  assert.equal(cappedFailure!.totals.model_cost_usd, 0);
});
