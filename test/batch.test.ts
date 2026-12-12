import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { main } from '../src/batch.ts';
import { indicativeUsd } from '../src/run.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { koinlyCsv } from '../src/outputs.ts';
import { event, tier, temp, recording } from './helpers.ts';

const fixtureDir = recording;
const wallets = ['GhMxDMDe3YgkHDLYeCPrJ5CKi1N8kVYtSRpKDViG28ue', '2dDscGyYPQbpvopF4QiZMpaNGrj9TJBiKH5bFULri828'];
async function universeFile(dir: string, entries = wallets) {
  const u = JSON.parse(await readFile('eval/predeclared/universe_v1.json', 'utf8'));
  Object.assign(u, { name: 'Two-wallet recorded test', wallets: entries.map(wallet => ({ wallet })), window: { from: '2026-11-04', to: '2026-12-04' } });
  const file = join(dir, 'universe.json'); await writeFile(file, JSON.stringify(u) + '\n'); return file;
}
test('two-wallet recorded batch preserves file order, caps, metrics, provenance and resume without calls', async t => {
  const dir = await temp(t), universe = await universeFile(dir), out = join(dir, 'out');
  const args = ['--universe', universe, '--out', out, '--fixtures', fixtureDir];
  const summary = await main(args);
  assert.deepEqual(summary.wallets.map(w => w.wallet), wallets);
  assert.equal(summary.universe_sha256, createHash('sha256').update(await readFile(universe)).digest('hex'));
  assert.equal(summary.method_commit, '40ba34c'); assert.equal(summary.heldout.overall.n, 26);
  assert.equal(summary.investigated, summary.wallets.reduce((n, w) => n + w.investigated, 0));
  assert.ok(summary.wallets.every(w => w.investigated <= 40));
  assert.equal(summary.kill_criterion.checks.length, 4);
  assert.equal(summary.kill_criterion.checks[1].actual, summary.heldout.non_launch.market.n);
  for (const wallet of wallets) {
    const w = JSON.parse(await readFile(join(out, 'wallets', wallet + '.json'), 'utf8'));
    assert.ok(w.run.rows.every((r: any) => Object.hasOwn(r, 'indicative_usd')));
    assert.ok(!koinlyCsv(w.run.rows).includes('indicative'));
  }
  const before = await readFile(join(out, 'summary.md'), 'utf8');
  assert.match(before, /indicative USD sum/); assert.match(before, /Fixture discovery/);
  await main(args, { client: () => { throw new Error('resume must not create clients'); } });
  assert.equal(await readFile(join(out, 'summary.md'), 'utf8'), before);
});
test('batch keeps zero-exception and errored wallets and applies subset in universe order', async t => {
  const dir = await temp(t), universe = await universeFile(dir);
  const summary = await main(['--universe', universe, '--out', join(dir, 'out'), '--wallets', [...wallets].reverse().join(',')], {
    client: () => ({ calls: 0, cg: async path => path === '/coins/list' ? [] : { data: [] }, rpc: async () => ({ result: null }) }),
  });
  assert.deepEqual(summary.wallets.map(w => w.wallet), wallets);
  assert.ok(summary.wallets.every(w => w.status === 'no_exceptions'));
  const failed = await main(['--universe', universe, '--out', join(dir, 'failed')], { client: () => {
    const client = new FixtureClient(fixtureDir); client.cg = async () => { throw new Error('offline failure'); }; return client;
  } });
  assert.equal(failed.wallets.length, 2); assert.ok(failed.wallets.every(w => w.status === 'error' && w.exceptions_discovered === null));
  assert.equal(failed.complete, false); assert.equal(failed.kill_criterion.pass, false);
});
test('indicative sizing prefers accepted price, then failed-check median, then candle; unknown stays null', () => {
  const row = { event, tier, trace: [{ tool: 'price_at', input: {}, result: { mid_usd: 3 } },
    { tool: 'trades_near', input: {}, result: { median_usd: 4, accepted: false } }] };
  assert.equal(indicativeUsd(row), 20);
  row.tier = { ...tier, result_type: 'refusal', price_usd: null };
  assert.equal(indicativeUsd(row), 40);
  row.trace.pop(); assert.equal(indicativeUsd(row), 30);
  row.trace = []; assert.equal(indicativeUsd(row), null);
});
test('batch uses both universe caps without changing pipeline selection order', async t => {
  const dir = await temp(t), universe = await universeFile(dir), u = JSON.parse(await readFile(universe, 'utf8'));
  u.method.events_per_wallet_cap = 1; u.method.heldout_rows_per_wallet_cap = 2;
  await writeFile(universe, JSON.stringify(u) + '\n');
  const summary = await main(['--universe', universe, '--out', join(dir, 'out'), '--fixtures', fixtureDir]);
  assert.equal(summary.wallets[0].investigated, 1); assert.equal(summary.wallets[0].heldout_n, 2);
  assert.equal(summary.wallets[0].exceptions_discovered, 14);
  const w = JSON.parse(await readFile(join(dir, 'out/wallets', wallets[0] + '.json'), 'utf8'));
  const { run } = await import('../src/run.ts');
  const reference = await run({ wallet: wallets[0], from: '2026-11-04', to: '2026-12-04', maxEvents: 1 }, { http: new FixtureClient(fixtureDir) });
  assert.equal(w.run.rows[0].event.id, reference.rows[0].event.id);
});
