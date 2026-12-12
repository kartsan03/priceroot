import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { FixtureClient, FixtureMiss } from '../src/fixtures.ts';
import { cgUrl, HttpClient, HttpError } from '../src/http.ts';
import type { DataClient, Query } from '../src/http.ts';
import { pools } from '../src/tools/market.ts';
import { missingPools } from '../src/causes.ts';
import { TOKEN_2022, WSOL, USDC, USDT, mintMultiplier, scaled_amount_check, counter_leg } from '../src/tools/forensics.ts';
import { quoteVerdict } from '../src/tools/recovery.ts';
import { createDataTools } from '../src/tools/index.ts';
import { resolveTier } from '../src/tiers.ts';
import { parseInput } from '../src/parse.ts';
import { ask } from '../src/ask.ts';
import { createMcpHandler } from '../src/mcp.ts';
import { createHandler } from '../api/ask.ts';
import { exportTraces, teacherTrace } from '../src/export_traces.ts';
import { run } from '../src/run.ts';
import { evaluate } from '../src/eval.ts';
import { fakeModel, reply } from './fake-model.ts';
import { event, extraction, recorded, temp, time, trade, wallet, json, env, recording } from './helpers.ts';
import type { Event, Trace } from '../src/types.ts';

const fixtures = recording;
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const mintAccount = (multiplier?: string, next?: string, effective = 0) => ({ result: { value: {
  owner: multiplier ? TOKEN_2022 : SPL, data: { parsed: { type: 'mint', info: { isInitialized: true,
    extensions: multiplier ? [{ extension: 'scaledUiAmountConfig', state: { authority: null, multiplier,
      ...(next === undefined ? {} : { newMultiplier: next, newMultiplierEffectiveTimestamp: effective }) } }] : [] } } } } } });
function client(overrides: { cg?: DataClient['cg']; rpc?: DataClient['rpc']; fixtureMode?: boolean } = {}): DataClient {
  const http: DataClient = { calls: 0, evidence: new Map(), fixtureMode: overrides.fixtureMode,
    async cg(path, params = {}) {
      this.calls++; this.evidence!.set(cgUrl(path, params), { url: cgUrl(path, params), fetched_at: time });
      if (overrides.cg) return overrides.cg(path, params);
      if (path === '/coins/list') return [];
      if (path.endsWith('/info')) return { data: { attributes: { symbol: 'DROP' } } };
      if (path.endsWith('/pools')) return { data: [{ id: 'solana_Pool', attributes: { address: 'Pool', pool_created_at: '2026-05-01T00:00:00Z' } }] };
      if (path.endsWith('/trades/range')) return { data: ['a', 'b', 'c'].map(id => trade(id)) };
      if (path.includes('/ohlcv/')) return { data: { attributes: { ohlcv_list: [] } } };
      if (path.includes('/market_chart/range')) return { prices: [[Date.parse(time), 100]] };
      throw new Error('Unscripted evidence request ' + path);
    },
    async rpc(key, method = 'getTransaction') {
      this.evidence!.set(`solana:${method}:jsonParsed:${method === 'getTransaction' ? 'v1:' : ''}${key}`, { url: method, fetched_at: time });
      return overrides.rpc ? overrides.rpc(key, method) : method === 'getAccountInfo' ? mintAccount() : { result: null };
    } };
  return http;
}
function transaction(mint = event.mint, at = Date.parse(time) / 1000, program = SPL) {
  return { result: { blockTime: at, meta: { err: null, fee: 5000,
    preBalances: [3e9, 0], postBalances: [1e9 - 5000, 0], preTokenBalances: [],
    postTokenBalances: [{ accountIndex: 1, mint, owner: wallet, programId: program, uiTokenAmount: { amount: '10000000', decimals: 6 } }] },
    transaction: { message: { accountKeys: [{ pubkey: wallet, signer: true }, { pubkey: 'TokenAccount', signer: false }], instructions: [] } } } };
}
const txSummary = (changes: any[]) => ({ status: 'confirmed', wallet_signed: true, category: 'swap',
  block_time: Date.parse(time) / 1000, wallet_token_changes: changes, token_programs: {}, evidence: [] });
const scaleOne = async () => ({ status: 'ok', multiplier: 1, evidence: [] });

test('v2 reads the dropped.json pool on page 3 and never labels it missing', async () => {
  const http = new FixtureClient(fixtures), mint = '4B8CdHPZ8ng1CtMP2Jk2W8wGAwJ5nJnap1deVsz2pump', pool = '3vvMewXuHFrwRYKhL1mdBzi9FQ4KEVy5zdV54VaZHxrK';
  const v1 = await pools(http, mint, 'v1'), v2 = await pools(http, mint, 'v2');
  assert.equal(v1.pools.length, 20); assert.equal(v2.pools.length, 56); assert.equal(v2.pages, 3); assert.equal(v2.complete, true);
  assert.deepEqual(missingPools(v1.pools, [{ id: 'fill', attributes: { pool_address: pool } }]), [pool]);
  assert.deepEqual(missingPools(v2.pools, [{ id: 'fill', attributes: { pool_address: pool } }]), []);
  assert.ok([...http.requestedKeys].some(k => k.endsWith('/pools?page=3')));
});
test('v2 ten full pool pages attach pool_list_incomplete instead of pool_not_in_index', async () => {
  let pageCalls = 0; const http = client(), original = http.cg.bind(http);
  http.cg = async (path, params) => path.endsWith('/pools') ? (pageCalls++, { data: Array.from({ length: 20 }, (_, i) => ({ id: `${pageCalls}-${i}`, attributes: { address: `${pageCalls}-${i}` } })) }) : original(path, params);
  const e = { ...event, kind: 'swap' as const, counterparty: 'NotSeen', tx_hash: '' }, tools = createDataTools(http, wallet, e, extraction(), []);
  const tier = await resolveTier(e, [], tools);
  assert.equal(pageCalls, 10); assert.ok(tier.context.includes('pool_list_incomplete')); assert.ok(!tier.context.includes('pool_not_in_index'));
});
test('signed native SOL counter leg subtracts fee, prices before coverage and inside launch windows', async () => {
  for (const at of ['2026-04-01T12:00:00Z', '2026-05-01T00:00:20Z']) {
    const e = { ...event, time: at }, raw = transaction(e.mint, Date.parse(at) / 1000);
    const http = client({ rpc: async (_key, method) => method === 'getAccountInfo' ? mintAccount() : raw,
      cg: async (path, params) => {
        assert.equal(path, '/coins/solana/market_chart/range');
        assert.deepEqual(params, { vs_currency: 'usd', from: raw.result.blockTime - 3600, to: raw.result.blockTime + 3600 });
        return { prices: [[Date.parse(at) + 60_000, 99], [Date.parse(at) - 2000, 100]] };
      } });
    const trace: Trace[] = [], tier = await resolveTier(e, [], createDataTools(http, wallet, e, extraction(), trace));
    assert.equal(tier.tier, 'counter_leg'); assert.equal(tier.price_usd, (100 - 2 / 62) / 5); assert.equal(tier.confidence, 0.9);
    assert.equal(tier.details!.point_distance_seconds, 0); assert.deepEqual(tier.details!.interpolation.points.map((p: any) => p.offset_seconds), [-2, 60]); assert.equal(tier.details!.counter_amount, 2);
    assert.ok(tier.evidence.some(e => e.url.includes('/coins/solana/market_chart/range'))); assert.ok(trace.some(t => t.tool === 'counter_leg'));
  }
});
test('counter legs reject airdrops, unsigned/failed transactions, multiple counters and wrong sign', async () => {
  const changes = [{ mint: event.mint, amount: '10' }, { mint: WSOL, amount: '-2' }];
  const base = txSummary(changes);
  for (const tx of [{ ...base, wallet_token_changes: changes.slice(0, 1) }, { ...base, wallet_signed: false }, { ...base, status: 'tx_failed' },
    { ...base, wallet_token_changes: [...changes, { mint: USDC, amount: '-1' }] },
    { ...base, wallet_token_changes: [changes[0], { mint: WSOL, amount: '2' }] }]) {
    assert.equal(await counter_leg(client(), event, [], tx, scaleOne), null);
  }
});
test('counter leg supports listed Solana coins, wSOL and fixture-only stablecoin assumptions', async () => {
  for (const [mint, id] of [[WSOL, 'solana'], [USDC, 'usd-coin'], [USDT, 'tether'], ['Listed', 'listed-coin']]) {
    let called = ''; const http = client({ cg: async path => { called = path; return { prices: [[Date.parse(time), 2]] }; } });
    const coins = [{ id: 'listed-coin', symbol: 'L', name: 'Listed', platforms: { solana: 'Listed' } }];
    const tx = txSummary([{ mint: event.mint, amount: '10' }, { mint, amount: '-5' }]);
    const tier = await counter_leg(http, event, coins, tx, scaleOne);
    assert.equal(tier!.price_usd, 1); assert.equal(called, `/coins/${id}/market_chart/range`);
    if (mint === USDC || mint === USDT) {
      const fixture = await counter_leg(client({ fixtureMode: true, cg: async () => { throw new Error('must not fetch stable history'); } }), event, coins, tx, scaleOne);
      assert.equal(fixture!.price_usd, 0.5); assert.equal(fixture!.details!.stablecoin_assumed_1usd, true); assert.equal(fixture!.confidence, 0.8);
    }
  }
});
test('counter leg rejects missing or stale historical points and applies both UI multipliers once', async () => {
  const tx = txSummary([{ mint: event.mint, amount: '10' }, { mint: 'Listed', amount: '-5' }]);
  const coins = [{ id: 'listed', symbol: 'L', name: 'L', platforms: { solana: 'Listed' } }];
  for (const prices of [[], [[Date.parse(time) + 3601000, 1]], [[Date.parse(time), 0]]]) assert.equal(await counter_leg(client({ cg: async () => ({ prices }) }), event, coins, tx, scaleOne), null);
  const tier = await counter_leg(client(), event, coins, tx, async mint => ({ status: 'ok', multiplier: mint === event.mint ? 10 : 2, evidence: [] }));
  assert.equal(tier!.price_usd, 10); assert.ok(tier!.context.includes('scaled_amount'));
});
const scaled = [
  ['NFLXx', 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL', 59.53],
  ['SNDK', 'SNDKbwMUQvZhnLnxLduradgLHG5KrPuKwpnrkkGRhfH', 98.98],
  ['TQQQx', 'XsjQP3iMAaQ3kQScQKthQpx9ALRbjKAjQtHg6TFomoc', 49.03],
] as const;
for (const [symbol, mint, coinPrice] of scaled) test(`recorded ${symbol}: onchain price per UI unit is within 3% of the coin price`, async () => {
  const http = new FixtureClient(fixtures), scale = await scaled_amount_check(http, mint, '2026-12-04T17:00:00Z', TOKEN_2022);
  // Use the coordinator's verified same-snapshot prices; the raw SNDK response is a different snapshot.
  const snapshots = JSON.parse(await readFile(new URL('./fixtures/scaled.json', import.meta.url), 'utf8'));
  const raw = snapshots.find((r: any) => r.mint === mint).onchain_token_price_usd, price = raw / scale.multiplier!;
  assert.equal(scale.status, 'ok'); assert.ok(Math.abs(price / coinPrice - 1) < 0.03, `${price} vs ${coinPrice}`);
});
test('scaled schedule boundary, malformed extensions and missing mint accounts stay conservative', () => {
  assert.equal(mintMultiplier(mintAccount('2', '10', 100), 99).multiplier, 2);
  assert.equal(mintMultiplier(mintAccount('2', '10', 100), 100).multiplier, 10);
  for (const body of [null, { result: { value: null } }, mintAccount('NaN'), mintAccount('-1'), mintAccount('0')]) assert.equal(mintMultiplier(body, 100).status, 'unknown');
  const malformed = mintAccount('2', '3', 100); (malformed.result.value.data.parsed.info.extensions[0].state as any).newMultiplierEffectiveTimestamp = '100';
  assert.equal(mintMultiplier(malformed, 100).status, 'unknown');
});
test('v2 exact and nearby resolved raw prices divide once; mixed token candles refuse', async () => {
  for (const expected of ['exact_trade', 'nearest_trades', 'candle_range']) {
    const http = client(), original = http.cg.bind(http), e = { ...event, tx_hash: '' };
    http.rpc = async () => mintAccount('10');
    http.cg = async (path, params) => {
      if (path.endsWith('/info')) return { data: { attributes: { symbol: 'DROP', coingecko_coin_id: 'drop' } } };
      if (path.includes('/market_chart/range')) return { prices: [[Date.parse(time), 0.2]] };
      if (path.endsWith('/trades/range')) return { data: expected === 'candle_range' ? [] : ['a', 'b', 'c'].map(id => trade(id)) };
      if (path.includes('/ohlcv/')) return { data: { attributes: { ohlcv_list: [[Date.parse(time) / 1000, 2, 3, 1, 2, 1]] } } };
      return original(path, params);
    };
    const trades = expected === 'exact_trade' ? [trade('own', { tx_hash: '' })] : [];
    const tier = await resolveTier(e, trades, createDataTools(http, wallet, e, extraction(), []));
    if (expected === 'candle_range') { assert.equal(tier.cause, 'scaled_unit_ambiguous'); continue; }
    assert.equal(tier.tier, expected); assert.ok(tier.context.includes('scaled_amount')); assert.match(tier.reason, /multiplier 10.*UI unit/);
    assert.equal(tier.price_usd ?? tier.mid_usd, 0.2);
  }
});
test('jsonParsed mint RPC records and replays getAccountInfo independently from transactions', async t => {
  const dir = await temp(t); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/private');
  const http = new HttpClient({ cacheDir: join(dir, 'cache'), recordDir: join(dir, 'record'), sleep: async () => {}, fetch: async (_url, init) => {
    const body = JSON.parse(String(init?.body)); assert.equal(body.method, 'getAccountInfo');
    assert.deepEqual(body.params, [WSOL, { encoding: 'jsonParsed', commitment: 'confirmed' }]); return json(mintAccount());
  } });
  const data = await http.rpc(WSOL, 'getAccountInfo');
  assert.deepEqual(await new FixtureClient(join(dir, 'record')).rpc(WSOL, 'getAccountInfo'), data);
});
test('typed parsers accept signature, mint+ticker, quotes, generic and Koinly CSVs with reasons for failures', () => {
  const signature = recorded[0].event.tx_hash;
  for (const [text, kind] of [[signature, 'transaction'], [WSOL, 'mint'], [`${WSOL} SOL`, 'mint'], ['BONK at $0.00002 on 2026-06-01T12:00:00Z', 'quote'],
    [`date,currency,amount,tx hash,mint\n2026-06-01 12:00:00,DROP,10,${signature},${WSOL}`, 'csv'],
    [`2026-06-01,SOL,10,${signature},${WSOL}`, 'csv'],
    [`Date,Sent Amount,Sent Currency,Received Amount,Received Currency,TxHash\n2026-06-01,,,10,SOL,${signature}`, 'csv']]) {
    const value = parseInput(text); assert.equal(value.ok, true, text); if (value.ok) assert.equal(value.request.kind, kind);
  }
  for (const text of ['', 'price my bags', 'BONK', 'SOL at $-1', 'SOL at $1 on yesterday', '2026-06-01,SOL,NaN,not-a-signature', 'date,date\nx,y', '"bad,quote']) {
    const value = parseInput(text); assert.equal(value.ok, false, text); if (!value.ok) assert.ok(value.reason.length);
  }
});
test('quote verdict compares UI prices and explains scaling, suspect pools, launch and pre-coverage', () => {
  const base = { tier: 'nearest_trades', result_type: 'point', price_usd: 2, confidence: 1, context: [], evidence: [], evidence_urls: [], reason: 'sourced' } as any;
  assert.equal(quoteVerdict(2.04, base).verdict, 'consistent'); assert.equal(quoteVerdict(2.2, base).verdict, 'inconsistent');
  assert.equal(quoteVerdict(20, { ...base, context: ['scaled_amount'], details: { multiplier: 10 } }).explanation, 'scaled_unit');
  assert.equal(quoteVerdict(20, { ...base, context: ['suspect_pool'] }).explanation, null);
  for (const cause of ['launch_window', 'pre_coverage']) {
    const checked = quoteVerdict(2, { ...base, result_type: 'refusal', price_usd: null, cause });
    assert.equal(checked.verdict, 'could_not_determine'); assert.equal(checked.explanation, null);
  }
});
test('fixed ask refuses ambiguous text with no upstream calls; typed mint quote produces a trace and MCP check_quote', async () => {
  const http = client(); const refused = await ask('price my bags', { http });
  assert.equal(refused.tier.cause, 'ambiguous_input'); assert.equal(http.calls, 0);
  const result = await ask(`${WSOL} at $2 on ${time}`, { http });
  assert.equal(result.quote!.verdict, 'could_not_determine'); // synthetic trades belong to a different mint
  assert.ok(result.trace.some(t => t.tool === 'parse_input')); assert.ok(result.trace.some(t => t.tool === 'check_quote'));
  const handler = createMcpHandler({ client: () => client() });
  const listed = await handler({ jsonrpc: '2.0', id: 1, method: 'tools/list' }); assert.ok(listed.result.tools.some((t: any) => t.name === 'check_quote'));
  const invalid = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_quote', arguments: { mint: WSOL, time, price_usd: -1 } } }); assert.equal(invalid.error.code, -32602);
});
test('model triage can resolve a unique listed ticker but cannot select an unrelated mint or invent a quote', async () => {
  const http = client(), original = http.cg.bind(http);
  http.cg = async (path, params) => path === '/coins/list' ? [{ id: 'solana', symbol: 'SOL', name: 'Solana', platforms: { solana: WSOL } }] : path === '/onchain/search/pools' ? { data: [] } : original(path, params);
  const model = { complete: async (r: any) => {
    if (r.event_id.startsWith('ask:triage:')) return r.messages.some((m: any) => m.role === 'tool') ? reply('finish', { mint: WSOL }) : reply('resolve_ticker', { query: 'SOL' });
    return reply('finish', { proposed_outcome: { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, band: null, mid_usd: null, cause: 'thin_evidence' }, memo: 'Could not determine: thin_evidence.' });
  } };
  const result = await ask('please investigate SOL', { http, planner: 'llm', model, now: () => Date.parse(time) });
  assert.equal(result.mint, WSOL); assert.equal(result.rows.length, 1); assert.ok(result.trace.some(t => t.tool === 'resolve_ticker'));
  const refused = await ask('please investigate SOL', { http, planner: 'llm', model: { complete: async () => reply('finish', { mint: USDC }) } });
  assert.equal(refused.tier.cause, 'ambiguous_input');
});
test('model skip checks produces the same v2 result and exports guard verdict and verifier-added checks', async t => {
  const sample = recorded[0], setup = async () => {
    const http = new FixtureClient(fixtures), coins = await http.cg('/coins/list', { include_platform: true });
    return { http, extraction: extraction({ events: [sample.event], coins, trades: sample.wallet_trades }) };
  };
  const options = { wallet: sample.wallet, from: '2026-11-04', to: '2026-12-04' }, fixed = await run(options, await setup());
  const llm = await run(options, { ...await setup(), planner: 'llm', model: fakeModel('skip') });
  assert.deepEqual(llm.rows[0].tier, fixed.rows[0].tier); assert.ok(llm.rows[0].model!.validator_added_checks.includes('scaled_amount_check'));
  const dir = await temp(t); await mkdir(join(dir, 'runs'));
  await writeFile(join(dir, 'runs', 'fixed.json'), JSON.stringify(fixed)); await writeFile(join(dir, 'runs', 'llm.json'), JSON.stringify(llm));
  const out = join(dir, 'traces.jsonl'), exported = await exportTraces([join(dir, 'runs')], out);
  assert.equal(exported.investigations, 2);
  const traces = (await readFile(out, 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  for (const trace of traces) {
    assert.equal(trace.mint, sample.event.mint); assert.equal(trace.wallet, sample.wallet);
    assert.equal(trace.messages[0].role, 'system'); assert.equal(trace.messages.at(-1).tool_calls[0].function.name, 'finish');
    assert.ok(trace.memo_guard); assert.deepEqual(trace.final_result.tier, fixed.rows[0].tier);
    if (trace.planner === 'fixed') assert.equal(trace.messages.filter((m: any) => m.role === 'tool').length, fixed.rows[0].trace.filter(t => t.tool !== 'planner').length);
    else assert.ok(trace.verifier_added_checks.includes('scaled_amount_check'));
  }
});
test('held-out v2 never executes counter_leg even when model requests it', async () => {
  const r = recorded.find((r: any) => r.event.symbol === 'BTC'), http = client(), original = http.cg.bind(http);
  http.cg = async (path, params) => {
    if (path.includes('/trades/range')) return { data: [] };
    return original(path, params);
  };
  http.rpc = async (_key, method) => { if (method === 'getAccountInfo') return mintAccount(); throw new Error('No heldout transaction'); };
  const truth = trade('truth', { block_timestamp: time, tx_hash: r.event.tx_hash, from_token_address: WSOL, to_token_address: r.event.mint });
  const result = await evaluate(extraction({ trades: [truth] }), http, wallet, 30, { planner: 'llm', model: { complete: async req =>
    req.messages.some(m => m.role === 'tool') ? reply('finish', { proposed_outcome: { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, band: null, mid_usd: null, cause: 'thin_evidence' }, memo: 'Could not determine: thin_evidence.' }) : reply('counter_leg', {}) } });
  assert.ok(result.estimate_excludes.includes('counter_leg')); assert.equal(result.results[0].tier.price_usd, null);
  assert.ok(!result.results[0].trace.some((t: any) => t.tool === 'counter_leg'));
});
test('ask API follows BYOK, rejects invalid input, and never enables a server model key', async t => {
  env(t, 'OPENAI_API_KEY', 'server-must-not-be-used'); let planner: any;
  const handler = createHandler(async (_text, deps) => { planner = deps.planner; return { ok: true } as any; });
  const call = async (body: any, headers: any = {}) => {
    const req = Object.assign(Readable.from([]), { method: 'POST', body, headers }); let status = 0, output = '';
    const res: any = { writeHead(n: number) { status = n; return this; }, end(text = '') { output += text; } };
    await handler(req as any, res); return { status, body: JSON.parse(output) };
  };
  assert.equal((await call({ text: 'hello' })).status, 200); assert.equal(planner, 'fixed');
  assert.equal((await call({ text: 'hello', planner: 'llm' })).status, 400);
  assert.equal((await call({ text: 'hello' }, { 'x-openai-key': 'byok' })).status, 400);
  assert.equal((await call({ text: '' })).status, 400);
});

test('method v1 is identical to main on every recorded investigation and held-out decision (115 rows with the full recording)', async () => {
  const baseline = JSON.parse(await readFile(new URL('./fixtures/v1-decisions.json', import.meta.url), 'utf8'));
  const covered = JSON.parse(await readFile(join(fixtures, 'summary.json'), 'utf8')).wallets, wallets = Object.keys(baseline.wallets).filter(w => w in covered);
  const full = wallets.length === Object.keys(baseline.wallets).length;
  const { extractEvents } = await import('../src/events.ts'); let rows = 0;
  const signature = (row: any) => Object.fromEntries([...['tier', 'result_type', 'price_usd', 'band', 'mid_usd', 'cause', 'context', 'confidence'].map(k => [k, row.tier[k] ?? null]),
    ['category', row.decision?.category ?? null], ['escalate', row.decision?.escalate ?? null]]);
  for (const [wallet, expected] of Object.entries(baseline.wallets).filter(([w]) => wallets.includes(w)) as any) {
    const http = new FixtureClient(fixtures), ext = await extractEvents(http, wallet, baseline.window.from, baseline.window.to);
    const result = await run({ wallet, ...baseline.window, maxEvents: 40, method: 'v1' }, { http, extraction: ext });
    const heldout = await evaluate(ext, http, wallet, 30, { method: 'v1' });
    for (const [actual, frozen] of [[result.rows, expected.run], [heldout.results, expected.eval]] as any) {
      assert.equal(actual.length, frozen.length);
      const byId = new Map(actual.map((r: any) => [r.event.id, r]));
      for (const row of frozen) { assert.deepEqual(signature(byId.get(row.event_id)), row.signature); rows++; }
    }
  }
  assert.equal(rows, full ? 115 : 40);
});
test('real pool-search fixtures expose candidates with symbol lookalike flags and inactive lookup is traced', async () => {
  const http = new FixtureClient(fixtures), coins = await http.cg('/coins/list', { include_platform: true }), trace: Trace[] = [];
  const tools = createDataTools(http, wallet, { ...event, symbol: 'BONK' }, extraction({ coins }), trace);
  const result = await tools.resolve_ticker('BONK'); assert.ok(result.candidates.length > 0);
  assert.ok(result.candidates.every((c: any) => typeof c.lookalike === 'boolean' && Array.isArray(c.lookalike_of)));
  const inactive = await tools.inactive_coin_lookup('SPCX'); assert.ok(Array.isArray(inactive.candidates));
  assert.deepEqual(trace.map(t => t.tool), ['resolve_ticker', 'inactive_coin_lookup']);
});
test('model can pivot after token-info 404 and pre-May empty candles; verifier owns the final number', async () => {
  const { investigate } = await import('../src/loop.ts');
  const http = client(), original = http.cg.bind(http), e = { ...event, tx_hash: '' }, trace: Trace[] = [];
  const { HttpError } = await import('../src/http.ts');
  http.cg = async (path, params) => path.endsWith('/info') ? Promise.reject(new HttpError(404)) :
    path === '/onchain/search/pools' ? { data: [] } : original(path, params);
  const tools = createDataTools(http, wallet, e, extraction(), trace);
  const sequence = ['check_coverage_and_index', 'inactive_coin_lookup', 'resolve_ticker', 'finish'];
  const model = { complete: async (req: any) => {
    const name = sequence[req.messages.filter((m: any) => m.role === 'assistant').length];
    return reply(name, name === 'finish' ? { proposed_outcome: { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, band: null, mid_usd: null, cause: 'not_indexed' }, memo: 'Could not determine: not_indexed.' } : name.endsWith('lookup') || name === 'resolve_ticker' ? { query: 'DROP' } : {});
  } };
  const resolved = await investigate(e, [], tools, trace, model, { event_id: 'pivot404', classification: { category: 'unknown' } });
  assert.equal(resolved.tier.cause, 'not_indexed'); assert.ok(trace.some(t => t.tool === 'inactive_coin_lookup')); assert.ok(trace.some(t => t.tool === 'resolve_ticker'));
  const pre = { ...event, time: '2026-04-01T12:00:00Z' }, raw = transaction(pre.mint, Date.parse(pre.time) / 1000), preTrace: Trace[] = [];
  const preHttp = client({ rpc: async (_key, method) => method === 'getAccountInfo' ? mintAccount() : raw,
    cg: async path => path.includes('/market_chart/range') ? { prices: [[Date.parse(pre.time), 100]] } : { data: { attributes: { ohlcv_list: [] } } } });
  const preTools = createDataTools(preHttp, wallet, pre, extraction(), preTrace);
  const preModel = { complete: async (req: any) => {
    const turn = req.messages.filter((m: any) => m.role === 'assistant').length;
    return turn === 0 ? reply('fetch_candles', {}) : turn === 1 ? reply('counter_leg', {}) : reply('finish', {
      proposed_outcome: { tier: 'counter_leg', result_type: 'point', price_usd: 999, band: null, mid_usd: null, cause: null }, memo: 'Priced at $999 via counter_leg.' });
  } };
  const recovered = await investigate(pre, [], preTools, preTrace, preModel, { event_id: 'pivotpre' });
  assert.equal(recovered.tier.price_usd, 20); assert.equal(recovered.tier.tier, 'counter_leg'); assert.equal(recovered.model.memo_replaced, true); assert.equal(recovered.model.agreement, false);
});
test('ask CLI handles ambiguity offline and trace export CLI includes refusals', async t => {
  const dir = await temp(t), runs = join(dir, 'ask');
  const cli = spawnSync(process.execPath, ['src/cli.ts', '--ask', 'price my bags', '--planner', 'fixed', '--out', runs], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr); assert.equal(JSON.parse(await readFile(join(runs, 'ask.json'), 'utf8')).tier.cause, 'ambiguous_input');
  const exported = spawnSync(process.execPath, ['src/export_traces.ts', '--runs', runs, '--out', join(dir, 'traces.jsonl')], { encoding: 'utf8' });
  assert.equal(exported.status, 0, exported.stderr); assert.equal((await readFile(join(dir, 'traces.jsonl'), 'utf8')).trim().split('\n').length, 1);
  const trace = JSON.parse((await readFile(join(dir, 'traces.jsonl'), 'utf8')).trim()); assert.equal(trace.final_result.tier.cause, 'ambiguous_input');
});

test('quote checks explain stale candle evidence and 3% boundaries are inclusive', async () => {
  const http = client(), original = http.cg.bind(http), e = { ...event, tx_hash: '' };
  http.cg = async (path, params) => path.includes('/ohlcv/') ? { data: { attributes: { ohlcv_list: [[Date.parse(time) / 1000 - 7200, 2, 3, 1, 2, 1]] } } } :
    path.endsWith('/trades/range') ? { data: [] } : original(path, params);
  const tier = await resolveTier(e, [], createDataTools(http, wallet, e, extraction(), []));
  assert.equal(quoteVerdict(2, tier).explanation, null); // Two hours is insufficient, and refusals never have an explanation.
  assert.equal(quoteVerdict(2.06, { ...tier, tier: 'nearest_trades', result_type: 'point', price_usd: 2 }).verdict, 'consistent');
});
test('trace export reads wallet ids from normal fixture-run output and reconstructs older model exchanges', async t => {
  const { writeOutputs } = await import('../src/outputs.ts');
  const dir = await temp(t), sample = recorded[0], http = new FixtureClient(fixtures), coins = await http.cg('/coins/list', { include_platform: true });
  const result = await run({ wallet: sample.wallet, from: '2026-11-04', to: '2026-12-04' }, {
    http, extraction: extraction({ events: [sample.event], coins, trades: sample.wallet_trades }), planner: 'llm', model: fakeModel('shuffle') });
  await writeOutputs(join(dir, 'run'), result);
  const out = join(dir, 'traces.jsonl'); assert.equal((await exportTraces([join(dir, 'run')], out)).investigations, 1);
  const trace = JSON.parse((await readFile(out, 'utf8')).trim()); assert.equal(trace.wallet, sample.wallet);
  const legacy = structuredClone(result.rows[0]); delete legacy.model!.messages;
  const reconstructed = teacherTrace(legacy, sample.wallet);
  assert.deepEqual(reconstructed.messages, result.rows[0].model!.messages);
});
test('exact own trade retains priority over counter leg and UI conversion is reflected in the model summaries', async () => {
  const http = client(), original = http.rpc.bind(http), cg = http.cg.bind(http);
  http.cg = async (path, params) => path.endsWith('/info') ? { data: { attributes: { coingecko_coin_id: 'drop' } } } : path.includes('/market_chart/range') ? { prices: [[Date.parse(time), 0.2]] } : cg(path, params);
  http.rpc = async (key, method) => method === 'getAccountInfo' ? mintAccount('10') : original(key, method);
  const trace: Trace[] = [], e = { ...event, tx_hash: '' }, tools = createDataTools(http, wallet, e, extraction(), trace);
  tools.counter_leg = async () => { throw new Error('Exact trade must take priority'); };
  const tier = await resolveTier(e, [trade('own', { tx_hash: '' })], tools); assert.equal(tier.price_usd, 0.2);
  const { investigate } = await import('../src/loop.ts'); let summary: any;
  const model = { complete: async (req: any) => {
    const result = req.messages.find((m: any) => m.role === 'tool');
    if (!result) return reply('fetch_trades', { window_seconds: 60 });
    summary = JSON.parse(result.content);
    return reply('finish', { proposed_outcome: { tier: 'exact_trade', result_type: 'point', price_usd: 0.2, band: null, mid_usd: null, cause: null }, memo: 'Priced at $0.2 via exact_trade.' });
  } };
  const result = await investigate(e, [trade('own', { tx_hash: '' })], tools, trace, model, { event_id: 'scale-summary', classification: { category: 'unknown' } });
  assert.equal(summary.median_usd, 0.2); assert.equal(summary.multiplier, 10); assert.equal(result.tier.price_usd, 0.2); assert.match(result.memo, /divided by multiplier/);
});
test('the raw SNDK recording conflicts with the coordinator verified snapshot and stays visible', async () => {
  const mint = scaled[1][1], http = new FixtureClient(fixtures), raw = await http.cg('/onchain/simple/networks/solana/token_price/' + mint);
  const coin = await http.cg('/coins/solana/contract/' + mint), scale = await scaled_amount_check(http, mint, '2026-12-04T17:00:00Z', TOKEN_2022);
  const onchain = Number(raw.data.attributes.token_prices[mint]), coinPrice = coin.market_data.current_price.usd;
  assert.ok(Math.abs(onchain / coinPrice - 1) < 0.03); assert.ok(Math.abs(onchain / scale.multiplier! / coinPrice - 1) > 0.8);
});

test('v2 evaluation takes own-fill truth from the counter leg only after sealing the estimate', async () => {
  const http = client(), truth = trade('own-fill', { from_token_address: WSOL, price_to_in_usd: 999 });
  http.rpc = async (_key, method) => method === 'getAccountInfo' ? mintAccount() : transaction();
  const original = http.cg.bind(http);
  http.cg = async (path, params) => path.endsWith('/trades/range') ? { data: ['a', 'b', 'c'].map(id => trade(id, { block_timestamp: new Date(Date.parse(time) + 5000).toISOString() })) } : original(path, params);
  const result = await evaluate(extraction({ trades: [truth] }), http, wallet, 30, { method: 'v2' });
  const row = result.results[0]; assert.equal(row.tier.tier, 'nearest_trades'); assert.equal(row.tier.price_usd, 2);
  assert.equal(row.own_fill, 20); assert.equal(row.coingecko_own_fill_proxy, 999); assert.equal(row.own_fill_truth_source, 'counter_leg');
  assert.equal(row.own_fill_error_percent, 90); assert.ok(!row.trace.some((t: any) => t.tool === 'counter_leg'));
});
test('teacher export includes triage tool calls and finishes with a deterministic result after triage refusal', () => {
  const raw = reply('resolve_ticker', { query: 'SOL' }).message;
  const row = { input: 'SOL please', tier: { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, cause: 'ambiguous_input', context: [] },
    messages: [{ role: 'system', content: 'triage' }, { role: 'user', content: 'SOL please' }, raw, { role: 'tool', tool_call_id: 'choice', content: '{"candidates":[]}' }], trace: [] };
  const exported = teacherTrace(row, null); assert.equal(exported.planner, 'llm'); assert.ok(exported.messages.some((m: any) => m.tool_calls?.[0].function.name === 'resolve_ticker'));
  assert.equal(exported.messages.at(-1)!.tool_calls![0].function.name, 'finish');
});

test('a pasted signature whose only token is a listed coin picks that token instead of refusing', async () => {
  const signer = '9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL', listed = '71vDdeajwpXGnj98kBvDZmVuuAYSPYiPbdeU5xGfbrrr';
  const balance = (amount: string) => ({ accountIndex: 1, mint: listed, owner: signer, programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', uiTokenAmount: { amount, decimals: 6 } });
  const tx = { result: { blockTime: 1777488919, slot: 1, meta: { err: null, fee: 5000, preBalances: [10_000_000_000, 2_039_280], postBalances: [3_479_995_000, 2_039_280],
    preTokenBalances: [balance('0')], postTokenBalances: [balance('9084285397578')], innerInstructions: [] },
    transaction: { message: { header: { numRequiredSignatures: 1 }, instructions: [], accountKeys: [{ pubkey: signer, signer: true }, { pubkey: 'TokenAccount1111111111111111111111111111111', signer: false }] } } } };
  const http: any = { fixtureMode: false, calls: 0, evidence: new Map(),
    async rpc() { this.calls++; return tx; },
    async cg(path: string) { this.calls++; if (path === '/coins/list') return [{ id: 'listed-coin', symbol: 'lst', name: 'Listed', platforms: { solana: listed } }]; throw new HttpError(404); } };
  const result: any = await ask('3SoP4d2sx7xTnRGebyPm4yGoS2y5m6U3Ak6p5832gcaKRWHCgEipRsvybTR4MGqZ5C665fg7SKcJmE16jqeHfEYP', { planner: 'fixed', http });
  assert.equal(result.mint, listed);
  assert.doesNotMatch(result.tier.reason, /multiple possible event tokens/);
});

test('a launch transaction co-signed by the new mint keypair picks the other signer as the wallet', async () => {
  const signer = '9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL', mint = '71vDdeajwpXGnj98kBvDZmVuuAYSPYiPbdeU5xGfbrrr';
  const balance = (amount: string) => ({ accountIndex: 2, mint, owner: signer, programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', uiTokenAmount: { amount, decimals: 6 } });
  const tx = { result: { blockTime: 1777488919, slot: 1, meta: { err: null, fee: 5000, preBalances: [10_000_000_000, 0, 2_039_280], postBalances: [3_479_995_000, 1_461_600, 2_039_280],
    preTokenBalances: [balance('0')], postTokenBalances: [balance('9084285397578')], innerInstructions: [] },
    transaction: { message: { header: { numRequiredSignatures: 2 }, instructions: [], accountKeys: [{ pubkey: signer, signer: true }, { pubkey: mint, signer: true },
      { pubkey: 'TokenAccount1111111111111111111111111111111', signer: false }] } } } };
  const http: any = { fixtureMode: false, calls: 0, evidence: new Map(),
    async rpc() { this.calls++; return tx; },
    async cg(path: string) { this.calls++; if (path === '/coins/list') return []; throw new HttpError(404); } };
  const result: any = await ask('3SoP4d2sx7xTnRGebyPm4yGoS2y5m6U3Ak6p5832gcaKRWHCgEipRsvybTR4MGqZ5C665fg7SKcJmE16jqeHfEYP', { planner: 'fixed', http });
  assert.equal(result.wallet, signer);
  assert.doesNotMatch(result.tier.reason, /one identifiable signing wallet/);
});
