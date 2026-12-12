import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { AnthropicModel, OpenAIModel, anthropicRequest, assertPublicModelUrl, localBaseUrl, ownModel } from '../src/llm.ts';
import { INVESTIGATION_TOOLS, SYSTEM_PROMPT } from '../src/loop.ts';
import { createHandler } from '../api/ask.ts';
import { walletModel } from '../api/run.ts';
import { env, json } from './helpers.ts';

const rates = { OPENAI_INPUT_USD_PER_M: '1', OPENAI_OUTPUT_USD_PER_M: '2', COST_CAP_USD: '1' };
const budget = () => ({ spent: 0, reserved: 0, stopped: false });
const start = [{ role: 'system' as const, content: SYSTEM_PROMPT }, { role: 'user' as const, content: '{"kind":"receipt"}' }];
const finishUse = { type: 'tool_use', id: 'toolu_1', name: 'finish', input: { reason: 'done' } };
const anthropicReply = (content: unknown[], usage = { input_tokens: 100, cache_read_input_tokens: 20, output_tokens: 30 }) =>
  json({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-4-5', content, stop_reason: 'tool_use', usage });

test('Anthropic adapter speaks the Messages API: system, input_schema tools, one call, usage and redaction', async () => {
  const calls: Array<{ url: string; headers: any; body: any }> = [], ledger = budget();
  const model = new AnthropicModel({ key: 'sk-ant-request-only', model: 'claude-haiku-4-5', env: rates, budget: ledger, fetch: async (url, init) => {
    calls.push({ url: String(url), headers: init!.headers, body: JSON.parse(String(init!.body)) });
    return anthropicReply([{ type: 'text', text: 'echo sk-ant-request-only' }, finishUse]);
  } });
  const result = await model.complete({ event_id: 'a', tools: INVESTIGATION_TOOLS,
    messages: [...start, { role: 'user', content: 'note sk-ant-request-only' }] });
  const [{ url, headers, body }] = calls;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(headers['x-api-key'], 'sk-ant-request-only'); assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.equal(headers.authorization, undefined);
  assert.equal(body.system, SYSTEM_PROMPT); assert.equal(body.max_tokens, 2048); assert.equal(body.output_config, undefined);
  assert.deepEqual(body.tool_choice, { type: 'auto', disable_parallel_tool_use: true });
  assert.deepEqual(body.tools[0], { name: INVESTIGATION_TOOLS[0].function.name, description: INVESTIGATION_TOOLS[0].function.description,
    input_schema: INVESTIGATION_TOOLS[0].function.parameters });
  // Consecutive user messages merge into one turn and the request body never carries the key.
  assert.equal(body.messages.length, 1); assert.deepEqual(body.messages[0].content.map((b: any) => b.type), ['text', 'text']);
  assert.ok(!JSON.stringify(body).includes('sk-ant-request-only'));
  assert.deepEqual(result.message.tool_calls, [{ id: 'toolu_1', type: 'function', function: { name: 'finish', arguments: '{"reason":"done"}' } }]);
  assert.deepEqual(result.usage, { prompt_tokens: 120, completion_tokens: 30 });
  assert.equal(result.cost_usd, (120 * 1 + 30 * 2) / 1e6); assert.equal(ledger.spent, result.cost_usd); assert.equal(ledger.reserved, 0);
  assert.ok(!JSON.stringify(result).includes('sk-ant-request-only'));
});

test('Anthropic replays its own content blocks unchanged and turns tool results into leading tool_result blocks', async () => {
  const bodies: any[] = [];
  const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc' };
  const model = new AnthropicModel({ key: 'sk-ant-replay-key', model: 'claude-sonnet-5-5', env: rates, budget: budget(), fetch: async (_url, init) => {
    bodies.push(JSON.parse(String(init!.body))); return anthropicReply([thinking, finishUse]);
  } });
  const first = await model.complete({ event_id: 'a', tools: INVESTIGATION_TOOLS, messages: start });
  await model.complete({ event_id: 'a', tools: INVESTIGATION_TOOLS, forceFinish: true, messages: [...start, first.message,
    { role: 'tool', tool_call_id: 'toolu_1', content: '{"ok":true}' }, { role: 'user', content: 'finish required' }] });
  assert.deepEqual(bodies[0].output_config, { effort: 'low' });
  const [, assistant, user] = bodies[1].messages;
  assert.deepEqual(assistant, { role: 'assistant', content: [thinking, finishUse] });
  assert.deepEqual(user.content, [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"ok":true}' },
    { type: 'text', text: 'finish required' }, { type: 'text', text: 'Tool budget reached: call finish now.' }]);
  assert.deepEqual(bodies[1].tool_choice, { type: 'auto', disable_parallel_tool_use: true });
});

test('Anthropic history without recorded blocks, refusals and malformed replies fail safely', async () => {
  const request = anthropicRequest('claude-haiku-4-5', { event_id: 'x', tools: [], messages: [...start,
    { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name: 'finish', arguments: 'not json' } }] }] }, 100);
  assert.deepEqual(request.messages[1].content, [{ type: 'tool_use', id: 't', name: 'finish', input: {} }]);
  for (const [response, reason] of [
    [anthropicReply([{ type: 'text', text: 'no' }]).clone(), null],
    [json({ type: 'message', role: 'assistant', content: [], stop_reason: 'refusal', usage: { input_tokens: 5, output_tokens: 0 } }), /declined/],
    [json({ type: 'error', error: { message: 'k' } }, 401), /HTTP 401/],
    [json({ type: 'message', role: 'assistant', content: [] }), /usage missing/],
  ] as const) {
    const ledger = budget(), model = new AnthropicModel({ key: 'sk-ant-error-key', model: 'claude-haiku-4-5', env: rates, budget: ledger, fetch: async () => response });
    if (!reason) { assert.equal((await model.complete({ event_id: 'x', tools: [], messages: start })).message.content, 'no'); continue; }
    await assert.rejects(model.complete({ event_id: 'x', tools: [], messages: start }), reason); assert.ok(ledger.spent > 0); assert.equal(ledger.reserved, 0);
  }
  assert.throws(() => new AnthropicModel({ model: 'claude-haiku-4-5', env: rates }), /Anthropic API key/);
});

test('Gemini uses its OpenAI-compatible endpoint with a bearer key, forced tool use and its own or fallback rates', async () => {
  let seen: any;
  const model = ownModel({ provider: 'gemini', key: 'gm-key', model: 'gemini-2.5-flash', env: { ...rates, GEMINI_OUTPUT_USD_PER_M: '4' }, budget: budget(),
    fetch: async (url, init) => { seen = { url: String(url), headers: init!.headers, body: JSON.parse(String(init!.body)) };
      return json({ choices: [{ message: { role: 'assistant', content: 'gm-key leaked' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }); } });
  const result = await model.complete({ event_id: 'g', tools: INVESTIGATION_TOOLS, messages: start, forceFinish: true });
  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(seen.headers.authorization, 'Bearer gm-key');
  assert.equal(seen.body.tool_choice, 'required'); assert.equal(seen.body.max_tokens, 2048); assert.equal(seen.body.reasoning_effort, 'low');
  assert.equal(seen.body.parallel_tool_calls, undefined); assert.equal(seen.body.max_completion_tokens, undefined);
  assert.equal(result.cost_usd, (10 * 1 + 5 * 4) / 1e6); assert.equal(result.message.content, '[redacted] leaked');
  assert.throws(() => ownModel({ provider: 'gemini', key: '', model: 'gemini-2.5-pro' }), /Gemini API key/);
  assert.throws(() => ownModel({ provider: 'gemini', key: 'gm-test-key', model: 'gemini-2.5-pro', env: {} }), /GEMINI_INPUT_USD_PER_M/);
});

test('local OpenAI-compatible servers: validated base URL, optional key, free by default, never the server key', async t => {
  env(t, 'OPENAI_API_KEY', 'server-key-must-not-leave');
  for (const bad of ['', 'localhost:11434', 'ftp://host/v1', 'http://user:pw@host/v1', 'http://host/v1?key=1', 'not a url'])
    assert.throws(() => localBaseUrl(bad), /base_url/);
  assert.equal(localBaseUrl(' http://localhost:11434/v1/ '), 'http://localhost:11434/v1');
  const seen: any[] = [];
  const fetcher = async (url: any, init: any) => { seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return json({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'finish', arguments: '{}' } }] } }],
      usage: { prompt_tokens: 50, completion_tokens: 5 } }); };
  const keyless = ownModel({ provider: 'local', key: '', model: 'qwen3:8b', baseUrl: 'http://localhost:11434/v1', env: {}, fetch: fetcher, budget: budget() });
  const reply = await keyless.complete({ event_id: 'l', tools: INVESTIGATION_TOOLS, messages: start, forceFinish: true });
  assert.equal(seen[0].url, 'http://localhost:11434/v1/chat/completions'); assert.equal(seen[0].headers.authorization, undefined);
  assert.equal(seen[0].body.tool_choice, 'auto'); assert.equal(reply.cost_usd, 0); assert.equal(reply.message.tool_calls?.[0].function.name, 'finish');
  assert.ok(!JSON.stringify(seen).includes('server-key-must-not-leave'));
  await ownModel({ provider: 'local', key: 'lm-key', model: 'm', baseUrl: 'http://127.0.0.1:1234/v1', env: {}, fetch: fetcher, budget: budget() })
    .complete({ event_id: 'l', tools: [], messages: start });
  assert.equal(seen[1].headers.authorization, 'Bearer lm-key');
  assert.throws(() => ownModel({ provider: 'local', key: '', model: 'm', env: {} }), /base_url/);
  assert.throws(() => ownModel({ provider: 'mistral', key: 'sk-request-only', model: 'm' }), /Use provider/);
});

test('OpenAI keeps reasoning_effort for current models and drops it for GPT-4-era models', async () => {
  const bodies: any[] = [];
  const fetcher = async (_url: any, init: any) => { bodies.push(JSON.parse(init.body));
    return json({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }); };
  for (const name of ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-5.6-luna'])
    await new OpenAIModel({ key: 'sk-openai-test', model: name, env: rates, fetch: fetcher, budget: budget() }).complete({ event_id: 'o', tools: [], messages: start });
  assert.deepEqual(bodies.map(b => b.reasoning_effort), [undefined, undefined, 'none']);
  assert.ok(bodies.every(b => b.max_completion_tokens === 512 && b.parallel_tool_calls === false));
});

test('hosted servers only reach public https model servers', async () => {
  const resolve = (address: string) => (async () => [{ address, family: address.includes(':') ? 6 : 4 }]) as any;
  for (const url of ['http://example.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.1.2.3/v1', 'https://[::1]/v1',
    'https://[::ffff:7f00:1]/v1', 'https://169.254.169.254/v1', 'https://ollama.local/v1'])
    await assert.rejects(assertPublicModelUrl(url, resolve('93.184.216.34')), /public https|resolves/, url);
  await assert.rejects(assertPublicModelUrl('https://rebind.example/v1', resolve('192.168.1.5')), /public https/);
  await assert.rejects(assertPublicModelUrl('https://nx.example/v1', (async () => { throw new Error('ENOTFOUND'); }) as any), /resolves/);
  await assertPublicModelUrl('https://models.example/v1', resolve('93.184.216.34'));
});

test('ask API accepts x-model-key with a provider, keeps x-openai-key, and redacts the request key', async t => {
  env(t, 'OPENAI_API_KEY', 'server-must-not-be-used');
  for (const [name, value] of Object.entries(rates)) env(t, name, value);
  let deps: any;
  const call = async (body: any, headers: any = {}, hosted = false) => {
    const handler = createHandler(async (_text, d) => { deps = d; return { echo: headers['x-model-key'] ?? headers['x-openai-key'] ?? null } as any; }, hosted);
    const req = Object.assign(Readable.from([]), { method: 'POST', body, headers }); let status = 0, output = '';
    const res: any = { writeHead(n: number) { status = n; return this; }, end(text = '') { output += text; } };
    deps = undefined; await handler(req as any, res); return { status, body: JSON.parse(output) };
  };
  const anthropic = await call({ text: 'Mint', provider: 'anthropic', model: 'claude-haiku-4-5' }, { 'x-model-key': 'sk-ant-secret' });
  assert.equal(anthropic.status, 200); assert.equal(deps.planner, 'llm'); assert.ok(deps.model instanceof AnthropicModel);
  assert.deepEqual(anthropic.body, { echo: '[redacted]' });
  const legacy = await call({ text: 'Mint', model: 'gpt-4.1-mini' }, { 'x-openai-key': 'sk-legacy' });
  assert.equal(legacy.status, 200); assert.ok(deps.model instanceof OpenAIModel); assert.deepEqual(legacy.body, { echo: '[redacted]' });
  assert.deepEqual((await call({ text: 'Mint' }, { 'x-openai-key': 'sk-legacy' })).body, { error: 'Set model when using x-openai-key' });
  assert.deepEqual((await call({ text: 'Mint', provider: 'gemini' }, { 'x-model-key': 'sk-request-only' })).body, { error: 'Set model when using your own model key' });
  assert.match((await call({ text: 'Mint', provider: 'cohere', model: 'm' }, { 'x-model-key': 'sk-request-only' })).body.error, /^Use provider/);
  const local = await call({ text: 'Mint', provider: 'local', model: 'qwen3:8b', base_url: 'http://localhost:11434/v1' });
  assert.equal(local.status, 200); assert.equal(deps.planner, 'llm');
  assert.match((await call({ text: 'Mint', provider: 'local', model: 'm', base_url: 'http://localhost:11434/v1' }, {}, true)).body.error, /cannot reach your localhost/);
  assert.match((await call({ text: 'Mint', provider: 'local', model: 'm' })).body.error, /base_url/);
  assert.equal((await call({ text: 'Mint', planner: 'fixed', provider: 'anthropic', model: 'm' }, { 'x-model-key': 'sk-request-only' })).status, 200);
  assert.equal(deps.planner, 'fixed');
});

test('each HTTP model request gets its own cost budget: an exhausted OpenAI caller never blocks a later Local or OpenAI caller', async t => {
  for (const [name, value] of Object.entries({ OPENAI_INPUT_USD_PER_M: '1', OPENAI_OUTPUT_USD_PER_M: '1', COST_CAP_USD: '0.01' })) env(t, name, value);
  const realFetch = globalThis.fetch; t.after(() => { globalThis.fetch = realFetch; });
  const seen: string[] = [];
  // The first reply bills 20,000 prompt tokens ($0.02), over the $0.01 cap; every later reply is tiny.
  globalThis.fetch = (async (url: any) => { seen.push(String(url));
    return json({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: seen.length === 1 ? 20_000 : 10, completion_tokens: 1 } }); }) as typeof fetch;
  const ask = { event_id: 'budget', tools: [], messages: [{ role: 'user' as const, content: 'x' }] };
  const twice = async (model: any) => { const outcome = async () => { try { return (await model.complete(ask)).message.content; } catch (error) { return (error as Error).message; } };
    return { first: await outcome(), second: await outcome() }; };
  const handler = createHandler(async (_text, deps: any) => twice(deps.model) as any);
  const call = async (body: any, headers: any = {}) => {
    const req = Object.assign(Readable.from([]), { method: 'POST', body, headers }); let output = '';
    await handler(req as any, { writeHead() { return this; }, end(text = '') { output += text; } } as any); return JSON.parse(output);
  };
  const openai = 'https://api.openai.com/v1/chat/completions', local = 'http://localhost:11434/v1/chat/completions';
  // The first caller spends its whole cap, so its own second call stops before the network.
  assert.deepEqual(await call({ text: 'Mint', provider: 'openai', model: 'gpt-4.1-mini' }, { 'x-model-key': 'sk-first-caller' }), { first: 'ok', second: 'cost cap reached' });
  // A keyless Local caller and a fresh OpenAI caller on the same warm instance still reach their models.
  assert.deepEqual(await call({ text: 'Mint', provider: 'local', model: 'qwen3:8b', base_url: 'http://localhost:11434/v1' }), { first: 'ok', second: 'ok' });
  assert.deepEqual(await call({ text: 'Mint', provider: 'openai', model: 'gpt-4.1-mini' }, { 'x-model-key': 'sk-second-caller' }), { first: 'ok', second: 'ok' });
  assert.deepEqual(seen, [openai, local, local, openai, openai]);
  // Wallet runs build their model the same way: one exhausted run leaves the next run's budget untouched.
  seen.length = 0;
  assert.deepEqual(await twice(walletModel('sk-wallet-one', 'gpt-4.1-mini')), { first: 'ok', second: 'cost cap reached' });
  assert.deepEqual(await twice(walletModel('sk-wallet-two', 'gpt-4.1-mini')), { first: 'ok', second: 'ok' });
  assert.deepEqual(seen, [openai, openai, openai]);
});
