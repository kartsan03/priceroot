import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIModel, estimatePromptTokens, plannerOptions } from '../src/llm.ts';
import { INVESTIGATION_TOOLS, SYSTEM_PROMPT } from '../src/loop.ts';
import { guardMemo, memoNumbers } from '../src/memo.ts';
import { env, json, tier } from './helpers.ts';
import { reply } from './fake-model.ts';
import { main as cli } from '../src/cli.ts';

const config = { OPENAI_API_KEY: 'test-secret', OPENAI_MODEL: 'coordinator-selected', OPENAI_INPUT_USD_PER_M: '1', OPENAI_OUTPUT_USD_PER_M: '2', COST_CAP_USD: '1' };
const budget = () => ({ spent: 0, reserved: 0, stopped: false });
const request = { event_id: 'test', messages: [{ role: 'system' as const, content: SYSTEM_PROMPT }, { role: 'user' as const, content: '{"kind":"receipt"}' }], tools: INVESTIGATION_TOOLS };
test('model configuration requires key, explicit model and both token rates', () => {
  for (const name of ['OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_INPUT_USD_PER_M', 'OPENAI_OUTPUT_USD_PER_M']) {
    assert.throws(() => new OpenAIModel({ env: { ...config, [name]: '' } }), new RegExp(name));
  }
  assert.throws(() => new OpenAIModel({ env: { ...config, COST_CAP_USD: '-1' } }), /COST_CAP_USD/);
});
test('fetch client sends function tools, accounts usage and redacts keys in both directions', async t => {
  const secret = env(t, 'COINGECKO_API_KEY', 'cg-secret'), ledger = budget(); let body: any;
  const model = new OpenAIModel({ env: config, budget: ledger, fetch: async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions'); assert.equal(init?.method, 'POST');
    assert.equal((init!.headers as any).authorization, 'Bearer test-secret');
    body = JSON.parse(String(init?.body)); assert.equal(body.tool_choice, 'auto'); assert.equal(body.tools.length, INVESTIGATION_TOOLS.length);
    const response = reply('finish', {}); response.message.content = 'test-secret ' + secret;
    return json({ choices: [{ message: response.message }], usage: { prompt_tokens: 120, completion_tokens: 20 } });
  } });
  const result = await model.complete({ ...request, messages: [...request.messages, { role: 'user', content: secret + ' test-secret' }] });
  assert.equal(result.cost_usd, 0.00016); assert.equal(ledger.spent, result.cost_usd); assert.equal(ledger.reserved, 0);
  assert.ok(!JSON.stringify(result).includes('test-secret')); assert.ok(!JSON.stringify(body).includes(secret));
  assert.ok(estimatePromptTokens(body) > 120);
});
test('cost cap is reserved before calls, shared across clients, and stays stopped', async () => {
  let calls = 0; const ledger = budget();
  const options = { env: { ...config, COST_CAP_USD: '0.015' }, budget: ledger, fetch: async () => {
    calls++; return json({ choices: [{ message: reply('finish', {}).message }], usage: { prompt_tokens: 7000, completion_tokens: 100 } });
  } };
  const first = new OpenAIModel(options), second = new OpenAIModel(options);
  await first.complete(request);
  await assert.rejects(second.complete(request), /cost cap reached/);
  await assert.rejects(first.complete(request), /cost cap reached/);
  assert.equal(calls, 1);
  const zero = new OpenAIModel({ ...options, env: { ...config, COST_CAP_USD: '0' }, budget: budget() });
  await assert.rejects(zero.complete(request), /cost cap reached/); assert.equal(calls, 1);
});
test('HTTP errors, timeouts, JSON errors and absent usage have bounded charges and safe reasons', async () => {
  for (const [fetcher, reason] of [
    [async () => json({ error: 'test-secret', usage: { prompt_tokens: 10, completion_tokens: 0 } }, 429), /HTTP 429/],
    [async () => { throw new DOMException('test-secret', 'TimeoutError'); }, /model timeout/],
    [async () => new Response('bad json'), /JSON error/], [async () => json({ choices: [] }), /usage missing/],
  ] as const) {
    const ledger = budget(), model = new OpenAIModel({ env: config, budget: ledger, fetch: fetcher });
    await assert.rejects(model.complete(request), reason); assert.ok(ledger.spent > 0); assert.equal(ledger.reserved, 0);
  }
});
test('memo keeps supported facts and rounded prices; rejects invented prices, wrong outcomes and unsupported prose', () => {
  const final = { ...tier, price_usd: 1.23456, confidence: 0.98, details: { count: 5, max_offset_seconds: 12, spread: 1.1 } };
  const evidence = { time: '2026-06-01T12:00:00Z', other_pool: { price_usd: 829, reserve_usd: 26100, count: 12 } };
  const subject = { time: '2026-06-01T12:00:00Z', amount: '0.0104' };
  for (const memo of ['Priced at $1.23456 via nearest_trades.', 'Priced at $1.23 via nearest_trades. Observed 5 trades within 12 seconds.',
    'Priced at $1.23 via nearest_trades. Confidence: 98%. Event time: 2026-06-01T12:00:00Z.']) {
    assert.equal(guardMemo(memo, evidence, final, subject).memo, memo); assert.equal(guardMemo(memo, evidence, final, subject).replaced, false);
  }
  // Numbers that exist in the evidence but belong to another field, pool or event are rejected.
  for (const [memo, reason] of [['Priced at $1.23 via nearest_trades. Observed 12 trades within 5 seconds.', /trade count/],
    ['Priced at $1.23 via nearest_trades. Amount: 829.', /amount not this event/], ['Priced at $1.23 via nearest_trades. Spread: 12.', /spread/],
    ['Priced at $1.23 via nearest_trades. Confidence: 12%.', /confidence/]] as const) {
    const result = guardMemo(memo, evidence, final, subject); assert.equal(result.replaced, true, memo); assert.match(result.reason!, reason);
  }
  for (const memo of ['Priced at $999 via nearest_trades.', 'Priced at $5 via nearest_trades.', 'Priced at $1.23 via exact_trade.',
    'Could not determine: thin_evidence.', 'Priced at $1.23 via nearest_trades. No review required.',
    'Priced at $1.23 via nearest_trades. Event time: 2026-06-02T12:00:00Z.',
    'Priced at $1.23 via nearest_trades. Spread: 1.1. Spread: 1.1. Spread: 1.1.']) {
    const result = guardMemo(memo, evidence, final, subject); assert.equal(result.replaced, true, memo); assert.equal(result.memo, final.reason);
  }
  assert.deepEqual(memoNumbers('$1,234.50, 1.2e-6, 98%, 2026-06-01T12:00:00Z'), ['1,234.50', '1.2e-6', '98', '2026-06-01T12:00:00Z']);
});
test('range and refusal memos validate their outcome and formatted numbers', () => {
  const range = { ...tier, tier: 'candle_range' as const, result_type: 'range' as const, price_usd: null, band: [1, 3] as [number, number], mid_usd: 2 };
  assert.equal(guardMemo('Range $1.00 to $3.00 (mid $2.00) via candle_range.', {}, range).replaced, false);
  assert.equal(guardMemo('Range $3 to $1 (mid $2) via candle_range.', {}, range).replaced, true);
  const refused = { ...tier, tier: 'could_not_determine' as const, result_type: 'refusal' as const, price_usd: null, cause: 'not_indexed' as const };
  assert.equal(guardMemo('Could not determine: not_indexed.', {}, refused).replaced, false);
  assert.equal(guardMemo('Could not determine: no_market.', {}, refused).replaced, true);
});
test('fixtures with no recorded model exchanges fail clearly even if a key exists', async () => {
  await assert.rejects(plannerOptions('llm', 'test/fixtures'), /recorded model exchanges/);
  await assert.rejects(plannerOptions('invalid'), /fixed or llm/);
});
test('CLI fails before network work for unconfigured llm or missing offline exchanges', async t => {
  env(t, 'OPENAI_API_KEY', '');
  const args = ['--wallet', '22222222222222222222222222222222', '--from', '2026-06-01', '--to', '2026-06-02', '--planner', 'llm'];
  await assert.rejects(cli(args), /Set OPENAI_API_KEY/);
  await assert.rejects(cli([...args, '--fixtures', 'test/fixtures']), /recorded model exchanges/);
});
