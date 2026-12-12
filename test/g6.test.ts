import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { buildInputs, KINDS } from '../src/g6/inputs.ts';
import { collect, runTeacher, exportTeacher } from '../src/g6/teacher.ts';
import { score, markdown } from '../src/g6/score.ts';
import { predict, main as hosted } from '../src/g6/predict_openai.ts';
import { jsonl, hash, validCall } from '../src/g6/common.ts';
import type { Input, Split, Step, Prediction } from '../src/g6/common.ts';
import { HttpClient } from '../src/http.ts';
import { FixtureClient } from '../src/fixtures.ts';
import { ModelFailure, OpenAIModel } from '../src/llm.ts';
import { INVESTIGATION_TOOLS } from '../src/loop.ts';
import { parseInput } from '../src/parse.ts';
import { base58Encode } from '../src/seal.ts';
import { reply, refusal } from './fake-model.ts';
import { env, json } from './helpers.ts';
import { liveClient, liveInputs } from './live-helpers.ts';

const mint = base58Encode(Buffer.alloc(32, 7)), wallet = base58Encode(Buffer.alloc(32, 8));
const input: Input = { id: 'g6_' + '1'.repeat(24), mint, wallet, kind: 'csv_mint', text: `2026-06-01T12:00:00Z,${mint},10`, hard: false, row_id: 'test' };
const split: Split = { seed: 'test', train: [], heldout: [input.id], excluded: [] };
async function temp(t: any) {
  await mkdir('/tmp/sol7_tmp', { recursive: true });
  const dir = await mkdtemp('/tmp/sol7_tmp/g6-'); t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}
function fakeHttp(dir: string, record: string, ticker = false) {
  return new HttpClient({ cacheDir: join(dir, 'cache'), recordDir: record, now: () => Date.parse('2026-12-05T00:00:00Z'), sleep: async () => {},
    fetch: async (url, init) => {
      if (init?.body) {
        assert.equal(JSON.parse(String(init.body)).method, 'getAccountInfo');
        return json({ result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: {} } } } } });
      }
      const path = new URL(String(url)).pathname;
      if (path.endsWith('/coins/list')) return json([]);
      if (path.endsWith('/info')) return json({ data: { attributes: { symbol: 'G6' } } });
      if (path.endsWith('/search/pools') && ticker) return json({ data: [{ id: 'solana_TestPool',
        attributes: { name: 'G6 / SOL', address: 'TestPool', reserve_in_usd: '10000', pool_created_at: '2026-05-01T00:00:00Z' },
        relationships: { base_token: { data: { id: 'solana_' + mint } } } }] });
      if (path.includes('/ohlcv/')) return json({ data: { attributes: { ohlcv_list: [] } } });
      if (path.endsWith('/pools') || path.endsWith('/trades/range')) return json({ data: [] });
      throw new Error('Unscripted fake request: ' + path);
    } });
}

test('g6 real inputs are deterministic, parseable, cover every kind and split wallet/mint without overlap', async () => {
  const rows = gunzipSync(await readFile(new URL('./fixtures/g6_rows.jsonl.gz', import.meta.url))).toString('utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const first = buildInputs(rows), second = buildInputs([...rows].reverse()); assert.deepEqual(first, second);
  const byId = new Map(first.inputs.map(i => [i.id, i]));
  const train = first.split.train.map(id => byId.get(id)!), heldout = first.split.heldout.map(id => byId.get(id)!);
  for (const field of ['mint', 'wallet'] as const) {
    const seen = new Set(train.map(i => i[field])); assert.ok(heldout.every(i => !seen.has(i[field])));
  }
  for (const side of [train, heldout]) assert.deepEqual([...new Set(side.map(i => i.kind))].sort(), [...KINDS].sort());
  assert.ok(Math.abs(heldout.length / (train.length + heldout.length) - .12) < .02);
  const hard = first.inputs.filter(i => i.hard).length / first.inputs.length; assert.ok(hard > .2 && hard < .3);
  for (const i of first.inputs) {
    const parsed = parseInput(i.text); assert.equal(parsed.ok, true, i.text); if (!parsed.ok) continue;
    assert.equal(parsed.request.kind, i.kind.startsWith('quote_') ? 'quote' : i.kind.startsWith('csv_') ? 'csv' : 'transaction');
    if (i.kind.endsWith('ticker')) assert.ok(!('mint' in parsed.request));
    if (i.kind.includes('mint')) assert.equal((parsed.request as any).mint, i.mint);
  }
  assert.equal(first.inputs.length, rows.length);
  assert.equal(first.split.train.length + first.split.heldout.length + first.split.excluded.length, first.inputs.length);
  assert.equal(hash(JSON.stringify(first.split)), hash(JSON.stringify(second.split)));
});

test('g6 teacher records a fake fetch run, replays a fixture identically, resumes and exports exact chat/step lines', async t => {
  env(t, 'COINGECKO_API_KEY', 'g6-fake'); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/g6');
  const dir = await temp(t), record = join(dir, 'record'), runs = join(dir, 'runs'), out = join(dir, 'export');
  const http = fakeHttp(dir, record);
  assert.deepEqual(await runTeacher([input], split, runs, { http }), { saved: 1, skipped: 0 });
  const saved = JSON.parse(await readFile(join(runs, input.id + '.json'), 'utf8'));
  assert.equal(saved.result.tier.cause, 'no_market'); assert.equal(saved.result.model, undefined);
  const replay = await collect(input, new FixtureClient(record));
  assert.deepEqual(replay.chats, saved.chats); assert.deepEqual(replay.steps, saved.steps);
  const calls = http.calls;
  assert.deepEqual(await runTeacher([input], split, runs, { http }), { saved: 0, skipped: 1 }); assert.equal(http.calls, calls);
  const report = await exportTeacher([input], split, runs, out); assert.equal(report.heldout_chats, 1); assert.equal(report.heldout_steps, 6);
  const [line] = await jsonl(join(out, 'heldout.jsonl')), steps = await jsonl<Step>(join(out, 'steps_heldout.jsonl'));
  assert.deepEqual(Object.keys(line).sort(), ['messages', 'tools']); assert.deepEqual(line.tools, INVESTIGATION_TOOLS);
  assert.equal(JSON.parse(line.messages[1].content).input, input.text); assert.equal(JSON.parse(line.messages[1].content).parse_input.ok, true);
  assert.deepEqual(line.messages.slice(0, -1), steps.at(-1)!.messages);
  assert.equal(steps[0].expected.name, 'check_coverage_and_index');
  assert.equal(steps.at(-1)!.expected.name, 'finish'); assert.equal(steps.at(-1)!.expected.arguments.proposed_outcome.cause, 'no_market');
  for (const m of line.messages.filter((m: any) => m.role === 'assistant')) assert.ok(validCall(m, line.tools));
  assert.ok(!JSON.stringify(line).includes('raw_rows')); assert.equal((await jsonl(join(out, 'train.jsonl'))).length, 0);
  await assert.rejects(runTeacher([{ ...input, text: input.text + 'changed' }], split, runs, { http }), /Saved input changed/);
});

test('g6 triage uses the real prompt, initial candidates and match_row schema; phases have independent finish tools', async t => {
  env(t, 'COINGECKO_API_KEY', 'g6-fake'); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/g6');
  const dir = await temp(t), i = { ...input, text: '2026-06-01T12:00:00Z,G6,10', kind: 'csv_ticker' };
  const result = await collect(i, fakeHttp(dir, join(dir, 'record'), true));
  assert.deepEqual(result.chats.map(c => c.phase), ['triage', 'investigation']);
  const triage = result.chats[0]; assert.match(triage.messages[0].content!, /^Resolve input identity only\./);
  const user = JSON.parse(triage.messages[1].content!); assert.equal(user.input, i.text); assert.ok(user.candidates.length);
  assert.equal(result.steps[0].expected.name, 'match_row');
  assert.deepEqual(Object.keys(result.steps[0].expected.arguments).sort(), ['mints', 'reason']);
  assert.ok(!JSON.stringify(result.steps[0].expected.arguments).includes('time'));
  assert.ok(triage.tools.find(t => t.function.name === 'finish').function.parameters.properties.mint);
  assert.equal(result.chats[1].messages[0].role, 'system');
  assert.deepEqual(result.steps.map(s => s.step), result.steps.map((_, n) => n));
});

test('g6 ambiguous ticker quote ends with the triage mint-null finish, without an invented investigation', async () => {
  const result = await collect({ ...input, text: liveInputs.llm_ticker_quote, kind: 'quote_ticker' }, liveClient('llm_ticker_quote'));
  assert.equal(result.result.tier.cause, 'ambiguous_input'); assert.equal(result.chats.length, 1);
  assert.equal(result.steps.at(-1)!.expected.arguments.mint, null);
  assert.ok(!('proposed_outcome' in result.steps.at(-1)!.expected.arguments));
});

test('g6 incomplete exports fail unless explicitly partial; zero limit does not fetch', async t => {
  const dir = await temp(t);
  await assert.rejects(exportTeacher([input], split, dir, join(dir, 'out')), /missing/);
  assert.equal((await exportTeacher([input], split, dir, join(dir, 'out'), true)).missing.length, 1);
  const http = { calls: 0, cg: async () => { throw new Error('must not fetch'); }, rpc: async () => { throw new Error('must not fetch'); } };
  assert.deepEqual(await runTeacher([input], split, dir, { limit: 0, http }), { saved: 0, skipped: 0 });
});

test('g6 collection continues after a failed id and retries it without redoing completed inputs', async t => {
  env(t, 'COINGECKO_API_KEY', 'g6-fake'); env(t, 'SOLANA_RPC_URL', 'https://rpc.invalid/g6');
  const dir = await temp(t), runs = join(dir, 'runs'), http = fakeHttp(dir, join(dir, 'record'));
  const second = { ...input, id: 'g6_' + '2'.repeat(24) }, both = { ...split, heldout: [input.id, second.id] };
  const cg = http.cg.bind(http); let fail = true;
  http.cg = async (...args) => { if (fail) { fail = false; throw new Error('test evidence failure'); } return cg(...args); };
  const first = await runTeacher([input, second], both, runs, { http });
  assert.equal(first.saved, 1); assert.equal(first.failed?.[0].id, input.id);
  assert.equal(JSON.parse(await readFile(join(runs, 'errors', input.id + '.json'), 'utf8')).error, 'test evidence failure');
  assert.deepEqual(await runTeacher([input, second], both, runs, { http }), { saved: 1, skipped: 1 });
  await assert.rejects(readFile(join(runs, 'errors', input.id + '.json')), (e: any) => e.code === 'ENOENT');
});

function step(n: number, name: string, args: any, kind = 'csv_mint'): Step {
  return { id: input.id, step: n, kind, phase: 'investigation', messages: [{ role: 'user', content: 'evidence' }], tools: INVESTIGATION_TOOLS,
    force_finish: false, expected: { name, arguments: { reason: 'teacher reason', ...args } } };
}
const prediction = (s: Step, message = reply(s.expected.name, s.expected.arguments).message, latency_ms = 10): Prediction => ({ id: s.id, step: s.step, message, latency_ms });
test('g6 scoring includes missing and malformed calls, strict schemas, normalized args, cause and nearest-rank p90', () => {
  const steps = [step(0, 'fetch_trades', { window_seconds: 60 }), step(1, 'fetch_trades', { window_seconds: 300 }),
    step(2, 'finish', { proposed_outcome: refusal, memo: 'Could not determine: not_indexed.' }, 'quote_ticker'), step(3, 'fetch_candles', {})];
  const preds = [prediction(steps[0], reply('fetch_trades', { window_seconds: 60, reason: 'different prose' }).message, 10),
    prediction(steps[1], reply('fetch_trades', { window_seconds: '300' }).message, 20),
    prediction(steps[2], reply('finish', { proposed_outcome: refusal, memo: 'Different memo.' }).message, 100)];
  const report = score(steps, preds), m = report.overall;
  assert.equal(m.steps, 4); assert.equal(m.missing, 1); assert.equal(m.valid_call, .5); assert.equal(m.same_tool, .5); assert.equal(m.same_arguments, .5);
  assert.equal(m.finish_cause, 1); assert.equal(m.finish_outcome, 1); assert.equal(m.mean_latency_ms, 130 / 3); assert.equal(m.p90_latency_ms, 100);
  assert.equal(report.by_kind.quote_ticker.same_arguments, 1); assert.match(markdown(report), /Finish cause/);
  assert.throws(() => score(steps, [...preds, preds[0]]), /Duplicate prediction/);
  assert.throws(() => score(steps, [{ ...preds[0], step: 99 }]), /Unknown prediction/);
  assert.throws(() => score(steps, [{ ...preds[0], latency_ms: -1 }]), /Invalid latency/);
});

test('g6 valid-call scorer rejects schema violations, unknown tools, prose-only and multiple calls', () => {
  const s = step(0, 'fetch_trades', { window_seconds: 60 });
  const multiple = reply('fetch_candles', {}).message; multiple.tool_calls!.push(...multiple.tool_calls!);
  const invalid = [reply('unknown', {}).message, reply('fetch_trades', { window_seconds: 90 }).message,
    reply('fetch_trades', { window_seconds: 60, extra: true }).message, reply('fetch_trades', { window_seconds: 60, reason: '' }).message,
    { role: 'assistant' as const, content: 'fetch_trades' }, multiple,
    reply('finish', { memo: 'x', proposed_outcome: { ...refusal, price_usd: '2' } }).message];
  for (const message of invalid) assert.equal(score([s], [prediction(s, message)]).overall.valid_call, 0);
  s.force_finish = true; assert.equal(score([s], [prediction(s)]).overall.valid_call, 0);
});

test('g6 finish cause is not awarded for a wrong refusal or price outcome', () => {
  const s = step(0, 'finish', { proposed_outcome: refusal, memo: 'x' });
  const result = score([s], [prediction(s, reply('finish', { proposed_outcome: { ...refusal, cause: 'thin_evidence' }, memo: 'x' }).message)]);
  assert.equal(result.overall.finish_cause, 0); assert.equal(result.overall.finish_outcome, 0);
  const price = step(1, 'finish', { proposed_outcome: { ...refusal, tier: 'nearest_trades', result_type: 'point', cause: null, price_usd: 2 }, memo: 'x' });
  const wrong = score([price], [prediction(price, reply('finish', { proposed_outcome: { ...price.expected.arguments.proposed_outcome, price_usd: 999 }, memo: 'x' }).message)]);
  assert.equal(wrong.overall.finish_cause, 1); assert.equal(wrong.overall.finish_outcome, 0); assert.equal(wrong.overall.same_arguments, 0);
});

test('g6 hosted arm sends the saved prefix/tools through OpenAIModel, limits and resumes without repeated fetches', async t => {
  const dir = await temp(t), out = join(dir, 'preds.jsonl'); let calls = 0;
  const steps = [step(0, 'fetch_candles', {}), step(1, 'finish', { proposed_outcome: refusal, memo: 'x' })]; steps[1].force_finish = true;
  const model = new OpenAIModel({ env: { OPENAI_API_KEY: 'test-secret', OPENAI_MODEL: 'test', OPENAI_INPUT_USD_PER_M: '1', OPENAI_OUTPUT_USD_PER_M: '1', COST_CAP_USD: '1' },
    budget: { spent: 0, reserved: 0, stopped: false }, fetch: async (_url, init) => {
      const body = JSON.parse(String(init!.body)); assert.deepEqual(body.messages, steps[calls].messages); assert.deepEqual(body.tools, steps[calls].tools);
      assert.equal(body.parallel_tool_calls, false);
      assert.deepEqual(body.tool_choice, calls ? { type: 'function', function: { name: 'finish' } } : 'auto');
      return json({ choices: [{ message: prediction(steps[calls++]).message }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    } });
  const file = join(dir, 'steps.jsonl'); await writeFile(file, steps.map(s => JSON.stringify(s)).join('\n'));
  assert.deepEqual(await hosted(['--steps', file, '--out', out, '--limit', '1'], { model }), { written: 1, skipped: 0 });
  assert.deepEqual(await predict(steps, out, model), { written: 1, skipped: 1 });
  assert.deepEqual(await predict(steps, out, model), { written: 0, skipped: 2 }); assert.equal(calls, 2);
  const preds = await jsonl<Prediction>(out); assert.equal(score(steps, preds).overall.same_arguments, 1);
  assert.ok(preds.every(p => p.latency_ms >= 0 && p.message.role === 'assistant'));
});

test('g6 hosted cap leaves a step resumable and failed attempts remain scoreable', async t => {
  const dir = await temp(t), out = join(dir, 'preds.jsonl'), steps = [step(0, 'fetch_candles', {})];
  await assert.rejects(predict(steps, out, { complete: async () => { throw new ModelFailure('cost cap reached'); } }), /cost cap/);
  await predict(steps, out, { complete: async () => { throw new ModelFailure('model timeout', .001, 12); } });
  const preds = await jsonl<Prediction>(out); assert.equal(preds[0].error, 'model timeout'); assert.equal(score(steps, preds).overall.valid_call, 0);
});

test('g6 Qwen native tool parser runs with system Python, preserves multiple calls and never repairs invalid calls', () => {
  const result = spawnSync('python3', ['-B', '-c', `
import importlib.util, json
spec = importlib.util.spec_from_file_location('qlora', 'g6/qlora.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
p = m.parse_tool_calls
call = '<tool_call>' + json.dumps({'name':'fetch_trades','arguments':{'reason':'inspect','window_seconds':60}}) + '</tool_call>'
good = p(call); assert good['tool_calls'][0]['function']['name'] == 'fetch_trades'
assert json.loads(good['tool_calls'][0]['function']['arguments'])['window_seconds'] == 60
assert len(p(call + call)['tool_calls']) == 2
ended = p(call + '<|im_end|>'); assert ended['content'] is None and len(ended['tool_calls']) == 1
assert not p(call + '<tool_call>{').get('tool_calls')
for bad in ['hello', '<tool_call>{bad}</tool_call>', '<tool_call>{"name":"x"}</tool_call>', '<tool_call>{', '<think>' + call]:
    assert not p(bad).get('tool_calls'), bad
assert len(p('<think>' + call + '</think>' + call)['tool_calls']) == 1
assert 'torch' not in __import__('sys').modules
print('parser checks passed')
`], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /parser checks passed/);
});
