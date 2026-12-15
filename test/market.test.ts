import test from 'node:test';
import assert from 'node:assert/strict';
import { FixtureClient, FixtureMiss } from '../src/fixtures.ts';
import { HttpClient, cgUrl } from '../src/http.ts';
import { price_at, trades_near, token_profile } from '../src/tools/market.ts';
import { resolveTier, exactTrade, nearestConfidence } from '../src/tiers.ts';
import { filterSuspect, preCoverage, lookalikes } from '../src/causes.ts';
import { createDataTools as versionedDataTools } from '../src/tools/index.ts';
import { prior_contact } from '../src/tools/wallet.ts';
import { fixtureDir, recorded } from './helpers.ts';
import { env, event, extraction, json, temp, time, trade, transfer, wallet } from './helpers.ts';
import type { DataClient, Query } from '../src/http.ts';

for (const r of recorded) test(`recorded ${r.name}: ${r.expected_tier}/${r.expected_cause ?? (r.expected_context.join(',') || 'normal')}`, async () => {
  const client = new FixtureClient(fixtureDir), coins = await client.cg('/coins/list', { include_platform: true });
  const ext = extraction({ coins, trades: r.wallet_trades });
  const tools = createDataTools(client, r.wallet, r.event, ext, []);
  const result = await resolveTier(r.event, r.wallet_trades, tools);
  assert.equal(result.tier, r.expected_tier); assert.equal(result.cause ?? null, r.expected_cause);
  assert.deepEqual(result.context, r.expected_context);
  assert.ok(result.evidence.length); assert.ok(result.evidence.every(e => /^2026-12-04T/.test(e.fetched_at)));
  assert.ok(result.evidence_urls.every(u => !/api_key|x-cg-pro-api-key/.test(u)));
});

// Explicit synthetic boundary overrides of a real recorded event and its response shapes.
async function scenario(patch: { pools?: any[]; rows?: any[]; candles?: number[][]; info?: any } = {}) {
  const r = recorded[0], base = new FixtureClient(fixtureDir), source = `/onchain/networks/solana/tokens/${r.event.mint}`;
  const info = await base.cg(source + '/info');
  const client: DataClient = { calls: 0, evidence: new Map(), cg: async (path: string, params: Query = {}) => {
    client.calls++; client.evidence!.set(cgUrl(path, params), { url: cgUrl(path, params), fetched_at: '2026-12-04T13:40:49Z' });
    if (path.endsWith('/info')) return patch.info ?? info;
    if (path.endsWith('/pools')) return { data: patch.pools ?? [{ id: 'solana_Pool', attributes: { address: 'Pool', pool_created_at: '2026-06-01T00:00:00Z' } }] };
    if (path.endsWith('/trades/range')) return { data: patch.rows ?? [] };
    if (/\/ohlcv\//.test(path)) return { data: { attributes: { ohlcv_list: patch.candles ?? [] } } };
    throw new Error('Unsupported synthetic boundary');
  }, rpc: async () => ({ result: null }) };
  const e = { ...r.event, kind: 'receipt' as const, counterparty: null };
  const tools = createDataTools(client, r.wallet, e, extraction(), []);
  const row = (id: string, price = 2, offset = 0, pool = 'Pool') => trade(id, { to_token_address: e.mint, price_to_in_usd: price,
    pool_address: pool, block_timestamp: new Date(Date.parse(e.time) + offset * 1000).toISOString() });
  return { client, e, tools, row };
}
test('nearest trades use the median of K=5, exclude own tx/anomalies/duplicates, and enforce count/spread', async () => {
  const s = await scenario();
  const data = [s.row('one', 2, 1), s.row('one', 2, 1), s.row('two', 2.1, 2), s.row('three', 2.2, 3), s.row('four', 2.3, 4), s.row('five', 2.4, 5),
    s.row('six', 2.5, 6), { ...s.row('bad'), attributes: { ...s.row('bad').attributes, is_anomalous: true } }, s.row(s.e.tx_hash, 1000)];
  const original = s.client.cg; s.client.cg = (path, params) => path.endsWith('/trades/range') ? original(path, params).then(() => ({ data })) : original(path, params);
  const near = await trades_near(s.client, s.e.mint, s.e.time, s.e.tx_hash, 60);
  assert.equal(near.count, 5); assert.equal(near.median_usd, 2.2); assert.equal(near.max_offset_seconds, 5); assert.equal(near.accepted, true);
  const tier = await resolveTier(s.e, [], s.tools);
  assert.equal(tier.tier, 'nearest_trades'); assert.equal(tier.price_usd, 2.2); assert.match(tier.reason, /own transaction excluded/);
  assert.ok(Math.abs(nearestConfidence(5, 0, 60, 1) - 1) < 1e-12);
});
test('narrow windows widen to ±300 then ±1800 and paging reads up to two extra cursors', async () => {
  const s = await scenario(); const requested: Query[] = [];
  const original = s.client.cg;
  s.client.cg = async (path, p = {}) => {
    const result = await original(path, p);
    if (!path.endsWith('/trades/range')) return result;
    requested.push(p);
    const half = (Date.parse(String(p.to) + 'Z') - Date.parse(String(p.from) + 'Z') - 60000) / 2000;
    const n = p.cursor === 'b' ? 3 : p.cursor === 'a' ? 2 : 1;
    return { data: [s.row(`trade-${half}-${n}`, 2, half === 1800 ? 400 + n : 1000)], meta: { next_cursor: n === 3 ? null : n === 2 ? 'b' : 'a' } };
  };
  const tier = await resolveTier(s.e, [], s.tools);
  assert.equal(tier.tier, 'nearest_trades'); assert.equal(tier.details?.half_width_seconds, 1800);
  assert.equal(requested.length, 9); assert.equal(requested[0].per_page, 300);
  assert.deepEqual(requested.slice(0, 3).map(p => p.cursor), [undefined, 'a', 'b']);
});
test('candle containing the event yields low/high/mid range; stale and future candles are excluded', async () => {
  const r = recorded[0], at = Math.floor(Date.parse(r.event.time) / 60000) * 60;
  const s = await scenario({ candles: [[at, 2, 3, 1, 2.5, 0], [at - 7200, 2, 3, 1, 2, 20]] });
  const tier = await resolveTier(s.e, [], s.tools);
  assert.equal(tier.tier, 'candle_range'); assert.equal(tier.price_usd, null); assert.equal(tier.mid_usd, 2); assert.deepEqual(tier.band, [1, 3]);
  assert.equal(tier.details?.interval, 'minute'); assert.equal(tier.result_type, 'range');
  const stale = await scenario({ pools: [], candles: [[at - 7200, 2, 3, 1, 2, 20]] });
  assert.equal((await resolveTier(stale.e, [], stale.tools)).cause, 'no_market');
});
test('hour fallback uses the containing hour and never selects a neighbouring hourly close', async () => {
  const s = await scenario(), original = s.client.cg, at = Math.floor(Date.parse(s.e.time) / 3600000) * 3600;
  s.client.cg = async (path, p) => {
    const result = await original(path, p);
    return path.endsWith('/ohlcv/hour') ? { data: { attributes: { ohlcv_list: [[at, 2, 4, 1, 3, 10]] } } } : result;
  };
  const tier = await resolveTier(s.e, [], s.tools);
  assert.equal(tier.tier, 'candle_range'); assert.equal(tier.details?.interval, 'hour'); assert.equal(tier.mid_usd, 2.5);
});
test('cause order refuses pre-coverage before any fetch; info 404 lookalikes use only Solana symbol matches', async () => {
  assert.equal(preCoverage({ ...event, time: '2026-04-30T23:59:59Z' }), true);
  const s = await scenario(); s.client.cg = async () => { throw new Error('must not fetch'); };
  const result = await resolveTier({ ...s.e, time: '2026-04-30T23:59:59Z' }, [], s.tools);
  assert.equal(result.cause, 'pre_coverage');
  const matches = lookalikes('Fake', 'spcxX', [{ id: 'real', symbol: 'SPCXx', name: 'Stock', platforms: { solana: 'Real' } },
    { id: 'eth-only', symbol: 'SPCXx', name: 'Stock', platforms: { ethereum: '0x1' } }]);
  assert.equal(matches.length, 1); assert.equal(matches[0].platforms.solana, 'Real');
});
test('launch window accepts only an exact trade and otherwise refuses even agreeing neighbours', async () => {
  const r = recorded[0], created = new Date(Date.parse(r.event.time) - 38_000).toISOString();
  const s = await scenario({ pools: [{ id: 'solana_Pool', attributes: { address: 'Pool', pool_created_at: created } }] });
  const refused = await resolveTier(s.e, [], s.tools);
  assert.equal(refused.cause, 'launch_window'); assert.match(refused.reason, /38 s/);
  const exactRow = s.row(s.e.tx_hash, 2);
  const accepted = await resolveTier(s.e, [exactRow], s.tools);
  assert.equal(accepted.tier, 'exact_trade'); assert.equal(accepted.price_usd, 2);
});
test('suspect pools lose all anomalous trades and quotes >3x other pools; candles cannot bypass rejection', async () => {
  const s = await scenario();
  const rows = [s.row('a', 2, 1, 'Good'), s.row('b', 2, 2, 'Good'), s.row('c', 2, 3, 'Good'), s.row('d', 30, 4, 'Bad')];
  assert.deepEqual(filterSuspect(rows, s.e.mint).dropped, ['Good', 'Bad']);
  // With two conflicting pools neither is independently trusted: both must be excluded.
  assert.equal(filterSuspect(rows, s.e.mint).rows.length, 0);
  const anomalous = { ...s.row('anomaly'), attributes: { ...s.row('anomaly').attributes, is_anomalous: true } };
  assert.deepEqual(filterSuspect([anomalous], s.e.mint).dropped, ['Pool']);
});
test('no_market is a refusal with only a flagged zero suggestion; sparse or spread-failing trades say why', async () => {
  const empty = await scenario({ pools: [] });
  const no = await resolveTier(empty.e, [], empty.tools);
  assert.equal(no.cause, 'no_market'); assert.equal(no.price_usd, null); assert.equal(no.suggested_price_usd, 0);
  const sparse = await scenario(); const original = sparse.client.cg;
  sparse.client.cg = async (path, p) => {
    const result = await original(path, p);
    return path.endsWith('/trades/range') ? { data: [sparse.row('a'), sparse.row('b')] } : result;
  };
  const thin = await resolveTier(sparse.e, [], sparse.tools);
  assert.equal(thin.cause, 'thin_evidence'); assert.match(thin.reason, /count < 3/);
  const wide = await scenario(); const originalWide = wide.client.cg;
  wide.client.cg = async (path, p) => {
    const result = await originalWide(path, p);
    return path.endsWith('/trades/range') ? { data: [wide.row('a', 1), wide.row('b', 2), wide.row('c', 3)] } : result;
  };
  const badSpread = await resolveTier(wide.e, [], wide.tools);
  assert.equal(badSpread.cause, 'thin_evidence'); assert.match(badSpread.reason, /spread .* > 1.5/);
});
test('fixture misses propagate through tiers and cannot silently turn into refusals or empty data', async () => {
  const client = new FixtureClient(fixtureDir);
  await assert.rejects(resolveTier({ ...event, mint: 'NeverRecorded' }, [], createDataTools(client, wallet, event, extraction(), [])), FixtureMiss);
});
test('exact trade still derives missing USD leg prices, skips anomalies and matches signature plus mint', () => {
  assert.equal(exactTrade(event, [trade('match', { tx_hash: event.tx_hash, price_to_in_usd: null })])?.price_usd, 2);
  assert.equal(exactTrade(event, [trade('bad', { tx_hash: event.tx_hash, is_anomalous: true })]), null);
});
test('live client requests version 1 RPC at both endpoints and never caches null transactions', async t => {
  const primary = env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/private');
  const fallback = 'https://api.mainnet-beta.solana.com';
  const attempts: string[] = [];
  const timeout = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  const http = new HttpClient({ cacheDir: await temp(t), sleep: async () => {}, fetch: async (url, init) => {
    attempts.push(String(url));
    assert.equal(JSON.parse(String(init?.body)).params[1].maxSupportedTransactionVersion, 1);
    if (attempts.length === 1) throw new TypeError('dropped');
    return json({ result: null });
  } });
  assert.deepEqual(await http.rpc('Sig'), { result: null });
  assert.deepEqual(await http.rpc('Sig'), { result: null });
  assert.deepEqual(attempts, [primary, fallback, primary, fallback]);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [6000, 30_000, 6000, 30_000]);
});
test('prior contact remains bounded by fetched history and cannot assert ownership', async () => {
  const result = await prior_contact(wallet, 'Sender', time, [transfer('old', { block_timestamp: '2026-05-01T00:00:00Z' }), transfer()], { from: '2026-01-01', to: '2026-07-01', complete: true });
  assert.equal(result.received_before, 1); assert.equal(result.ownership_proven, false);
});

test('dropped suspect pools cannot re-enter through an aggregate candle fallback', async () => {
  const r = recorded[0], at = Math.floor(Date.parse(r.event.time) / 60000) * 60;
  const s = await scenario({ candles: [[at, 2, 3, 1, 2, 10]] }), original = s.client.cg;
  s.client.cg = async (path, p) => {
    const result = await original(path, p);
    return path.endsWith('/trades/range') ? { data: [s.row('a', 2, 0, 'Good'), s.row('b', 2, 1, 'Good'), s.row('c', 2, 2, 'Good'), s.row('d', 30, 3, 'Bad')] } : result;
  };
  const result = await resolveTier(s.e, [], s.tools);
  assert.equal(result.tier, 'could_not_determine'); assert.ok(result.context.includes('suspect_pool'));
  assert.equal(result.price_usd, null);
});
test('token info 404 uses event symbol to identify a Solana lookalike without a pool lookup', async () => {
  const r = recorded.find((r: any) => r.expected_cause === 'not_indexed'), client = new FixtureClient(fixtureDir);
  const coins = [{ id: 'listed', symbol: 'Fake', name: 'Listed', platforms: { solana: 'DifferentMint' } }];
  const profile = await token_profile(client, r.event.mint, coins, 'fAKE');
  assert.equal(profile.status, 'not_indexed'); assert.equal(profile.lookalike_of[0].id, 'listed');
  assert.equal(client.requestedKeys.size, 1);
});
test('malformed candles and upstream failures cannot produce accepted prices or zeros', async () => {
  const s = await scenario({ candles: [['bad', 1, 2] as any] });
  await assert.rejects(resolveTier(s.e, [], s.tools), /Malformed candle/);
  const unavailable = await scenario(); unavailable.client.cg = async () => { throw new Error('upstream failed'); };
  await assert.rejects(resolveTier(unavailable.e, [], unavailable.tools), /upstream failed/);
});
test('held-out blind window hides trades within ±blind s, so the market truth never feeds the estimate', async () => {
  const s = await scenario();
  const rows = [s.row('at0', 9, 0), s.row('at1', 9, 1), s.row('at2', 9, -2), s.row('at3', 2, 3), s.row('at4', 2, -4), s.row('at5', 2, 5)];
  const near = await trades_near(s.client, s.e.mint, s.e.time, s.e.tx_hash, 60, 2);
  assert.equal(near.observed_count, 0); // the default scenario returns no rows
  const original = s.client.cg; s.client.cg = (path, params) => path.endsWith('/trades/range') ? original(path, params).then(() => ({ data: rows })) : original(path, params);
  const blinded = await trades_near(s.client, s.e.mint, s.e.time, s.e.tx_hash, 60, 2);
  assert.deepEqual(blinded.raw_rows.map((r: any) => r.id).sort(), ['at3', 'at4', 'at5']); assert.equal(blinded.median_usd, 2);
  const open = await trades_near(s.client, s.e.mint, s.e.time, s.e.tx_hash, 60);
  assert.equal(open.raw_rows.length, 6);
});

// These recordings predate the v2 checks. Preserve the v1 regression contract.
function createDataTools(...args: Parameters<typeof versionedDataTools>) { args[7] = 'v1'; return versionedDataTools(...args); }
