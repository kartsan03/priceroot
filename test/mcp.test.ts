import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createMcpHandler as versionedMcpHandler, defensiblePrice as versionedDefensiblePrice, dispatch, handleJson, proofTool, serveStdio } from '../src/mcp.ts';
import { createHandler, MAX_BODY } from '../api/mcp.ts';
import { createRecoverer, recordedCases } from '../api/recover.ts';
import { recoverySha256 } from '../src/recover.ts';
import { MEMO_PROGRAM } from '../web/seal.js';
import { liveClient, liveInputs } from './live-helpers.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { run as versionedRun } from '../src/run.ts';
import { env, extraction, fixtureDir, recorded } from './helpers.ts';

const sample = recorded.find((r: any) => r.event.symbol === 'BTC');
const args = { mint: sample.event.mint, time: sample.event.time };
const client = () => new FixtureClient(fixtureDir);
const call = (id: number, arguments_ = args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'defensible_price', arguments: arguments_ } });

test('MCP stdio exchanges initialize, notifications, list and fixture-backed price using NDJSON', async () => {
  const requests = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, call(3)];
  let stdout = '';
  const output = new Writable({ write(chunk, _encoding, done) { stdout += chunk.toString(); done(); } });
  await serveStdio({ client, method: 'v1' }, Readable.from([requests.map(r => JSON.stringify(r)).join('\n') + '\n']), output);
  const replies = stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3]);
  assert.deepEqual(replies[0].result.capabilities, { tools: { listChanged: false } });
  assert.equal(replies[0].result.protocolVersion, '2024-11-05'); assert.equal(replies[0].result.serverInfo.name, 'priceroot');
  assert.equal(replies[1].result.tools[0].name, 'defensible_price');
  const price = JSON.parse(replies[2].result.content[0].text);
  assert.equal(price.tier, 'nearest_trades'); assert.equal(price.result_type, 'point');
  assert.equal(price.narration, price.reason); assert.ok(price.evidence.every((e: any) => e.url && e.fetched_at));
  assert.ok(price.evidence_urls.every((u: string) => !u.endsWith('/tx/')));
});
test('MCP price uses the pipeline tier and reports range/refusal with causes and evidence', async () => {
  const source = client(), coins = await source.cg('/coins/list', { include_platform: true });
  const pipeline = await run({ wallet: sample.wallet, from: '2026-11-04', to: '2026-12-04' }, {
    http: source, extraction: extraction({ events: [sample.event], coins }),
  });
  const result = await defensiblePrice(args, { client });
  for (const key of ['tier', 'price_usd', 'result_type', 'cause', 'reason']) assert.deepEqual(result[key], pipeline.rows[0].tier[key]);
  assert.equal((await defensiblePrice({ ...args, time: args.time.replace('Z', '+00:00') }, { client })).price_usd, result.price_usd);
  const notIndexed = recorded.find((r: any) => r.expected_cause === 'not_indexed');
  const refusal = await defensiblePrice({ mint: notIndexed.event.mint, time: notIndexed.event.time }, { client });
  assert.equal(refusal.result_type, 'refusal'); assert.equal(refusal.cause, 'not_indexed');
  const candle = recorded.find((r: any) => r.event.symbol === '$CRUSTY');
  const range = await defensiblePrice({ mint: candle.event.mint, time: candle.event.time }, { client: () => {
    const http = client(), cg = http.cg.bind(http);
    http.cg = (path, params, ttl) => path.endsWith('/trades/range') ? Promise.resolve({ data: [] }) : cg(path, params, ttl);
    return http;
  } });
  assert.equal(range.tier, 'candle_range'); assert.equal(range.price_usd, null); assert.equal(range.band.length, 2);
});
test('MCP now resolves UTC time, per-call cap resets, and input errors make zero upstream calls', async t => {
  env(t, 'COINGECKO_CALL_CAP', '2');
  let calls = 0;
  const capped = () => { const http = client(), cg = http.cg.bind(http); http.cg = (...args) => { calls++; return cg(...args); }; return http; };
  for (let i = 0; i < 2; i++) {
    const result = await defensiblePrice({ ...args, time: 'now' }, { client: capped, now: () => Date.parse(args.time) });
    assert.equal(result.time, new Date(args.time).toISOString());
    assert.equal(result.cause, 'evidence_unavailable'); assert.match(result.reason, /call cap/);
  }
  assert.equal(calls, 4);
  const handler = createMcpHandler({ client: () => { throw new Error('must not create a client'); } });
  for (const invalid of [{ ...args, mint: 'bad' }, { ...args, time: '2026-02-30T00:00:00Z' }, { ...args, time: '2026-11-04' }, { ...args, extra: true }]) {
    assert.equal((await handler(call(1, invalid))).error.code, -32602);
  }
});
test('MCP JSON-RPC errors are well formed and notifications never reply', async () => {
  const handler = createMcpHandler({ client });
  assert.equal((await handleJson('{', handler)).error.code, -32700);
  for (const message of [[], null, {}, { jsonrpc: '2.0', method: 'tools/list', id: {} }]) assert.equal((await handler(message)).error.code, -32600);
  assert.equal((await handler({ jsonrpc: '2.0', id: 5, method: 'unknown' })).error.code, -32601);
  assert.equal(await handler({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
});
test('MCP HTTP POST returns the same fixture result as stdio handler, with notification and parse handling', async () => {
  const handler = createHandler(createMcpHandler({ client }));
  const response = () => ({ status: 0, text: '', headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; },
    writeHead(status: number, headers = {}) { this.status = status; this.headers = { ...this.headers, ...headers }; return this; },
    end(text = '') { this.text += text; return this; } });
  const request = (body: string, method = 'POST') => Object.assign(Readable.from([body]), { method }) as IncomingMessage;
  const res = response(); await handler(request(JSON.stringify(call(1))), res as unknown as ServerResponse);
  assert.equal(res.status, 200); assert.equal(JSON.parse(JSON.parse(res.text).result.content[0].text).tier, 'nearest_trades');
  const notification = response(); await handler(request(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })), notification as unknown as ServerResponse);
  assert.equal(notification.status, 202); assert.equal(notification.text, '');
  const bad = response(); await handler(request('{'), bad as unknown as ServerResponse); assert.equal(JSON.parse(bad.text).error.code, -32700);
  const get = response(); await handler(request('', 'GET'), get as unknown as ServerResponse); assert.equal(get.status, 405);
  assert.equal(get.headers.Allow, 'POST, OPTIONS, DELETE');
});
test('MCP now uses only past trades and preserves the pre-coverage refusal before any fetch', async () => {
  const at = Date.parse(args.time), requested = client();
  const { trade } = await import('./helpers.ts');
  const cg = requested.cg.bind(requested);
  requested.cg = async (path, params, ttl) => path.endsWith('/trades/range') ? { data: [-5, -4, -3, 1, 2, 3].map(offset => trade(String(offset), {
    to_token_address: args.mint, block_timestamp: new Date(at + offset * 1000).toISOString(), price_to_in_usd: offset < 0 ? 2 : 20,
  })) } : cg(path, params, ttl);
  const past = await defensiblePrice({ ...args, time: 'now' }, { client: () => requested, now: () => at });
  assert.equal(past.tier, 'nearest_trades'); assert.equal(past.price_usd, 2); assert.equal(past.details.count, 3);
  const pre = await defensiblePrice({ ...args, time: '2026-04-30T23:59:59Z' }, { client: () => ({ calls: 0,
    cg: async () => { throw new Error('must never fetch'); }, rpc: async () => { throw new Error('must never fetch'); } }) });
  assert.equal(pre.cause, 'pre_coverage');
});

function run(options: Parameters<typeof versionedRun>[0], deps?: Parameters<typeof versionedRun>[1]) { return versionedRun({ ...options, method: 'v1' }, deps); }

function createMcpHandler(deps: Parameters<typeof versionedMcpHandler>[0] = {}) { return versionedMcpHandler({ ...deps, method: 'v1' }); }
function defensiblePrice(args: unknown, deps: Parameters<typeof versionedDefensiblePrice>[1] = {}) { return versionedDefensiblePrice(args, { ...deps, method: 'v1' }); }

// Hosted Streamable HTTP endpoint and the two signature/proof tools.
const http = (handler: ReturnType<typeof createHandler>) => async (body: unknown, method = 'POST', headers: Record<string, string> = {}) => {
  const res = { status: 0, text: '', headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    writeHead(status: number, h: Record<string, string> = {}) { this.status = status; for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v; return this; },
    end(text = '') { this.text += text; return this; } };
  const req = Object.assign(Readable.from([typeof body === 'string' ? body : JSON.stringify(body)]), { method, headers, socket: { remoteAddress: '127.0.0.1' } });
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  return { status: res.status, headers: res.headers, body: res.text ? JSON.parse(res.text) : null };
};
const rpc = (id: number, method: string, params?: unknown) => ({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
const tool = (id: number, name: string, args: unknown) => rpc(id, 'tools/call', { name, arguments: args });
const text = (reply: any) => JSON.parse(reply.result.content[0].text);
const KET = liveInputs.ket_premay;
const fixedNow = () => Date.parse('2026-12-08T12:00:00Z');
const liveRecover = () => createRecoverer({ client: () => liveClient('ket_premay'), live: () => true, now: fixedNow });

test('MCP initialize negotiates 2025-03-26 and newer, falls back for unknown versions, answers ping and lists four read-only tools', async () => {
  const handler = createMcpHandler({ client });
  for (const [asked, expected] of [['2025-11-25', '2025-11-25'], ['2025-03-26', '2025-03-26'], ['2025-06-18', '2025-06-18'], ['2024-11-05', '2024-11-05'], ['1999-01-01', '2025-03-26'], [undefined, '2025-03-26']]) {
    const reply = await handler(rpc(1, 'initialize', { protocolVersion: asked, capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    assert.equal(reply.result.protocolVersion, expected, String(asked));
    assert.equal(reply.result.serverInfo.name, 'priceroot');
    assert.match(reply.result.instructions, /recover_swap/);
  }
  assert.deepEqual(await handler(rpc(2, 'ping')), { jsonrpc: '2.0', id: 2, result: {} });
  const { tools } = (await handler(rpc(3, 'tools/list'))).result;
  assert.deepEqual(tools.map((t: any) => t.name), ['defensible_price', 'check_quote', 'recover_swap', 'verify_daily_proof']);
  for (const t of tools) { assert.equal(t.inputSchema.type, 'object'); assert.equal(t.annotations.readOnlyHint, true); assert.ok(t.description.length > 40); }
  assert.equal((await handler(tool(4, 'nope', {}))).error.code, -32602);
});

test('MCP batches are answered in order without notifications, and an all-notification batch is accepted with 202', async () => {
  const post = http(createHandler(createMcpHandler({ client })));
  const batch = await post([rpc(1, 'initialize', { protocolVersion: '2025-03-26' }), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc(2, 'ping'), rpc(3, 'tools/list'), { bad: true }]);
  assert.equal(batch.status, 200);
  assert.ok(Array.isArray(batch.body));
  assert.deepEqual(batch.body.map((r: any) => r.id), [1, 2, 3, null]);
  assert.equal(batch.body[0].result.protocolVersion, '2025-03-26');
  assert.equal(batch.body[3].error.code, -32600);
  const quiet = await post([{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }]);
  assert.equal(quiet.status, 202); assert.equal(quiet.body, null);
  assert.equal((await post([])).body.error.code, -32600);
  assert.equal((await post(Array.from({ length: 21 }, (_, i) => rpc(i, 'ping')))).body.error.code, -32600);
  // Batched calls share one CoinGecko budget per HTTP request.
  const budget = { remaining: 0 };
  const capped = await dispatch([call(1)], createMcpHandler({ client }), { budget });
  assert.match(text(capped[0]).reason, /call cap reached/);
  assert.equal(text(capped[0]).result_type, 'refusal');
});

test('MCP HTTP speaks CORS: OPTIONS preflight 204, DELETE 204, GET 405, POST carries the open origin, 64 KB body cap and version header check', async () => {
  const post = http(createHandler(createMcpHandler({ client })));
  const preflight = await post('', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['access-control-allow-origin'], '*');
  assert.equal(preflight.headers['access-control-allow-methods'], 'POST, OPTIONS, DELETE');
  assert.equal(preflight.headers['access-control-allow-headers'], 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version');
  assert.equal((await post('', 'DELETE')).status, 204);
  const get = await post('', 'GET');
  assert.equal(get.status, 405); assert.equal(get.headers.allow, 'POST, OPTIONS, DELETE');
  const ok = await post(rpc(1, 'ping'), 'POST', { 'mcp-protocol-version': '2025-03-26' });
  assert.equal(ok.status, 200); assert.equal(ok.headers['access-control-allow-origin'], '*'); assert.deepEqual(ok.body.result, {});
  assert.equal((await post(rpc(1, 'ping'), 'POST', { 'mcp-protocol-version': '2025-11-25' })).status, 200);
  assert.equal((await post(rpc(1, 'ping'), 'POST', { 'mcp-protocol-version': '1999-01-01' })).status, 400);
  assert.equal(MAX_BODY, 65_536);
  const padded = JSON.stringify({ ...rpc(2, 'ping'), params: { pad: 'x'.repeat(40_000) } });
  assert.equal((await post(padded)).status, 200, '40 KB is under the cap');
  assert.equal((await post('x'.repeat(MAX_BODY + 1))).status, 413);
});

test('MCP recover_swap prices a pasted signature with the recover engine and returns evidence, call count and a Koinly row', async () => {
  const handler = createMcpHandler({ recover: liveRecover() });
  const out = text(await handler(tool(1, 'recover_swap', { signature: `https://solscan.io/tx/${KET}` }), { budget: { remaining: 40 } }));
  assert.equal(out.signature, KET); assert.equal(out.source, 'live'); assert.equal(out.outcome, 'priced');
  assert.ok(Math.abs(out.price_usd - 6.0879570045828335e-5) < 1e-12);
  assert.equal(out.method, 'counter_leg');
  assert.equal(out.time, '2026-04-29T05:55:19.000Z');
  assert.ok(out.evidence_urls.some((u: string) => u.includes('/coins/solana/market_chart/range')));
  assert.ok(out.coingecko_calls > 0);
  assert.equal(out.sha256, recoverySha256((({ sha256: _, ...rest }) => rest)(out.receipt)));
  assert.match(out.koinly_csv.filename, /\.csv$/);
  assert.match(out.koinly_csv.content, /2026-04-29/);
  assert.equal((await handler(tool(2, 'recover_swap', { signature: 'hello' }))).error.code, -32602);
  assert.equal((await handler(tool(3, 'recover_swap', { signature: KET, extra: 1 }))).error.code, -32602);
});

test('MCP recover_swap replays recorded samples without a key, names them on a miss, and keeps the per-address allowance', async () => {
  const handler = createMcpHandler({ recover: createRecoverer({ live: () => false, now: fixedNow }) });
  const recorded = text(await handler(tool(1, 'recover_swap', { signature: KET })));
  assert.equal(recorded.source, 'recorded'); assert.equal(recorded.outcome, 'priced');
  const miss = await handler(tool(2, 'recover_swap', { signature: '5'.repeat(87) + 'x' }));
  assert.equal(miss.result.isError, true);
  assert.ok(text(miss).recorded_signatures.includes(KET));
  const limited = createMcpHandler({ recover: createRecoverer({ live: () => false, now: fixedNow }) });
  const replies = [];
  for (let i = 0; i < 7; i++) replies.push(await limited(tool(i, 'recover_swap', { signature: KET }), { ip: '203.0.113.9' }));
  assert.equal(replies[5].result.isError, false);
  assert.match(text(replies[6]).error, /Too many recoveries/);
});

test('MCP recover_swap falls back to the recorded replay, labelled, when live Solana RPC hangs, errors or is throttled', async () => {
  const hung = () => ({ calls: 0, cg: async () => [], rpc: () => new Promise(() => {}) });
  const throttled = () => ({ calls: 0, cg: async () => [], rpc: async () => { throw new Error('Request retry limit reached (429)'); } });
  for (const [label, client, note] of [['timeout', hung, /did not finish within/], ['429', throttled, /request failed/]] as const) {
    const recover = createRecoverer({ live: () => true, recordedTimeoutMs: 30, client: client as any, now: fixedNow });
    const post = http(createHandler(createMcpHandler({ recover })));
    const started = Date.now();
    const reply = await post(tool(1, 'recover_swap', { signature: KET }));
    assert.ok(Date.now() - started < 5_000, `${label}: bounded, never a 59 s hang`);
    assert.equal(reply.status, 200);
    assert.equal(reply.body.result.isError, false, label);
    const out = text(reply.body);
    assert.equal(out.mode, 'recorded', label); assert.equal(out.source, 'recorded', label);
    assert.match(out.note, note, label); assert.match(out.note, /replayed the verified recorded evidence/, label);
    assert.equal(out.outcome, 'priced'); assert.equal(out.price_usd, 6.0879570045828335e-5);
    assert.equal(out.time, '2026-04-29T05:55:19.000Z');
    assert.ok(out.evidence_urls.length > 0 && out.evidence_urls.every((u: string) => /^https:\/\//.test(u)), label);
    assert.match(out.sha256, /^[0-9a-f]{64}$/);
    assert.equal(out.sha256, recoverySha256((({ sha256: _, ...rest }) => rest)(out.receipt)), `${label}: the note is sealed inside the receipt`);
    assert.equal(out.receipt.note, out.note);
    assert.match(out.koinly_csv.filename, /\.csv$/); assert.match(out.koinly_csv.content, /2026-04-29/);
  }
});

test('the swap in the landing page\'s "try asking your agent" prompt is a bundled recording and recovers even with live upstreams down', async () => {
  const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8');
  const prompt = /id="connect-prompt"[^>]*data-full="([^"]+)"/.exec(html)?.[1] ?? '';
  const featured = /swap ([1-9A-HJ-NP-Za-km-z]{64,88})/.exec(prompt)?.[1];
  assert.ok(featured, 'the prompt names a swap signature');
  assert.ok((await recordedCases()).has(featured), 'the featured swap is a bundled recorded case');
  const down = createRecoverer({ live: () => true, recordedTimeoutMs: 30, now: fixedNow,
    client: () => ({ calls: 0, cg: async () => { throw new Error('down'); }, rpc: async () => { throw new Error('down'); } }) });
  for (const recover of [down, createRecoverer({ live: () => false, now: fixedNow })]) {
    const reply = await createMcpHandler({ recover })(tool(1, 'recover_swap', { signature: featured }));
    assert.equal(reply.result.isError, false);
    const out = text(reply);
    assert.equal(out.signature, featured); assert.equal(out.mode, 'recorded'); assert.equal(out.outcome, 'priced');
    assert.ok(out.price_usd > 0 && out.koinly_csv && out.evidence_urls.length);
  }
});

test('MCP verify_daily_proof rehashes the newest pack, checks its Solana memo, and reports the pooled benchmark', async () => {
  const daily = JSON.parse(await readFile(new URL('../web/runs/daily.json', import.meta.url), 'utf8'));
  const newest = [...daily].sort((a: any, b: any) => b.day.localeCompare(a.day))[0];
  const seal = newest.seal;
  let asked: any;
  const fetcher = (async (_url: string, init: any) => { asked = JSON.parse(init.body); return new Response(JSON.stringify({ result: {
    meta: { err: null }, transaction: { message: { accountKeys: [{ pubkey: seal.fee_payer, signer: true }], instructions: [{ programId: MEMO_PROGRAM, parsed: seal.memo }] } } } })); }) as typeof fetch;
  const handler = createMcpHandler({ fetcher, rpcUrl: () => 'https://rpc.example.test' });
  const proof = text(await handler(tool(1, 'verify_daily_proof', {})));
  assert.equal(asked.method, 'getTransaction'); assert.equal(asked.params[0], seal.signature);
  assert.equal(proof.verdict, 'verified'); assert.equal(proof.day, newest.day);
  assert.equal(proof.sha256_computed, seal.sha256); assert.equal(proof.hash_matches, true);
  assert.deepEqual(proof.onchain, { checked: true, memo_matches: true });
  assert.equal(proof.solscan_url, `https://solscan.io/tx/${seal.signature}`);
  assert.equal(proof.rows.checked, newest.totals.investigated);
  assert.equal(proof.rows.priced + proof.rows.price_range + proof.rows.refused, proof.rows.checked);
  const pooled = JSON.parse(await readFile(new URL('../web/runs/eval_pooled.json', import.meta.url), 'utf8')).pooled;
  assert.equal(proof.pooled_benchmark.held_out_trades, pooled.n);
  // Counts are matched wallet-event rows; the *_trades names stay as documented aliases with the same numbers.
  assert.equal(proof.pooled_benchmark.held_out_rows, pooled.n); assert.equal(proof.pooled_benchmark.transactions, pooled.transactions);
  assert.equal(proof.pooled_benchmark.priceroot.rows_more_than_20pct_off, pooled.agent.over_20);
  assert.equal(proof.pooled_benchmark.priceroot.trades_more_than_20pct_off, pooled.agent.over_20);
  assert.equal(proof.pooled_benchmark.hourly_close.rows_more_than_20pct_off, pooled.naive.over_20);
  assert.equal(proof.latest_fresh_run.paired_rows, proof.latest_fresh_run.paired_trades);
  assert.equal(proof.latest_fresh_run.day, '2026-12-13');
  assert.equal(proof.latest_fresh_run.wallets, 48);
  assert.equal(proof.latest_fresh_run.paired_rows, 408);
  assert.equal(proof.latest_fresh_run.median_error, '0.29%');
  assert.equal(proof.latest_fresh_run.hourly_close_median_error, '4.97%');
  assert.match(proof.pooled_benchmark.basis, /row by row \(matched wallet-event rows/); assert.doesNotMatch(proof.pooled_benchmark.basis, /trade by trade/);
  assert.match(proofTool.description, /held_out_rows, paired_rows and rows_more_than_20pct_off count rows, and transactions counts distinct signatures/);
  assert.match(proofTool.description, /held_out_trades, paired_trades and trades_more_than_20pct_off fields are deprecated aliases/);
  assert.equal(proof.pooled_benchmark.priceroot.median_error, pooled.agent.display.median);
  assert.equal(proof.pooled_benchmark.hourly_close.median_error, pooled.naive.display.median);
  assert.ok(proof.latest_fresh_run.day);
  // A forged memo flips the verdict; an unreachable RPC still verifies the file hash and says it did not check the chain.
  const forged = (async () => new Response(JSON.stringify({ result: { meta: { err: null }, transaction: { message: {
    accountKeys: [{ pubkey: seal.fee_payer, signer: true }], instructions: [{ programId: MEMO_PROGRAM, parsed: seal.memo.replace(/.$/, c => c === '0' ? '1' : '0') }] } } } }))) as typeof fetch;
  assert.equal(text(await createMcpHandler({ fetcher: forged })(tool(2, 'verify_daily_proof', { day: newest.day }))).verdict, 'mismatch');
  const offline = text(await createMcpHandler({ fetcher: (async () => { throw new Error('down'); }) as typeof fetch })(tool(3, 'verify_daily_proof', {})));
  assert.equal(offline.verdict, 'unconfirmed'); assert.equal(offline.onchain.checked, false);
  // A recovered fresh run reports its recovered_comparison.paired_n rather than 0.
  const { mkdtemp, cp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const tmpRuns = await mkdtemp(join(tmpdir(), 'pr-fresh-rec-'));
  try {
    await cp(new URL('../web/runs', import.meta.url), tmpRuns, { recursive: true });
    const freshAll = JSON.parse(await readFile(join(tmpRuns, 'fresh.json'), 'utf8'));
    const dec10 = freshAll.find((r: any) => r.day === '2026-12-10');
    assert.equal(dec10.paired_n, 0);
    await writeFile(join(tmpRuns, 'fresh.json'), JSON.stringify([dec10]));
    const recProof = text(await createMcpHandler({ fetcher, runs: pathToFileURL(tmpRuns + '/') })(tool(6, 'verify_daily_proof', {})));
    assert.equal(recProof.latest_fresh_run.day, '2026-12-10');
    assert.equal(recProof.latest_fresh_run.paired_rows, 443);
    assert.equal(recProof.latest_fresh_run.paired_trades, 443);
  } finally { await rm(tmpRuns, { recursive: true, force: true }); }
  assert.equal((await handler(tool(4, 'verify_daily_proof', { day: 'yesterday' }))).error.code, -32602);
  assert.match((await handler(tool(5, 'verify_daily_proof', { day: '2020-01-01' }))).error.message, /Sealed days/);
});

test('MCP verify_daily_proof says unconfirmed, never verified, when Solana RPC answers HTTP 503', async () => {
  const daily = JSON.parse(await readFile(new URL('../web/runs/daily.json', import.meta.url), 'utf8'));
  const newest = [...daily].sort((a: any, b: any) => b.day.localeCompare(a.day))[0], seal = newest.seal;
  let rpcCalls = 0;
  const unavailable = (async () => { rpcCalls++; return new Response('Service Unavailable', { status: 503 }); }) as typeof fetch;
  const proof = text(await createMcpHandler({ fetcher: unavailable, rpcUrl: () => 'https://rpc.example.test' })(tool(1, 'verify_daily_proof', { day: newest.day })));
  assert.equal(rpcCalls, 1);
  assert.equal(proof.verdict, 'unconfirmed'); assert.notEqual(proof.verdict, 'verified');
  assert.equal(proof.onchain.checked, false); assert.equal(proof.onchain.memo_matches, undefined); assert.match(proof.onchain.reason, /Solscan/);
  // The local file hash, its catalog match and the Solscan link survive the outage.
  assert.equal(proof.hash_matches, true); assert.equal(proof.sha256_computed, seal.sha256); assert.equal(proof.sha256_in_memo, seal.sha256);
  assert.equal(proof.memo, seal.memo); assert.equal(proof.solscan_url, `https://solscan.io/tx/${seal.signature}`);
  // An RPC body without the transaction is unconfirmed too.
  const empty = (async () => Response.json({ jsonrpc: '2.0', id: 1, result: null })) as typeof fetch;
  assert.equal(text(await createMcpHandler({ fetcher: empty })(tool(2, 'verify_daily_proof', {}))).verdict, 'unconfirmed');
});

test('MCP redacts configured secrets from recover_swap and verify_daily_proof output on the wire', async t => {
  const secret = env(t, 'SOLANA_RPC_URL', 'https://rpc.example.test/private-rpc-secret');
  const recover = async () => ({ status: 200, body: { kind: 'priceroot.recovery.v1', signature: KET, source: 'live', symbol: 'KET', mint: 'm', wallet: 'w',
    time: '2026-04-29T05:55:19.000Z', amount: 1, category: 'swap', coingecko_calls: 1, sha256: 'a'.repeat(64),
    evidence: [{ url: `${secret}?api_key=leak` }], tier: { tier: 'counter_leg', result_type: 'point', price_usd: 1, reason: `fetched from ${secret}` } } });
  const post = http(createHandler(createMcpHandler({ recover: recover as any })));
  const reply = await post(tool(1, 'recover_swap', { signature: KET }));
  const raw = JSON.stringify(reply.body);
  assert.ok(!raw.includes('private-rpc-secret') && !raw.includes('leak'), raw);
  assert.match(raw, /\[redacted\]/);
});

test('MCP defensible_price and check_quote report no_api_key when COINGECKO_API_KEY is unset', async t => {
  env(t, 'COINGECKO_API_KEY', '');
  const { HttpClient } = await import('../src/http.ts');
  const noKeyClient = () => new HttpClient({ cacheDir: '/nonexistent-cache-dir', fetch: async () => { throw new Error('should not fetch'); } });
  const handler = createMcpHandler({ client: noKeyClient });
  const price = text(await handler(tool(1, 'defensible_price', args)));
  assert.equal(price.cause, 'no_api_key');
  assert.match(price.reason, /This server has no CoinGecko key; the hosted site does/);
  const quote = text(await handler(tool(2, 'check_quote', { ...args, price_usd: 100 })));
  assert.equal(quote.verdict, 'could_not_determine');
  assert.equal(quote.tier.cause, 'no_api_key');
  assert.equal(quote.receipt.refusal.cause, 'no_api_key');
});
