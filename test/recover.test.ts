import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHandler, recordedCases } from '../api/recover.ts';
import { parseSignature, recoverySha256, RECOVERY_VERSION } from '../src/recover.ts';
import { changeOneDigit } from '../web/seal.js';
import { liveClient, liveInputs } from './live-helpers.ts';

const KET = liveInputs.ket_premay;
const KET_MINT = '71vDdeajwpXGnj98kBvDZmVuuAYSPYiPbdeU5xGfbrrr';
const UNKNOWN = '5'.repeat(87) + 'x';
const fixed = () => Date.parse('2026-12-08T12:00:00Z');

async function post(handler: ReturnType<typeof createHandler>, body: unknown, method = 'POST', ip = '203.0.113.7') {
  const req = Object.assign(Readable.from([typeof body === 'string' ? body : JSON.stringify(body)]),
    { method, headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: '127.0.0.1' } });
  const res = { code: 0, text: '', headers: {} as any, setHeader(k: string, v: string) { this.headers[k.toLowerCase()] = v; },
    writeHead(code: number, headers = {}) { this.code = code; Object.assign(this.headers, headers); return this; }, end(text = '') { this.text = text; } };
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  return { code: res.code, headers: res.headers, body: res.text ? JSON.parse(res.text) : null };
}
const bodyOf = (recovery: any) => { const { sha256: _, ...rest } = structuredClone(recovery); return rest; };

test('the recover parser takes a bare signature or an explorer link and turns away mints and junk', () => {
  assert.deepEqual(parseSignature(KET), { ok: true, signature: KET });
  assert.deepEqual(parseSignature(`  https://solscan.io/tx/${KET}?cluster=mainnet  `), { ok: true, signature: KET });
  assert.deepEqual(parseSignature(`https://explorer.solana.com/tx/${KET}`), { ok: true, signature: KET });
  assert.match((parseSignature(KET_MINT) as any).error, /token or wallet address/);
  for (const bad of ['', '   ', 42, null, 'hello', `https://evil.example/tx/${KET}`, KET + '0OIl', 'x'.repeat(600)])
    assert.equal(parseSignature(bad).ok, false, String(bad));
});

test('a pasted swap signature is fetched, priced by the engine and sealed with a SHA-256 the page can recheck', async () => {
  const handler = createHandler({ client: () => liveClient('ket_premay'), live: () => true, now: fixed });
  const { code, body } = await post(handler, { text: `https://solscan.io/tx/${KET}` });
  assert.equal(code, 200);
  assert.equal(body.kind, RECOVERY_VERSION);
  assert.equal(body.source, 'live');
  assert.equal(body.signature, KET);
  assert.equal(body.wallet, '9kGPGogkW5TbjVtRNBY6XbBNRguH93sjnvmURZR6qGiL');
  assert.equal(body.mint, KET_MINT);
  assert.equal(body.time, '2026-04-29T05:55:19.000Z');
  assert.equal(body.tier.tier, 'counter_leg');
  assert.equal(body.tier.result_type, 'point');
  assert.ok(Math.abs(body.tier.price_usd - 6.0879570045828335e-5) < 1e-12);
  assert.ok(body.evidence.some((e: any) => e.url.includes('/coins/solana/market_chart/range')), 'CoinGecko evidence is listed');
  assert.ok(body.coingecko_calls > 0);
  assert.equal(body.sha256, recoverySha256(bodyOf(body)));
  const tampered = bodyOf(body);
  tampered.tier.price_usd = Number(new TextDecoder().decode(changeOneDigit(new TextEncoder().encode(String(body.tier.price_usd)))));
  assert.notEqual(tampered.tier.price_usd, body.tier.price_usd);
  assert.notEqual(recoverySha256(tampered), body.sha256, 'one changed digit breaks the seal');
});

test('with no CoinGecko key a packed signature replays its recording, labelled recorded, and others get a plain 503', async () => {
  const handler = createHandler({ live: () => false, now: fixed });
  const ket = await post(handler, { text: KET });
  assert.equal(ket.code, 200);
  assert.equal(ket.body.source, 'recorded');
  assert.equal(ket.body.symbol, 'KET');
  assert.equal(ket.body.tier.price_usd, 6.0879570045828335e-5);
  assert.equal(ket.body.amount, '9084285.397578158');
  assert.equal(ket.body.category, 'swap');
  assert.equal(ket.body.sha256, recoverySha256(bodyOf(ket.body)));
  const unknown = await post(handler, { text: UNKNOWN });
  assert.equal(unknown.code, 503);
  assert.match(unknown.body.error, /sample case/);
  assert.ok((await recordedCases()).size >= 2, 'both packed transaction cases are replayable');
});

test('the recover route refuses other methods, bad input, unknown transactions, floods and slow upstreams', async () => {
  const handler = createHandler({ live: () => true, now: fixed, perMinute: 3,
    client: () => ({ calls: 0, cg: async () => [], rpc: async () => ({ jsonrpc: '2.0', id: 1, result: null }) }) });
  assert.equal((await post(handler, {}, 'GET', '198.51.100.1')).code, 405);
  assert.equal((await post(handler, '{not json', 'POST', '198.51.100.2')).code, 400);
  assert.equal((await post(handler, { text: KET_MINT }, 'POST', '198.51.100.3')).code, 400);
  assert.equal((await post(handler, { text: 'x'.repeat(5000) }, 'POST', '198.51.100.4')).code, 413);
  const missing = await post(handler, { text: UNKNOWN }, 'POST', '198.51.100.5');
  assert.equal(missing.code, 404);
  assert.match(missing.body.error, /not found on Solana mainnet/);
  for (let i = 0; i < 2; i++) await post(handler, { text: UNKNOWN }, 'POST', '198.51.100.5');
  const flood = await post(handler, { text: UNKNOWN }, 'POST', '198.51.100.5');
  assert.equal(flood.code, 429);
  assert.equal(flood.headers['retry-after'], '60');
  const slow = createHandler({ live: () => true, timeoutMs: 20, client: () => ({ calls: 0, cg: async () => [], rpc: () => new Promise(() => {}) }) });
  const late = await post(slow, { text: UNKNOWN });
  assert.equal(late.code, 504);
  const broken = createHandler({ live: () => true, client: () => ({ calls: 0, cg: async () => [], rpc: async () => { throw new Error(`fetch https://rpc.example/?api-key=secret failed`); } }) });
  const failed = await post(broken, { text: UNKNOWN });
  assert.equal(failed.code, 502);
  assert.doesNotMatch(JSON.stringify(failed.body), /secret|rpc\.example/);
});

test('a recorded signature falls back to its recording, labelled why, when live upstreams hang, fail, throttle or lose it', async () => {
  const hung = () => ({ calls: 0, cg: async () => [], rpc: () => new Promise(() => {}) });
  const started = Date.now();
  const late = await post(createHandler({ live: () => true, recordedTimeoutMs: 30, timeoutMs: 60_000, now: fixed, client: hung }), { text: KET });
  assert.ok(Date.now() - started < 5_000, 'the shorter recorded-signature limit applies');
  const cases: Array<[string, any, RegExp]> = [
    ['timeout', late, /did not finish within 0\.03 s/],
    ['rpc error', await post(createHandler({ live: () => true, now: fixed, client: () => ({ calls: 0, cg: async () => [],
      rpc: async () => { throw new Error('fetch https://rpc.example/?api-key=secret failed'); } }) }), { text: KET }), /request failed/],
    ['rpc null', await post(createHandler({ live: () => true, now: fixed, client: () => ({ calls: 0, cg: async () => [],
      rpc: async () => ({ jsonrpc: '2.0', id: 1, result: null }) }) }), { text: KET }), /did not return the transaction/],
    ['coingecko down', await post(createHandler({ live: () => true, now: fixed, client: () => ({ calls: 0, cg: async () => [], rpc: async () => ({ result: {} }) }),
      investigate: (async () => ({ tier: { result_type: 'refusal', cause: 'evidence_unavailable', reason: 'x' } })) as any }), { text: KET }), /CoinGecko evidence was unavailable/],
  ];
  for (const [label, out, note] of cases) {
    assert.equal(out.code, 200, label);
    assert.equal(out.body.source, 'recorded', label);
    assert.equal(out.body.tier.price_usd, 6.0879570045828335e-5, label);
    assert.match(out.body.note, note, label);
    assert.match(out.body.note, /replayed the verified recorded evidence/, label);
    assert.equal(out.body.sha256, recoverySha256(bodyOf(out.body)), `${label}: the note is inside the hashed receipt`);
    assert.doesNotMatch(JSON.stringify(out.body), /secret|rpc\.example/, label);
  }
  // Busy live slots also replay a recording rather than refusing.
  let release!: () => void;
  const held = createHandler({ live: () => true, concurrent: 1, recordedTimeoutMs: 60_000, timeoutMs: 60_000, now: fixed,
    client: () => ({ calls: 0, cg: async () => [], rpc: () => new Promise(resolve => { release = () => resolve({ result: null }); }) }) });
  const first = post(held, { text: UNKNOWN }, 'POST', '198.51.100.20');
  await new Promise(resolve => setImmediate(resolve));
  const busy = await post(held, { text: KET }, 'POST', '198.51.100.21');
  assert.equal(busy.code, 200); assert.equal(busy.body.source, 'recorded'); assert.match(busy.body.note, /busy/);
  release(); assert.equal((await first).code, 404);
});
