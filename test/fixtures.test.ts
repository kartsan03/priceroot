import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { FixtureClient, FixtureMiss, fixtureKey } from '../src/fixtures.ts';
import { HttpError } from '../src/http.ts';
import { extractEvents } from '../src/events.ts';
import { fixtureDir, recorded, temp } from './helpers.ts';

test('fixture keys canonicalize sorted/null-free params and URL encoding', () => {
  assert.equal(fixtureKey('/test', { z: null, y: undefined, b: 'a b/:', a: 1 }), 'cg GET /test?a=1&b=a+b%2F%3A');
});
test('fixture misses name the key, real 404s remain HTTP errors, fetch times are preserved', async () => {
  const client = new FixtureClient(fixtureDir);
  await assert.rejects(client.cg('/unrecorded'), e => e instanceof FixtureMiss && e.key === 'cg GET /unrecorded');
  const missing = recorded.find((r: any) => r.expected_cause === 'not_indexed');
  await assert.rejects(client.cg(`/onchain/networks/solana/tokens/${missing.event.mint}/info`), e => e instanceof HttpError && e.status === 404);
  await client.cg('/coins/list', { include_platform: true });
  assert.equal(client.evidence.get('https://pro-api.coingecko.com/api/v3/coins/list?include_platform=true')?.fetched_at, '2026-12-04T13:40:49Z');
});
test('duplicate fixture keys use the last line; recorded connection failures do not become empty data', async t => {
  const dir = await temp(t); await mkdir(join(dir, 'r'));
  await writeFile(join(dir, 'r/aa.json'), '{"ok":1}');
  const entry = { key: 'cg GET /test', file: 'aa.json', status: 404, fetched_at: '2026-12-01T00:00:00Z' };
  await writeFile(join(dir, 'index.jsonl'), [entry, { ...entry, status: 200 }, { ...entry, key: 'cg GET /failure', status: 0 }, { ...entry, key: 'cg GET /missing-body', file: 'ff.json', status: 200 }].map(r => JSON.stringify(r)).join('\n'));
  const client = new FixtureClient(dir);
  assert.deepEqual(await client.cg('/test'), { ok: 1 });
  await assert.rejects(client.cg('/failure'), /Recorded connection failure/);
  await assert.rejects(client.cg('/missing-body'), e => e instanceof FixtureMiss && e.key === 'cg GET /missing-body');
});
test('recorded 30-day wallet extraction hits the exact full window and both streams', async () => {
  const client = new FixtureClient(fixtureDir);
  const ext = await extractEvents(client, '2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828', '2026-11-04', '2026-12-04');
  assert.equal(ext.trades.length, 1); assert.equal(ext.transfers.length, 2); assert.equal(ext.complete, true);
  assert.ok([...client.requestedKeys].some(k => k.includes('from=2026-11-04T00%3A00&per_page=300&to=2026-12-04T00%3A00')));
});
