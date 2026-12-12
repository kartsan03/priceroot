import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ask } from '../ask.ts';
import { HttpClient, redact } from '../http.ts';
import type { DataClient } from '../http.ts';
import { FixtureClient } from '../fixtures.ts';
import { ModelReplayError } from '../llm.ts';
import type { Message, ModelClient, ModelRequest } from '../llm.ts';
import { outcome } from '../loop.ts';
import { teacherTrace } from '../export_traces.ts';
import { createDataTools } from '../tools/index.ts';
import { resolveTier } from '../tiers.ts';
import { jsonl, lines, save, limit, validCall } from './common.ts';
import type { Input, Split, Step } from './common.ts';

type Chat = { phase: string; messages: Message[]; tools: any[] };
type Saved = { input: Input; result: Awaited<ReturnType<typeof ask>>; chats: Chat[]; steps: Step[] };
type Choice = { name: string; arguments: Record<string, any> };
const reason = 'Execute the deterministic evidence check.';
function message(choice: Choice, id: string): Message {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: {
    name: choice.name, arguments: JSON.stringify({ reason, ...choice.arguments }) } }] };
}
async function plans(result: Saved['result'], http: DataClient) {
  const parsed = result.parsed, signature = parsed.ok && 'signature' in parsed.request ? parsed.request.signature : undefined;
  const triage: Choice[] = result.trace.filter(t => t.tool === 'match_row').map(t => ({ name: 'match_row', arguments: { mints: t.input.mints } }));
  triage.push({ name: 'finish', arguments: { mint: result.mint } });
  const investigation: Choice[] = [];
  if (result.rows.length) {
    const event = result.rows[0].event, coins = await http.cg('/coins/list', { include_platform: 'true' });
    const tools = createDataTools(http, result.wallet ?? '', event, { events: [event], trades: [], transfers: [], coins,
      complete: true, warnings: [], from: event.time, to: event.time }, []);
    // Observe the canonical resolver's public calls, not nested cache fills or post-finish quote-source work.
    const chosen = await resolveTier(event, [], { ...tools,
      scaled_amount_check: async (...args) => {
        const scale = await tools.scaled_amount_check(...args);
        if (scale.status !== 'ok') investigation.push({ name: 'scaled_amount_check', arguments: {} });
        return scale;
      },
      counter_leg: () => { if (signature) investigation.push({ name: 'counter_leg', arguments: {} }); return tools.counter_leg(); },
      token_profile: mint => { investigation.push({ name: 'check_coverage_and_index', arguments: {} }); return tools.token_profile(mint); },
      price_at: (mint, time) => { investigation.push({ name: 'fetch_candles', arguments: {} }); return tools.price_at(mint, time); },
      trades_near: (mint, time, half = 60) => { investigation.push({ name: 'fetch_trades', arguments: { window_seconds: half } }); return tools.trades_near(mint, time, half); },
    });
    if (JSON.stringify(outcome(chosen)) !== JSON.stringify(outcome(result.tier))) throw new Error('Canonical teacher disagrees with fixed ask');
  }
  const tier = result.tier;
  const memo = tier.result_type === 'point' ? `Priced at $${tier.price_usd} via ${tier.tier}.` : tier.result_type === 'range' ?
    `Range $${tier.band![0]} to $${tier.band![1]} (mid $${tier.mid_usd}) via candle_range.` : `Could not determine: ${tier.cause}.`;
  investigation.push({ name: 'finish', arguments: { proposed_outcome: outcome(tier), memo } });
  return { triage, investigation };
}

// Reuse answers within the two ask passes, including errors. Live collection still records every new request.
function memoClient(http: DataClient): DataClient {
  const cache = new Map<string, Promise<any>>();
  const get = (k: string, run: () => Promise<any>) => { if (!cache.has(k)) cache.set(k, run()); return cache.get(k)!.then(structuredClone); };
  return { get calls() { return http.calls; }, get fixtureMode() { return http.fixtureMode; }, evidence: http.evidence,
    cg: (path, params = {}, ttl) => get(JSON.stringify(['cg', path, Object.entries(params).sort()]), () => http.cg(path, params, ttl)),
    rpc: (value, method = 'getTransaction') => get(JSON.stringify(['rpc', value, method]), () => http.rpc(value, method)) };
}
export async function collect(input: Input, http: DataClient): Promise<Saved> {
  const cached = memoClient(http), result = await ask(input.text, { http: cached, planner: 'fixed' });
  if (result.fixture_misses?.length || result.trace.some(t => t.result?.fixture_miss || t.result?.error ||
    t.result?.candidates?.some((c: any) => c.fixture_miss))) throw new Error('Incomplete teacher evidence; repair recording and retry');
  const choices = await plans(result, cached), requests = new Map<string, Array<{ request: ModelRequest; reply: Message }>>();
  const model: ModelClient = { async complete(request) {
    const phase = request.event_id.startsWith('ask:triage:') ? 'triage' : 'investigation';
    const history = requests.get(phase) ?? [], choice = choices[phase][history.length];
    if (!choice || request.forceFinish && choice.name !== 'finish') throw new ModelReplayError('Fixed teacher exceeds the deployed call budget');
    const reply = message(choice, `fixed_${phase}_${history.length}`);
    if (!validCall(reply, request.tools)) throw new ModelReplayError('Fixed teacher produced an invalid model tool call');
    history.push({ request: structuredClone(request), reply }); requests.set(phase, history);
    return { message: reply, usage: { prompt_tokens: 0, completion_tokens: 0 }, cost_usd: 0, latency_ms: 0 };
  } };
  // This scripted replay captures ask's exact prompts, phase boundaries and tool compaction.
  const replay = await ask(input.text, { http: cached, planner: 'llm', model });
  if (JSON.stringify(outcome(replay.tier)) !== JSON.stringify(outcome(result.tier)) || replay.mint !== result.mint ||
    replay.rows.some(r => r.model?.fallback)) throw new Error('Scripted teacher replay disagrees with fixed planner');
  const needsTriage = result.parsed.ok && 'ticker' in result.parsed.request && !('mint' in result.parsed.request);
  if (needsTriage && !requests.has('triage') || result.rows.length && !requests.has('investigation'))
    throw new Error('Scripted teacher did not reach the model seat; check initialization evidence and COST_CAP_USD');
  const chats: Chat[] = [], steps: Step[] = [];
  for (const [phase, history] of requests) {
    const last = history.at(-1)!;
    if (last.reply.tool_calls?.[0]?.function.name !== 'finish') throw new Error('Incomplete scripted teacher phase');
    const recorded = [...last.request.messages, last.reply];
    const messages = phase === 'investigation' ? teacherTrace({ tier: result.tier, model: { messages: recorded }, trace: [] }, result.wallet).messages : recorded;
    chats.push({ phase, messages, tools: history[0].request.tools });
    for (const { request, reply } of history) steps.push({ id: input.id, step: steps.length, kind: input.kind, phase,
      messages: request.messages, tools: request.tools, force_finish: !!request.forceFinish, expected: validCall(reply, request.tools)! });
  }
  return { input, result, chats, steps };
}
export async function runTeacher(inputs: Input[], split: Split, out: string, options: {
  fixtures?: string; record?: string; limit?: number; http?: DataClient } = {}) {
  const selected = new Set([...split.train, ...split.heldout]); let saved = 0, skipped = 0, attempted = 0;
  const failed: Array<{ id: string; error: string }> = [];
  for (const input of inputs.filter(i => selected.has(i.id))) {
    if (!/^g6_[a-f0-9]{24}$/.test(input.id)) throw new Error('Invalid input id');
    const file = join(out, input.id + '.json');
    try {
      const previous: Saved = JSON.parse(await readFile(file, 'utf8'));
      if (JSON.stringify(previous.input) !== JSON.stringify(input) || !Array.isArray(previous.chats) || !Array.isArray(previous.steps)) throw new Error(`Saved input changed: ${input.id}`);
      skipped++; continue;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (attempted >= (options.limit ?? Infinity)) break;
    attempted++;
    const http = options.http ?? (options.fixtures ? new FixtureClient(options.fixtures) : new HttpClient({ recordDir: options.record }));
    let value: Saved;
    try { value = await collect(input, http); }
    catch (e) {
      const failure = { id: input.id, error: redact(e instanceof Error ? e.message : 'Teacher collection failed') };
      failed.push(failure); await save(join(out, 'errors', input.id + '.json'), JSON.stringify(failure) + '\n'); continue;
    }
    await save(file, redact(JSON.stringify(value)) + '\n'); saved++;
    await rm(join(out, 'errors', input.id + '.json'), { force: true });
  }
  return { saved, skipped, ...(failed.length ? { failed } : {}) };
}
export async function exportTeacher(inputs: Input[], split: Split, runs: string, out: string, allowPartial = false) {
  if (new Set([...split.train, ...split.heldout]).size !== split.train.length + split.heldout.length) throw new Error('Split ids overlap or repeat');
  const byId = new Map(inputs.map(i => [i.id, i])), train: any[] = [], heldout: any[] = [], steps: Step[] = [];
  const missing: string[] = [], automatic: string[] = [];
  for (const side of ['train', 'heldout'] as const) for (const id of split[side]) {
    if (!/^g6_[a-f0-9]{24}$/.test(id)) throw new Error('Invalid input id');
    let value: Saved;
    try { value = JSON.parse(await readFile(join(runs, id + '.json'), 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; missing.push(id); continue; }
    if (JSON.stringify(value.input) !== JSON.stringify(byId.get(id))) throw new Error(`Saved input changed: ${id}`);
    if (!value.chats.length) automatic.push(id);
    for (const chat of value.chats) (side === 'train' ? train : heldout).push({ messages: chat.messages, tools: chat.tools });
    if (side === 'heldout') steps.push(...value.steps);
  }
  if (missing.length && !allowPartial) throw new Error(`${missing.length} teacher results missing; finish collection or use --allow-partial`);
  await save(join(out, 'train.jsonl'), lines(train)); await save(join(out, 'heldout.jsonl'), lines(heldout));
  await save(join(out, 'steps_heldout.jsonl'), lines(steps));
  const report = { train_chats: train.length, heldout_chats: heldout.length, heldout_steps: steps.length, missing, automatic_without_model_seat: automatic };
  await save(join(out, 'export.json'), JSON.stringify(report, null, 2) + '\n'); return report;
}
export async function main(args = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args, options: { inputs: { type: 'string' }, split: { type: 'string' }, out: { type: 'string' },
    fixtures: { type: 'string' }, record: { type: 'string' }, runs: { type: 'string' }, export: { type: 'boolean' },
    'allow-partial': { type: 'boolean' }, limit: { type: 'string' } } });
  if (!v.inputs || !v.split || !v.out || v.fixtures && v.record) throw new Error('Required: --inputs --split --out; choose --record or --fixtures');
  const inputs = await jsonl<Input>(v.inputs), split: Split = JSON.parse(await readFile(v.split, 'utf8'));
  if (v.export) { if (!v.runs) throw new Error('Export requires --runs'); return exportTeacher(inputs, split, v.runs, v.out, v['allow-partial']); }
  if (!v.fixtures && !v.record) throw new Error('Teacher requires --record <dir> or --fixtures <dir>');
  return runTeacher(inputs, split, v.out, { fixtures: v.fixtures, record: v.record, limit: limit(v.limit) });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(r => {
  console.log(JSON.stringify(r)); if ('failed' in r && r.failed?.length) process.exitCode = 1;
}).catch(e => { console.error(redact(e.message)); process.exitCode = 1; });
