import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, replay } from '../examples/valuation.ts';
import { quoteArgs } from './fixtures/mcp-quote.ts';
import { receiptSha256 } from '../src/receipt.ts';

const good = { ...quoteArgs, price_usd: 103.66 };
test('recorded SNDK replay admits only the consistent point', async () => {
  const outcomes = await Promise.all([quoteArgs, good, { ...good, time: '2026-04-30T23:59:59Z' }].map(r => evaluate(r)));
  assert.deepEqual(outcomes.map(o => o.action), ['hold', 'accept', 'review']);
  assert.equal(outcomes.filter(o => o.row).length, 1);
  assert.equal(outcomes[1].row.usdPerDisplayUnit.toFixed(2), '103.66');
});
test('tampering, substituted requests, ranges and failed reads never produce a row', async () => {
  const receipt = await replay(good);
  const read = async () => receipt;
  for (const override of [{ mint: 'other' }, { time: '2026-12-05T00:00:00Z' }, { price_usd: 103 }]) {
    assert.equal((await evaluate({ ...good, ...override }, read)).reason, 'different request');
  }
  const { sha256, ...body } = structuredClone(receipt);
  body.decision.price_usd = 999;
  assert.equal((await evaluate(good, async () => ({ ...body, sha256 }))).reason, 'invalid receipt');
  Object.assign(body.decision, { result_type: 'range', tier: 'candle_range', price_usd: null, band: [101, 105] });
  const result = await evaluate(good, async () => ({ ...body, sha256: receiptSha256(body) }));
  assert.deepEqual(result, { action: 'review', reason: 'range' });
  assert.equal((await evaluate(good, () => new Promise(() => {}), 5)).action, 'review');
  assert.equal((await evaluate(good, async () => { throw new Error(); })).row, undefined);
});
