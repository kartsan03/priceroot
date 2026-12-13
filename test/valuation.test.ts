import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, liveQuote, replay } from '../examples/valuation.ts';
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

test('all three browser receipts reproduce from the offline MCP handler', async () => {
  const { readFile } = await import('node:fs/promises');
  const load = async (file: string) => JSON.parse(await readFile(new URL('../web/runs/' + file, import.meta.url), 'utf8'));
  const original = JSON.parse((await load('mcp_check_quote_sndk.json')).result.content[0].text).receipt;
  const receipts = [original, ...await load('valuation.json')];
  const requests = [quoteArgs, good, { ...quoteArgs, time: '2026-04-30T23:59:59Z' }];
  assert.deepEqual(receipts, await Promise.all(requests.map(replay)));
  const decisions = await Promise.all(requests.map((request, i) => evaluate(request, async () => receipts[i])));
  assert.deepEqual(decisions.map(d => d.action), ['hold', 'accept', 'review']);
  assert.equal(decisions.filter(d => d.row).length, 1);
});

test('a fresh digest cannot make contradictory evidence eligible for the ledger', async () => {
  const { sha256, ...original } = await replay(good);
  for (const patch of [{ price_usd: 999 }, { ratio: 8 }, { tolerance: 9 }, { tier: 'candle_range' }]) {
    const body = structuredClone(original);
    Object.assign(body.decision, patch);
    const result = await evaluate(good, async () => ({ ...body, sha256: receiptSha256(body) }));
    assert.equal(result.action, 'reject');
    assert.equal(result.row, undefined);
  }
});

test('HTTPS caller checks the tool reply, never substitutes a saved price for a failed read', async () => {
  const receipt = await replay(good);
  const result = { content: [{ type: 'text', text: JSON.stringify({ receipt }) }] };
  const send: typeof fetch = async (url, opts) => {
    assert.equal(url, 'https://priceroot.cryptobebra.xyz/mcp');
    assert.equal(opts!.redirect, 'error');
    assert.deepEqual(JSON.parse(String(opts!.body)).params, { name: 'check_quote', arguments: good });
    return Response.json({ jsonrpc: '2.0', id: 1, result });
  };
  assert.equal((await evaluate(good, r => liveQuote(r, send))).action, 'accept');
  for (const response of [new Response('', { status: 503 }), Response.json({ jsonrpc: '2.0', id: 2, result }),
      Response.json({ jsonrpc: '2.0', id: 1, result: { ...result, isError: true } })]) {
    const outcome = await evaluate(good, r => liveQuote(r, async () => response));
    assert.equal(outcome.action, 'review');
    assert.equal(outcome.row, undefined);
  }
});

test('fresh digests cannot rescue stale, missing or contradictory historical evidence', async () => {
  const { sha256, ...original } = await replay(good);
  const patches = {
    absentWindow: { evidence_window: null },
    staleWindow: { evidence_window: { from: '2026-12-03T16:59:00.000Z', to: '2026-12-03T17:01:00.000Z' } },
    wrongWidth: { evidence_window: { from: '2026-12-04T16:00:00.000Z', to: '2026-12-04T18:00:00.000Z' } },
    staleRead: { evidence_cutoff: '2026-12-03T17:00:00.000Z' },
    missingCutoff: { evidence_cutoff: null },
    missingSource: { source: { ...original.source, evidence_urls: [] } },
    noTrades: { source: { ...original.source, trades: [] } },
    repeatedTrade: { source: { ...original.source, trades: Array(5).fill(original.source.trades[0]) } },
    wrongSource: { source: { ...original.source, kind: 'scaled_unit' } },
    missingPool: { source: { ...original.source, pools: [] } },
    negativeScale: { unit: { ...original.unit, multiplier: -1 } },
    futureScale: { unit: { ...original.unit, multiplier_effective_time_status: 'read', multiplier_effective_time: original.issued_at } },
    unknownScale: { unit: { ...original.unit, multiplier_effective_time_status: 'after_query' } },
    contradiction: { decision: { ...original.decision, explanation: 'scaled_unit' } },
  };
  for (const [label, patch] of Object.entries(patches)) {
    const body = { ...original, ...patch };
    const result = await evaluate(good, async () => ({ ...body, sha256: receiptSha256(body) } as typeof original & { sha256: string }));
    assert.equal(result.action, 'reject', label);
    assert.equal(result.row, undefined, label);
  }
});

test('malformed reads and wrong display units add no valuation', async () => {
  const { sha256, ...original } = await replay(good);
  for (const patch of [{ decision: null }, { unit: { ...original.unit, price_unit: 'raw' } },
      { question: { ...original.question, declared_unit: 'raw' } }, { issued_at: 'impossible' }]) {
    const body = { ...original, ...patch };
    const result = await evaluate(good, async () => ({ ...body, sha256: receiptSha256(body) } as unknown as Awaited<ReturnType<typeof replay>>));
    assert.equal(result.row, undefined);
    assert.ok(['review', 'reject'].includes(result.action));
  }
});
