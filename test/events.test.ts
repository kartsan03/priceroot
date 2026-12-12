import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { candidates, EXCLUDED_MINTS, extractEvents, pages, windows } from '../src/events.ts';
import { CallCapError, cgUrl, HttpClient } from '../src/http.ts';
import { env, event, json, temp, trade, transfer, wallet } from './helpers.ts';

test('30-day windows (API cap is 30) cover a half-open date interval without overlap', () => {
  const result = windows('2026-01-01', '2026-03-05');
  assert.equal(result.length, 3);
  assert.equal(result[0][1] - result[0][0], 30 * 86400);
  assert.equal(result[1][0], result[0][1]);
  assert.equal(result[2][1], Date.parse('2026-03-05') / 1000);
  assert.throws(() => windows('2026-01-02', '2026-01-01'));
});

test('extraction walks both streams, cursor pages, windows, and caches coin list for a day', async t => {
  env(t, 'COINGECKO_API_KEY');
  const cacheDir = await temp(t), requests: URL[] = [];
  let now = Date.parse('2026-07-01');
  const http = new HttpClient({ cacheDir, now: () => now, sleep: async ms => { now += ms; }, fetch: async input => {
    const url = new URL(String(input)); requests.push(url);
    if (url.pathname.endsWith('/coins/list')) return json([{ id: 'listed', symbol: 'L', name: 'Listed', platforms: { solana: 'ListedMint' } }]);
    const from = url.searchParams.get('from')!;
    const to = url.searchParams.get('to')!;
    assert.ok(Date.parse(to) - Date.parse(from) <= 30 * 86400 * 1000);
    if (url.pathname.endsWith('/transfers')) {
      assert.equal(url.searchParams.get('direction'), 'in');
      return json({ data: [transfer('receipt-' + from, { block_timestamp: from })], meta: { next_cursor: null } });
    }
    if (url.searchParams.get('cursor') === 'page-2') return json({ data: [trade('trade-' + from, { block_timestamp: from })], meta: { next_cursor: null } });
    return json({ data: [trade('trade-' + from, { block_timestamp: from })], meta: { next_cursor: 'page-2' } });
  } });
  const result = await extractEvents(http, wallet, '2026-01-01', '2026-02-02');
  assert.equal(requests.length, 7);
  assert.equal(result.trades.length, 2, 'duplicate rows across pages are removed');
  assert.equal(result.transfers.length, 2);
  assert.equal(result.events.length, 6);
  assert.equal(result.complete, true);
  assert.ok(result.events.every(e => e.source_url?.startsWith('https://') && e.source_fetched_at));
  await http.cg('/coins/list', { include_platform: 'true' }, 86400000);
  assert.equal(requests.length, 7);
  now += 86400001;
  await http.cg('/coins/list', { include_platform: 'true' }, 86400000);
  assert.equal(requests.length, 8);
});

test('candidate selection excludes listed/exact stable mints, preserves symbol lookalikes and both unknown swap legs', () => {
  const listed = new Set(['ListedMint']);
  const receipts = [transfer(), transfer('listed', { token_address: 'ListedMint' }),
    ...[...EXCLUDED_MINTS].map((mint, i) => transfer('skip' + i, { token_address: mint })),
    transfer('lookalike', { token_address: 'FakeUsdc', symbol: 'USDC' }), transfer('out', { direction: 'out' })];
  const result = candidates([trade('unknown'), trade('known', { from_token_address: 'ListedMint' })], receipts, listed);
  assert.equal(result.length, 4);
  assert.ok(result.some(e => e.mint === 'FakeUsdc'));
  assert.equal(result.filter(e => e.kind === 'swap').length, 2);
});

test('a zero-amount receipt is skipped; a negative or non-numeric one still fails the extraction', () => {
  assert.deepEqual(candidates([], [transfer('zero', { amount: '0.0' })], new Set()), []);
  assert.throws(() => candidates([], [transfer('neg', { amount: '-1' })], new Set()), /Malformed receipt/);
  assert.throws(() => candidates([], [transfer('nan', { amount: 'abc' })], new Set()), /Malformed receipt/);
  assert.throws(() => candidates([], [transfer('empty', { amount: '' })], new Set()), /Malformed receipt/);
});

test('matching receipt and swap token become one event; repeated page cursors fail', async t => {
  assert.equal(candidates([trade('t', { tx_hash: 'ReceiptTx' })], [transfer()], new Set()).length, 2);
  const http = new HttpClient({ cacheDir: await temp(t), fetch: async () => json({ data: [], meta: { next_cursor: 'loop' } }), sleep: async () => {} });
  env(t, 'COINGECKO_API_KEY');
  await assert.rejects(async () => { for await (const _ of pages(http, '/synthetic', {})) {} }, /repeated/);
});

test('HTTP pacing, backoff, request-time credentials, cache and call cap are enforced', async t => {
  const cacheDir = await temp(t), first = env(t, 'COINGECKO_API_KEY');
  let now = 0;
  const starts: number[] = [], headers: string[] = [];
  const http = new HttpClient({ cacheDir, callCap: 4, now: () => now, sleep: async ms => { now += ms; }, fetch: async (_url, init) => {
    starts.push(now); headers.push((init!.headers as any)['x-cg-pro-api-key']);
    if (starts.length === 1) return json({}, 429, { 'retry-after': '2' });
    if (starts.length === 3) return json({}, 503);
    return json({ ok: true });
  } });
  await http.cg('/one');
  const second = crypto.randomUUID();
  process.env.COINGECKO_API_KEY = second;
  await http.cg('/two');
  assert.deepEqual(starts, [0, 2000, 2250, 3250]);
  assert.deepEqual(headers, [first, first, second, second]);
  await http.cg('/one');
  assert.equal(http.calls, 4);
  await assert.rejects(http.cg('/three'), CallCapError);
  assert.throws(() => cgUrl('/one', { api_key: 'forbidden' }));
});

test('extraction reports partial results on call cap rather than pretending history is complete', async t => {
  env(t, 'COINGECKO_API_KEY');
  const http = new HttpClient({ cacheDir: await temp(t), callCap: 2, sleep: async () => {}, fetch: async input =>
    json(String(input).includes('/coins/list') ? [] : { data: [trade()], meta: { next_cursor: 'more' } }) });
  const result = await extractEvents(http, wallet, '2026-06-01', '2026-06-02');
  assert.equal(result.complete, false);
  assert.equal(result.trades.length, 1);
  assert.match(result.warnings[0], /undiscovered/);
});

test('secrets never occur in cache names, cache bodies, public URLs or HTTP errors', async t => {
  const secret = env(t, 'COINGECKO_API_KEY'), cacheDir = await temp(t);
  let call = 0;
  const http = new HttpClient({ cacheDir, sleep: async () => {}, fetch: async () => ++call === 1 ? json({ reflected: secret }) : json({ error: secret }, 401) });
  const result = await http.cg('/safe');
  assert.equal(result.reflected, '[redacted]');
  const names = await readdir(cacheDir);
  for (const name of names) {
    assert.match(name, /^[a-f0-9]{64}\.json$/);
    assert.ok(!name.includes(secret));
    assert.ok(!(await readFile(join(cacheDir, name), 'utf8')).includes(secret));
  }
  await assert.rejects(http.cg('/failure'), e => e instanceof Error && !e.message.includes(secret) && /401/.test(e.message));
  assert.ok(!cgUrl('/safe').includes(secret));
});
