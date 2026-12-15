import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpClient, HttpError } from '../src/http.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { run as versionedRun } from '../src/run.ts';
import { env, fixtureDir, json, recorded, temp } from './helpers.ts';

test('recorded fake-fetch pipeline replays through FixtureClient with zero misses, including 404 and RPC', async t => {
  env(t, 'COINGECKO_API_KEY'); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/private');
  const dir = await temp(t), recordDir = join(dir, 'record'), source = new FixtureClient(fixtureDir);
  const sample = recorded.find((r: any) => r.expected_cause === 'not_indexed');
  let now = Date.parse('2026-12-04T15:00:00Z');
  const live = new HttpClient({ cacheDir: join(dir, 'cache'), recordDir, now: () => now, sleep: async ms => { now += ms; }, fetch: async (input, init) => {
    try {
      if (init?.body) return json(await source.rpc(JSON.parse(String(init.body)).params[0]));
      const url = new URL(String(input));
      if (url.pathname.includes('/wallets/')) return json({ data: url.pathname.endsWith('/trades') ? [] :
        [0, 1].map(n => ({ id: `record-test-${n}`, attributes: { direction: 'in', token_address: sample.event.mint,
          block_timestamp: sample.event.time, tx_hash: sample.event.tx_hash, amount: '1000', symbol: 'DROP' } })) });
      return json(await source.cg(url.pathname.replace('/api/v3', ''), Object.fromEntries(url.searchParams)));
    } catch (error) { if (error instanceof HttpError) return json({ message: 'not indexed' }, error.status); throw error; }
  } });
  const options = { wallet: sample.wallet, from: '2026-11-04', to: '2026-12-04' };
  const before = await run(options, { http: live });
  const missingPath = `/onchain/networks/solana/tokens/${recorded.find((r: any) => r.expected_cause === 'not_indexed').event.mint}/info`;
  await assert.rejects(live.cg(missingPath), e => e instanceof HttpError && e.status === 404);
  const replay = new FixtureClient(recordDir), after = await run(options, { http: replay });
  assert.equal(before.rows.length, 2); assert.equal(after.rows.length, 2);
  await assert.rejects(replay.cg(missingPath), e => e instanceof HttpError && e.status === 404);
  assert.deepEqual(after.rows.map(r => [r.event.id, r.tier.tier, r.tier.cause, r.tier.price_usd]),
    before.rows.map(r => [r.event.id, r.tier.tier, r.tier.cause, r.tier.price_usd]));
  const index = (await readFile(join(recordDir, 'index.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(index.some(e => e.status === 404)); assert.ok(index.some(e => e.key.startsWith('rpc getTransaction ')));
  assert.equal(replay.requestedKeys.size, new Set(index.map(e => e.key)).size);
  assert.ok(index.every(e => new Date(e.fetched_at).toISOString() === e.fetched_at));
});
test('recording retains retries, connection failures and sanitized error bodies; warm caches replay', async t => {
  const secret = env(t, 'COINGECKO_API_KEY'), dir = await temp(t), recordDir = join(dir, 'record'), cacheDir = join(dir, 'cache');
  let calls = 0;
  const http = new HttpClient({ cacheDir, recordDir, sleep: async () => {}, fetch: async () => {
    calls++; if (calls === 1) throw new Error('dropped');
    return calls === 2 ? json({ reflected: secret }, 429) : json({ ok: true });
  } });
  await http.cg('/test', { b: 'a b/:', a: 1, missing: undefined });
  const index = (await readFile(join(recordDir, 'index.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(index.map(e => e.status), [0, 429, 200]);
  assert.ok(index.every(e => e.key === 'cg GET /test?a=1&b=a+b%2F%3A'));
  for (const file of await readdir(join(recordDir, 'r'))) assert.ok(!(await readFile(join(recordDir, 'r', file), 'utf8')).includes(secret));
  assert.ok(!(await readFile(join(recordDir, 'index.jsonl'), 'utf8')).includes(secret));
  const warmDir = join(dir, 'warm');
  await new HttpClient({ cacheDir, recordDir: warmDir, fetch: async () => { throw new Error('cache miss'); } }).cg('/test', { a: 1, b: 'a b/:' });
  assert.deepEqual(await new FixtureClient(warmDir).cg('/test', { b: 'a b/:', a: 1 }), { ok: true });
});
test('CG and RPC pacing use independently configurable minimum intervals', async t => {
  env(t, 'COINGECKO_API_KEY'); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid');
  env(t, 'CG_MIN_INTERVAL_MS', '400'); env(t, 'RPC_MIN_INTERVAL_MS', '700');
  let now = 0; const starts: number[] = [];
  const http = new HttpClient({ cacheDir: await temp(t), now: () => now, sleep: async ms => { now += ms; },
    fetch: async () => { starts.push(now); return json({ result: null }); } });
  await http.cg('/a'); await http.cg('/b'); await http.rpc('a', 'getAccountInfo'); await http.rpc('b', 'getAccountInfo');
  assert.deepEqual(starts, [0, 400, 400, 1100]);
  env(t, 'CG_MIN_INTERVAL_MS', '-1'); assert.throws(() => new HttpClient(), /Invalid CG_MIN_INTERVAL_MS/);
});

function run(options: Parameters<typeof versionedRun>[0], deps?: Parameters<typeof versionedRun>[1]) { return versionedRun({ ...options, method: 'v1' }, deps); }
