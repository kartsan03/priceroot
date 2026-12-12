import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FixtureClient } from '../src/fixtures.ts';
import { ModelFailure, ModelReplayError, OpenAIModel, plannerOptions } from '../src/llm.ts';
import { run as versionedRun } from '../src/run.ts';
import { comparePlanners } from '../src/compare.ts';
import { fakeModel, reply } from './fake-model.ts';
import { extraction, recorded, temp, recording } from './helpers.ts';

const sample = recorded[0], options = { wallet: sample.wallet, from: '2026-11-04', to: '2026-12-04' };
async function setup() {
  const http = new FixtureClient(recording), coins = await http.cg('/coins/list', { include_platform: true });
  return { http, extraction: extraction({ events: [sample.event], coins, trades: sample.wallet_trades }) };
}
test('shuffled speculative windows and skipped checks produce identical deterministic tiers', async () => {
  const fixed = await run(options, await setup());
  for (const mode of ['shuffle', 'skip'] as const) {
    const llm = await run(options, { ...await setup(), planner: 'llm', model: fakeModel(mode) });
    assert.deepEqual(llm.rows[0].tier, fixed.rows[0].tier);
    const row = llm.rows[0]; assert.ok(row.model!.validator_added_checks.includes('fetch_trades:60'));
    assert.ok(row.trace.some(t => t.result.message === 'rule check added: fetch_trades:60'));
    assert.ok(row.trace.some(t => t.result.reason === 'Inspect the available public evidence.'));
    assert.equal(comparePlanners(fixed.rows, llm.rows).decision_differences, 0);
    assert.ok(row.model!.exchanges.length <= 7);
    const sent = JSON.stringify(row.model!.exchanges.flatMap(e => e.messages));
    assert.ok(!sent.includes('raw_rows')); assert.ok(!sent.includes('"role":"system"'));
    assert.equal(row.model!.agreement, true);
  }
});
test('tool budget forces finish and repetition cannot bypass the validator or refetch cached tools', async () => {
  const deps = await setup(), llm = await run(options, { ...deps, planner: 'llm', model: fakeModel('repeat') });
  const row = llm.rows[0]; assert.equal(row.model!.exchanges.length, 7);
  assert.equal(row.model!.exchanges[6].force_finish, true); assert.equal(row.model!.agreement, false);
  assert.equal(row.trace.filter(t => t.tool === 'trades_near' && t.input.half === 1800).length, 1);
  assert.ok(row.trace.some(t => t.result.message === 'tool budget reached; finish forced'));
  assert.equal(row.tier.tier, 'exact_trade');
});
test('malformed calls and model failures fall back for the event with reasons and usage retained', async () => {
  const malformed = [reply('unknown', {}), reply('fetch_trades', { window_seconds: 90 }), reply('finish', { memo: '' })];
  const invalidJson = reply('fetch_candles', {}); invalidJson.message.tool_calls![0].function.arguments = '{'; malformed.push(invalidJson);
  for (const response of malformed) {
    const result = await run(options, { ...await setup(), planner: 'llm', model: { complete: async () => response } });
    assert.equal(result.rows[0].tier.tier, 'exact_trade');
    assert.match(result.rows[0].model!.fallback!, /malformed/);
    assert.equal(result.rows[0].model!.prompt_tokens, 100);
  }
  const failed = await run(options, { ...await setup(), planner: 'llm', model: { complete: async () => { throw new ModelFailure('model timeout', 0.001, 12); } } });
  assert.equal(failed.rows[0].model!.fallback, 'model timeout'); assert.equal(failed.rows[0].model!.cost_usd, 0.001);
});
test('cost cap leaves all remaining events with fixed decisions and no model HTTP calls', async () => {
  const deps = await setup(); deps.extraction.events.push({ ...sample.event, id: 'another-event' }); let calls = 0;
  const model = new OpenAIModel({ env: { OPENAI_API_KEY: 'test-key', OPENAI_MODEL: 'explicit-test', OPENAI_INPUT_USD_PER_M: '1', OPENAI_OUTPUT_USD_PER_M: '1', COST_CAP_USD: '0' },
    budget: { spent: 0, reserved: 0, stopped: false }, fetch: async () => { calls++; throw new Error('must never call'); } });
  const result = await run(options, { ...deps, planner: 'llm', model });
  assert.equal(result.rows.length, 2); assert.equal(calls, 0);
  assert.ok(result.rows.every(r => r.tier.tier === 'exact_trade' && r.model!.fallback === 'cost cap reached'));
});
test('model recordings replay offline and mismatched or missing events fail', async t => {
  const dir = await temp(t), before = await run(options, { ...await setup(), planner: 'llm', model: fakeModel('shuffle'), recordDir: dir });
  const recordings = JSON.parse(await readFile(join(dir, 'model.json'), 'utf8'));
  const exchanges = Object.values(recordings)[0] as any[];
  assert.equal(exchanges.length, 7); assert.equal(exchanges.flatMap(e => e.messages).filter(m => m.role === 'user').length, 1);
  assert.ok(exchanges.every(e => e.reply.usage && e.reply.cost_usd >= 0 && e.reply.latency_ms >= 0));
  const planner = await plannerOptions('llm', dir), after = await run(options, { ...await setup(), ...planner });
  assert.deepEqual(after.rows[0].tier, before.rows[0].tier); assert.deepEqual(after.rows[0].model, before.rows[0].model);
  const mismatch = await setup(); mismatch.extraction.events[0] = { ...sample.event, amount: '987654321' };
  await assert.rejects(run(options, { ...mismatch, ...await plannerOptions('llm', dir) }), ModelReplayError);
});
test('wrong proposed outcome is counted as disagreement and wrong memo replaced', async () => {
  const response = reply('finish', { proposed_outcome: { tier: 'nearest_trades', result_type: 'point', price_usd: 999, band: null, mid_usd: null, cause: null },
    memo: 'Priced at $999 via nearest_trades.' });
  const result = await run(options, { ...await setup(), planner: 'llm', model: { complete: async () => response } });
  assert.equal(result.rows[0].model!.agreement, false); assert.equal(result.rows[0].model!.memo_replaced, true);
  assert.equal(result.rows[0].decision.reason, result.rows[0].tier.reason);
});

function run(options: Parameters<typeof versionedRun>[0], deps?: Parameters<typeof versionedRun>[1]) { return versionedRun({ ...options, method: 'v1' }, deps); }
