import test from 'node:test';
import assert from 'node:assert/strict';
import { counterTruth } from '../src/truth_batch.ts';
import { event } from './helpers.ts';

test('counter-leg truth scores both arms per row; rows without a counter leg are left out', async () => {
  const row = (id: string, cause: string, price: number | null) => ({ wallet: 'W', event: { ...event, id }, cause_class: cause,
    tier: price === null ? { result_type: 'refusal', price_usd: null } : { result_type: 'point', price_usd: price } });
  const baseline = { results: {
    agent: [row('a', 'normal', 1.02), row('b', 'normal', 2), row('c', 'launch_window', null)],
    naive: [row('a', 'normal', 1.5), row('b', 'normal', 2.1), row('c', 'launch_window', 9)] } };
  const fills: Record<string, any> = { a: { result_type: 'point', price_usd: 1, evidence_urls: ['https://x'] }, b: null, c: { result_type: 'point', price_usd: 3 } };
  const asked: string[] = [];
  const report = await counterTruth(baseline, {} as any, async r => { asked.push(r.event.id); return fills[r.event.id]; });
  assert.deepEqual(asked, ['a', 'b', 'c']);
  assert.equal(report.rows_with_truth, 2);
  assert.equal(report.arms.agent.all.n, 1);
  assert.ok(Math.abs(report.arms.agent.all.p50! - 2) < 1e-9);
  assert.equal(report.arms.naive.all.n, 2);
  assert.equal(report.arms.naive.all.false_prices, 2);
  assert.equal(report.arms.naive.non_launch.n, 1);
  assert.equal(report.results.find(r => r.event_id === 'b')!.price_usd, null);
});
