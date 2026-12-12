import test from 'node:test';
import assert from 'node:assert/strict';
import { teacherTrace } from '../src/export_traces.ts';
import { INVESTIGATION_TOOLS } from '../src/loop.ts';
import { ask } from '../src/ask.ts';
import { parseInput } from '../src/parse.ts';
import { resolvePoolUnits } from '../src/tools/units.ts';
import { acceptableCandidates, checkQuote, quoteVerdict, resolve_ticker } from '../src/tools/recovery.ts';
import { createDataTools } from '../src/tools/index.ts';
import { counter_leg, TOKEN_2022 } from '../src/tools/forensics.ts';
import { resolveTier } from '../src/tiers.ts';
import { naiveCandle, evaluate, evaluateBaseline, baselineSummary } from '../src/eval.ts';
import { ReplayModel } from '../src/llm.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { extractEvents } from '../src/events.ts';
import { cgUrl } from '../src/http.ts';
import { pools } from '../src/tools/market.ts';
import type { DataClient } from '../src/http.ts';
import { event, extraction, time, trade, wallet, env, recording } from './helpers.ts';
import { reply, refusal } from './fake-model.ts';
import { liveClient, liveInputs, liveModel, listed, SNDK, RNLD } from './live-helpers.ts';

const mintAccount = (m = 1) => ({ result: { value: { owner: TOKEN_2022, data: { parsed: { type: 'mint', info: {
  extensions: [{ extension: 'scaledUiAmountConfig', state: { authority: null, multiplier: String(m) } }],
} } } } } });
function synthetic(cg: (path: string, params: any) => any, m = 1): DataClient {
  return { calls: 0, evidence: new Map(), fixtureMode: false,
    async cg(path, params = {}) { this.calls++; this.evidence!.set(cgUrl(path, params), { url: cgUrl(path, params), fetched_at: time }); return cg(path, params); },
    async rpc() { return mintAccount(m); } };
}

test('live mixed SNDK resolves pools before filtering and preserves per-UI trades', async () => {
  const result = await ask(liveInputs.sndk_mixed, { http: liveClient('sndk_mixed') });
  assert.equal(result.tier.result_type, 'point');
  const d = result.tier.details!; assert.ok(Math.abs(result.tier.price_usd! / d.anchor.price_usd - 1) < 0.02);
  assert.ok(d.pool_units.some((p: any) => p.unit === 'raw')); assert.ok(d.pool_units.some((p: any) => p.unit === 'UI'));
  const raw = result.trace.find(t => t.tool === 'trades_near')!.result.raw_rows;
  const ui = raw.filter((r: any) => r.attributes.reported_price_unit === 'UI'); assert.ok(ui.length >= 50);
  assert.ok(ui.every((r: any) => r.attributes.price_to_in_usd === r.attributes.reported_price_usd || r.attributes.price_from_in_usd === r.attributes.reported_price_usd));
  assert.match(result.tier.reason, /per UI unit, kept/); assert.ok(!result.tier.context.includes('suspect_pool'));
  const exported = teacherTrace(result.rows[0], null), names = new Set(INVESTIGATION_TOOLS.map(t => t.function.name));
  assert.ok(exported.messages.flatMap(m => m.tool_calls ?? []).every(c => names.has(c.function.name)));
  const summary = exported.verifier_results.find((t: any) => t.tool === 'trades_near').result;
  assert.equal(summary.median_usd, result.tier.price_usd); assert.ok(summary.pool_units.some((u: any) => u.unit === 'UI'));
});
test('scaled no-anchor two clusters normalize; one cluster refuses and mixed token candles cannot rescue it', async () => {
  const rows = [trade('ui', { pool_address: 'UI', price_to_in_usd: 100 }), trade('raw', { pool_address: 'Raw', price_to_in_usd: 800 })];
  const normalized = resolvePoolUnits(rows, event.mint, 8, [], null);
  assert.deepEqual(normalized.rows.map(r => r.attributes.price_to_in_usd), [100, 100]);
  assert.equal(resolvePoolUnits(rows, event.mint, 8, [], null, false).scaled_unit_ambiguous, true); // Partial pool lists cannot establish exactly two clusters.
  const twoCluster = synthetic(path => path.endsWith('/info') ? { data: { attributes: {} } } : path.endsWith('/pools') ? { data: [] } :
    path.endsWith('/trades/range') ? { data: ['a', 'b', 'c', 'd'].map((id, i) => trade(id, { pool_address: i < 2 ? 'UI' : 'Raw', price_to_in_usd: i < 2 ? 100 : 800 })) } : { data: { attributes: { ohlcv_list: [] } } }, 8);
  const e = { ...event, tx_hash: '' }, accepted = await resolveTier(e, [], createDataTools(twoCluster, wallet, e, extraction(), []));
  assert.equal(accepted.tier, 'nearest_trades'); assert.equal(accepted.price_usd, 100);

  const http = synthetic(path => path.endsWith('/info') ? { data: { attributes: {} } } : path.endsWith('/pools') ? { data: [] } :
    path.endsWith('/trades/range') ? { data: ['a', 'b', 'c'].map(id => trade(id)) } : { data: { attributes: { ohlcv_list: [[Date.parse(time) / 1000, 2, 3, 1, 2, 100]] } } }, 8);
  const trace: any[] = [], tier = await resolveTier({ ...event, tx_hash: '' }, [], createDataTools(http, wallet, { ...event, tx_hash: '' }, extraction(), trace));
  assert.equal(tier.cause, 'scaled_unit_ambiguous'); assert.equal(tier.price_usd, null);
  assert.ok(trace.some(t => t.tool === 'price_at' && t.result.skipped_scaled_units));
});
test('anchor drops unresolved pools and keeps resolved UI and raw prices', () => {
  const rows = [100, 800, 230].map((p, i) => trade(String(i), { pool_address: String(i), price_to_in_usd: p }));
  const result = resolvePoolUnits(rows, event.mint, 8, [], 100);
  assert.deepEqual(result.rows.map(r => r.attributes.price_to_in_usd), [100, 100]); assert.deepEqual(result.unit_unresolved, ['2']);
});
for (const name of ['butthole_idle_pool', 'ai_idle_pool']) test(`live ${name}: quote names the idle high-reserve pool, including refusal`, async () => {
  const result = await ask(liveInputs[name], { http: liveClient(name) });
  const source = result.quote!.quote_source; assert.equal(source.kind, 'pool_price'); assert.equal(source.idle_high_reserve, true);
  assert.equal(source.name, name.startsWith('ai') ? 'JENNY / AI' : 'Pig / BUTTHOLE'); assert.ok(source.reserve_usd >= 10_000); assert.equal(source.volume_24h_usd, 0);
  assert.equal(typeof source.time_gap_seconds, 'number'); assert.match(source.description, /current/);
  assert.equal(result.quote!.explanation, result.quote!.verdict === 'inconsistent' ? 'pool_price' : null);
});
test('raw SNDK quote identifies scaled units in both ratio directions, including on refusal', async () => {
  const result = await ask(liveInputs.sndk_raw_quote, { http: liveClient('sndk_raw_quote') });
  assert.equal(result.quote!.quote_source.kind, 'scaled_unit');
  const tier = { ...result.tier, price_usd: 100, details: { multiplier: 8 } };
  assert.equal(quoteVerdict(12.5, tier).quote_source.kind, 'scaled_unit');
  const refused = quoteVerdict(800, { ...tier, result_type: 'refusal', price_usd: null, mid_usd: 100 });
  assert.equal(refused.quote_source.kind, 'scaled_unit'); assert.equal(refused.explanation, null);
});
test('pool quote search includes every page beyond the profile limit', async () => {
  let pages = 0;
  const http = synthetic((_path, params) => { pages++; return { data: Array.from({ length: params.page <= 10 ? 20 : 1 }, (_, i) => ({
    id: `${params.page}-${i}`, attributes: { address: `${params.page}-${i}`, name: 'Idle', reserve_in_usd: '20000', volume_usd: { h24: '0' }, quote_token_price_usd: params.page === 11 ? '5' : '1' },
    relationships: { quote_token: { data: { id: `solana_${event.mint}` } } },
  })) }; });
  const tier = { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, context: [], details: {}, evidence: [], evidence_urls: [], confidence: 0, reason: 'thin' } as any;
  const checked = await checkQuote(http, event, 5, tier, async () => ({ pool_list_complete: false }), async () => ({}));
  assert.equal(checked.quote_source.pool_address, '11-0'); assert.equal(pages, 11); assert.equal(checked.explanation, null);
});
test('quote launch and >=24h stale matches require observed prices; refusal explanation stays null', async () => {
  const e = { ...event, tx_hash: '' }, at = Date.parse(time) / 1000;
  const http = synthetic(() => ({ data: [trade('a', { price_to_in_usd: 2 }), trade('b', { price_to_in_usd: 4 })] }));
  const tier = { tier: 'nearest_trades', result_type: 'point', price_usd: 1, context: [], evidence: [], evidence_urls: [], reason: '', confidence: 1 } as any;
  const profile = async () => ({ pool_list_complete: true, pools: [{ created_at: new Date((at - 1) * 1000).toISOString() }], evidence: [] });
  assert.equal((await checkQuote(http, e, 3, tier, profile, async () => ({}))).quote_source.kind, 'launch_window');
  const noPools = async () => ({ pool_list_complete: true, pools: [], evidence: [] });
  for (const age of [86399, 86400]) {
    const result = await checkQuote(http, e, 2, tier, noPools, async () => ({ closes: [{ price_usd: 2, closed_at: at - age }], evidence: [] }));
    assert.equal(result.quote_source?.kind ?? null, age === 86400 ? 'stale' : null);
  }
});
test('listed SNDK is never a lookalike; reserve and volume aggregate unique pools; two unlisted mints remain ambiguous', async () => {
  const rows = [10, 20].map((n, i) => ({ id: String(i), attributes: { address: String(i), name: 'SNDK / SOL', reserve_in_usd: String(n), volume_usd: { h24: n / 2 } },
    relationships: { base_token: { data: { id: `solana_${SNDK}` } } } }));
  const http = synthetic(() => ({ data: rows })), coins = [...listed, { ...listed[0], id: 'another-sndk', platforms: { solana: RNLD } }];
  const result = await resolve_ticker(http, 'SNDK', coins.slice(0, 1));
  assert.equal(result.mint, SNDK); assert.equal(result.candidates[0].lookalike, false); assert.equal(result.candidates[0].reserve_usd, 30); assert.equal(result.candidates[0].volume_24h_usd, 15);
  assert.equal((await resolve_ticker(http, 'SNDK', coins)).candidates.find((c: any) => c.mint === SNDK).lookalike, false);
  const ambiguous = await resolve_ticker(synthetic(() => ({ data: rows.map((r, i) => ({ ...r, relationships: { base_token: { data: { id: `solana_${i ? RNLD : SNDK}` } } } })) })), 'SNDK', []);
  assert.equal(ambiguous.ambiguous, true); assert.equal(ambiguous.candidates.length, 2);
  assert.deepEqual(acceptableCandidates([{ mint: 'a', listed: true, lookalike: false }, { mint: 'b', listed: false, lookalike: false }]), []);
});
test('CSV without hash accepts headers and mints, preserves amount and event time; fixed sole ticker resolves', async () => {
  for (const text of ['2026-11-20 14:06:38,RNLD,111', 'date,currency,amount\n2026-11-20 14:06:38,RNLD,111', `date,mint,amount\n2026-11-20 14:06:38,${SNDK},111`]) assert.equal(parseInput(text).ok, true);
  const http = liveClient('sndk_mixed'), input = `2026-12-04T15:10:57Z,${SNDK},111`, result = await ask(input, { http });
  assert.equal(result.rows[0].event.amount, '111'); assert.equal(result.rows[0].event.time, '2026-12-04T15:10:57.000Z'); assert.ok(result.tier.price_usd! > 90); assert.equal(result.rows[0].indicative_usd, 111 * result.tier.price_usd!);
  assert.equal((await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker') })).mint, RNLD);
});
test('recorded RNLD triage choices now finish the unique mint; repeats consume budget and strict model replay works', async () => {
  const result = await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker'), planner: 'llm', model: await liveModel('llm_csv_ticker') });
  assert.equal(result.mint, RNLD); assert.equal(result.rows.length, 1); assert.equal(result.rows[0].event.amount, '111');
  const triage = result.triage_model!; assert.equal(triage.exchanges.length, 7); assert.equal(triage.exchanges.at(-1)!.force_finish, true);
  assert.equal(JSON.parse(triage.messages[1].content!).parse_input.ok, true);
  assert.ok(result.trace.some(t => /Repeated identical/.test(t.result?.note ?? '')));
  assert.ok(result.trace.some(t => t.tool === 'planner' && t.result.required_mint === RNLD));
  assert.ok(result.model!.cost_usd > 0); assert.ok(result.model!.prompt_tokens >= triage.prompt_tokens); assert.ok(result.model!.latency_ms > 0);
  const investigation = result.rows[0].model!;
  const replay = new ReplayModel({ [triage.event_id]: triage.exchanges, ...(investigation ? { [investigation.event_id]: investigation.exchanges } : {}) });
  const again = await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker'), planner: 'llm', model: replay });
  assert.deepEqual(again.tier, result.tier);
});
test('forced triage finish must name the deterministic candidate, and cost cap records usage before stopping', async t => {
  const model = { complete: async (req: any) => req.forceFinish ? reply('finish', { mint: SNDK }) : reply('parse_input', { text: liveInputs.llm_csv_ticker }) };
  const refused = await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker'), planner: 'llm', model });
  assert.equal(refused.tier.cause, 'ambiguous_input');
  env(t, 'COST_CAP_USD', '0.00014'); let calls = 0;
  const capped = await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker'), planner: 'llm', model: { complete: async () => { calls++; return reply('parse_input', { text: liveInputs.llm_csv_ticker }); } } });
  assert.equal(calls, 1); assert.equal(capped.model!.cost_usd, 0.00014); assert.equal(capped.model!.exchanges.at(-1)!.error, 'cost cap reached');
});
test('counter price linearly interpolates bracketing points and records signed offsets; otherwise keeps nearest', async () => {
  const at = Date.parse(time) / 1000;
  const tx = { status: 'confirmed', wallet_signed: true, category: 'swap', block_time: at,
    wallet_token_changes: [{ mint: event.mint, amount: 10 }, { mint: 'native:sol', amount: -2 }], token_programs: {}, evidence: [] };
  const { NATIVE_SOL } = await import('../src/classify.ts'); tx.wallet_token_changes[1].mint = NATIVE_SOL;
  const scale = async () => ({ status: 'ok', multiplier: 1, evidence: [] });
  const result = await counter_leg(synthetic(() => ({ prices: [[(at - 300) * 1000, 100], [(at + 900) * 1000, 140]] })), event, [], tx, scale);
  assert.equal(result!.details!.counter_usd, 110); assert.equal(result!.price_usd, 22);
  assert.deepEqual(result!.details!.interpolation.points.map((p: any) => p.offset_seconds), [-300, 900]);
  const nearest = await counter_leg(synthetic(() => ({ prices: [[(at - 300) * 1000, 100], [(at + 3601) * 1000, 140]] })), event, [], tx, scale);
  assert.equal(nearest!.price_usd, 20); assert.equal(nearest!.details!.interpolation, undefined);
});
test('naive baseline takes hour close unchanged despite malformed OHLC checks and never queries scale or trades', async () => {
  const at = Date.parse(time) / 1000, seen: any[] = [];
  const http = synthetic((path, params) => { seen.push([path, params]); return { data: { attributes: { ohlcv_list: [[at, 1, 2, 0, 800, 0]] } } }; }, 8);
  const result = await naiveCandle(http, event); assert.equal(result.price_usd, 800); assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], [`/onchain/networks/solana/tokens/${event.mint}/ohlcv/hour`, { before_timestamp: at + 21601, limit: 48, currency: 'usd', include_inactive_source: 'true' }]);
  const summary = baselineSummary([{ tier: result, coingecko_calls: 1, market_error_percent: 21, own_fill_error_percent: 0 }]);
  assert.equal(summary.market.false_price_rate, 1); assert.equal(summary.own_fill.false_price_rate, 0);
});

test('listed ticker quote refuses when recorded same-symbol candidates lack 10x reserve dominance', async () => {
  const result = await ask(liveInputs.llm_ticker_quote, { http: liveClient('llm_ticker_quote'), planner: 'llm', model: await liveModel('llm_ticker_quote') });
  assert.equal(result.mint, null); assert.equal(result.rows.length, 0); assert.equal(result.tier.cause, 'ambiguous_input');
  const [listed, other] = result.candidates;
  assert.equal(listed.mint, SNDK); assert.ok(listed.reserve_usd < 10 * other.reserve_usd);
  assert.equal(result.model!.exchanges.length, result.triage_model!.exchanges.length);
  assert.equal(result.model!.prompt_tokens, result.triage_model!.prompt_tokens);
  assert.equal(JSON.parse(result.messages[1].content!).parse_input.ok, true);
});
test('baseline arms share both truths and cause classes on held-out recordings; requests are covered', async () => {
  const http = new FixtureClient(recording), w = '2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828';
  const ext = await extractEvents(http, w, '2026-11-04', '2026-12-04'), report = await evaluateBaseline(ext, http, w);
  assert.deepEqual(report.fixture_misses, []);
  for (const arm of Object.values(report.arms)) {
    assert.equal(arm.length, 1); assert.equal(arm[0].own_fill, report.arms.v2[0].own_fill); assert.equal(arm[0].market, report.arms.v2[0].market);
    assert.equal(arm[0].cause_class, report.arms.v2[0].cause_class);
    assert.equal(arm[0].own_fill_truth_source, 'counter_leg'); assert.deepEqual(arm[0].own_fill_evidence, report.arms.v2[0].own_fill_evidence);
  }
  assert.equal(report.arms.naive[0].coingecko_calls, 1);
});

test('a tool-less model reply forces finish and retains the reply and its usage', async () => {
  const model = { complete: async (req: any) => {
    if (!req.event_id.startsWith('ask:triage:')) return reply('finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' });
    if (!req.forceFinish) return { ...reply('parse_input', {}), message: { role: 'assistant' as const, content: 'I found a single RNLD candidate.' } };
    assert.deepEqual(req.tools.map((t: any) => t.function.name), ['finish']);
    return reply('finish', { mint: RNLD });
  } };
  const result = await ask(liveInputs.llm_csv_ticker, { http: liveClient('llm_csv_ticker'), planner: 'llm', model });
  assert.equal(result.mint, RNLD); assert.equal(result.triage_model!.exchanges.length, 2);
  assert.equal(result.triage_model!.prompt_tokens, 200); assert.equal(result.triage_model!.exchanges[0].reply!.message.content, 'I found a single RNLD candidate.');
});

test('optional quote-source failures retain the verified verdict and reject invalid quote inputs', async () => {
  const tier = { tier: 'nearest_trades', result_type: 'point', price_usd: 2, context: [], evidence: [], evidence_urls: [], confidence: 1, reason: 'sourced' } as any;
  const profile = async () => { throw new Error('source unavailable'); };
  const result = await checkQuote(synthetic(() => null), event, 2, tier, profile, async () => ({}));
  assert.equal(result.verdict, 'consistent'); assert.equal(result.quote_source, null); assert.equal(result.source_unavailable, true);
  await assert.rejects(checkQuote(synthetic(() => null), event, -1, tier, profile, async () => ({})), /Invalid quote/);
});

test('scaled held-out market truth and own-fill proxy use each pool unit exactly once', async () => {
  const heldout = trade('own', { from_token_address: 'So11111111111111111111111111111111111111112', price_to_in_usd: 100 });
  const rows = [...['a', 'b', 'c'].map(id => trade(id, { block_timestamp: new Date(Date.parse(time) + 5000).toISOString(), price_to_in_usd: 100 })),
    trade('market-ui', { block_timestamp: new Date(Date.parse(time) + 1000).toISOString(), price_to_in_usd: 100 }),
    trade('market-raw', { block_timestamp: new Date(Date.parse(time) + 1000).toISOString(), pool_address: 'Raw', price_to_in_usd: 800 })];
  const http = synthetic(path => path.endsWith('/info') ? { data: { attributes: { coingecko_coin_id: 'drop' } } } : path.endsWith('/pools') ? { data: [] } :
    path.includes('/market_chart/range') ? { prices: [[Date.parse(time), 100]] } : { data: rows }, 8);
  const report = await evaluate(extraction({ trades: [heldout] }), http, wallet, 30, { method: 'v2' });
  assert.equal(report.results[0].tier.price_usd, 100); assert.equal(report.results[0].market, 100);
  assert.equal(report.results[0].coingecko_own_fill_proxy, 100); assert.equal(report.results[0].market_error_percent, 0);
});

test('a multiplier within 3% of 1 normalizes every pool instead of refusing for unresolved units', () => {
  const m = 'Mint1111111111111111111111111111111111111111';
  const row = (id: string, pool: string, price: number) => ({ id, attributes: { to_token_address: m, from_token_address: 'So11111111111111111111111111111111111111112',
    to_token_amount: '1', from_token_amount: '1', price_to_in_usd: String(price), pool_address: pool } });
  const out = resolvePoolUnits([row('a', 'P1', 100.4), row('b', 'P2', 100)], m, 1.004, [], 100);
  assert.equal(out.rows.length, 2);
  assert.equal(out.scaled_unit_ambiguous, false);
  assert.ok(Math.abs(out.rows[0].attributes.price_to_in_usd - 100) < 1e-9);
  assert.deepEqual(out.pool_units.map(u => u.unit), ['indistinct', 'indistinct']);
});

test('a consistent quote for a near-1 multiplier has no scaled_unit source', () => {
  const tier: any = { tier: 'nearest_trades', result_type: 'point', price_usd: 100, confidence: 0.8, context: [], evidence_urls: [], details: { multiplier: 1.04 } };
  const verdict = quoteVerdict(100.5, tier);
  assert.equal(verdict.verdict, 'consistent');
  assert.equal(verdict.quote_source, null);
  assert.equal(quoteVerdict(800, { ...tier, details: { multiplier: 8 } }).quote_source.kind, 'scaled_unit');
});

test('the full pool-list read stops at 50 pages', async () => {
  const http = synthetic((_path, params) => {
    if (http.calls > 60) throw new Error('too many pages');
    return { data: Array.from({ length: 20 }, (_, i) => ({ id: `solana_P${params.page}x${i}`, attributes: { address: `P${params.page}x${i}`, reserve_in_usd: '1' } })) };
  });
  const result = await pools(http, 'Mint1111111111111111111111111111111111111111', 'v2', true);
  assert.equal(result.pages, 50);
  assert.equal(result.complete, false);
});

test('pool units report only pools with event trades', () => {
  const m = 'Mint1111111111111111111111111111111111111111';
  const row = (id: string, pool: string, price: number) => ({ id, attributes: { to_token_address: m, from_token_address: 'So11111111111111111111111111111111111111112',
    to_token_amount: '1', from_token_amount: '1', price_to_in_usd: String(price), pool_address: pool } });
  const out = resolvePoolUnits([row('a', 'P1', 800), row('b', 'P2', 100)], m, 8, [{ address: 'P3', price_usd: 1300 }], 100);
  assert.deepEqual(out.pool_units.map(u => [u.pool, u.unit]), [['P1', 'raw'], ['P2', 'UI']]);
  assert.deepEqual(out.unit_unresolved, []);
});

test('nearest trades for a time of now never ask for a range that ends in the future', async () => {
  const { trades_near } = await import('../src/tools/market.ts');
  const asked: any[] = [];
  const http: any = { calls: 0, evidence: new Map(), cg: async (_path: string, params: any) => { asked.push(params); return { data: [], meta: { next_cursor: null } }; } };
  const now = new Date().toISOString();
  await trades_near(http, 'UnlistedMint', now, undefined, 60);
  assert.ok(Date.parse(asked[0].to + 'Z') <= Date.now());
  await trades_near(http, 'UnlistedMint', '2026-06-01T12:00:00Z', undefined, 60);
  assert.equal(asked[1].to, '2026-06-01T12:02');
});
