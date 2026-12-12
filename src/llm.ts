import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { redact } from './http.ts';

export type Message = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>; tool_call_id?: string };
export type ModelRequest = { event_id: string; messages: Message[]; tools: any[]; forceFinish?: boolean };
export type ModelReply = { message: Message; usage: { prompt_tokens: number; completion_tokens: number }; cost_usd: number; latency_ms: number };
export interface ModelClient { complete(request: ModelRequest): Promise<ModelReply> }
export type ModelExchange = { messages: Message[]; force_finish: boolean; reply?: ModelReply; error?: string };
export type PlannerOptions = { planner?: 'fixed' | 'llm'; model?: ModelClient; recordDir?: string };
export class ModelReplayError extends Error {}
export class ModelFailure extends Error {
  usage?: ModelReply['usage']; cost_usd: number; latency_ms: number;
  constructor(reason: string, cost = 0, latency = 0, usage?: ModelReply['usage']) {
    super(reason); this.cost_usd = cost; this.latency_ms = latency; this.usage = usage;
  }
}
export type ModelBudget = { spent: number; reserved: number; stopped: boolean };
export const requestBudget = (): ModelBudget => ({ spent: 0, reserved: 0, stopped: false });
// CLI jobs share this one cap on purpose. HTTP entry points pass requestBudget() so one caller's cap never stops another's.
const processBudget: ModelBudget = requestBudget();
const MAX_COMPLETION_TOKENS = 512;
function rate(env: NodeJS.ProcessEnv, name: string, fallback?: number) {
  const raw = env[name], value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (value === undefined || !Number.isFinite(value) || value < 0) throw new Error(`Set ${name} to a nonnegative number`);
  return value;
}
export function validUsage(usage: any): usage is ModelReply['usage'] {
  return Number.isSafeInteger(usage?.prompt_tokens) && usage.prompt_tokens >= 0 &&
    Number.isSafeInteger(usage?.completion_tokens) && usage.completion_tokens >= 0;
}
// Extra framing allowance plus one token per UTF-8 byte deliberately overestimates compact inputs.
export function estimatePromptTokens(body: unknown): number { return Buffer.byteLength(JSON.stringify(body)) + 4096; }
export type Provider = 'openai' | 'anthropic' | 'gemini' | 'local';
export const PROVIDERS: readonly Provider[] = ['openai', 'anthropic', 'gemini', 'local'];
const PROVIDER_NAMES: Record<Provider, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini', local: 'local' };
const RATE_PREFIX: Record<Provider, string> = { openai: 'OPENAI', anthropic: 'ANTHROPIC', gemini: 'GEMINI', local: 'LOCAL' };
const ENDPOINTS = { openai: 'https://api.openai.com/v1/chat/completions', anthropic: 'https://api.anthropic.com/v1/messages',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' };
// Thinking models spend part of the output allowance before they call a tool; 512 is kept for the original OpenAI path.
const THINKING_MAX_TOKENS = 2048;
type ModelOptions = { key?: string; model?: string; env?: NodeJS.ProcessEnv; fetch?: typeof fetch; budget?: ModelBudget; timeoutMs?: number };

export function localBaseUrl(raw: unknown): string {
  const help = 'Set base_url to an http(s) URL such as http://localhost:11434/v1';
  if (typeof raw !== 'string' || !raw.trim()) throw new Error(help);
  let url: URL; try { url = new URL(raw.trim()); } catch { throw new Error(help); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(help);
  return url.href.replace(/\/+$/, '');
}
const PRIVATE_NETS = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) PRIVATE_NETS.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE_NETS.addSubnet(net, prefix, 'ipv6');
// BlockList also matches IPv4-mapped IPv6 addresses (::ffff:127.0.0.1) against the IPv4 rules.
const privateAddress = (address: string, family: number) => PRIVATE_NETS.check(address, family === 6 ? 'ipv6' : 'ipv4');
// A hosted server must not become a proxy into its own network: only public https model servers are reachable from it.
export async function assertPublicModelUrl(base: string, resolve: typeof lookup = lookup) {
  const url = new URL(base), host = url.hostname.replace(/^\[|\]$/g, '');
  const help = 'Set base_url to a public https server: the hosted app cannot reach your localhost. Run a local clone to use a model on your machine.';
  if (url.protocol !== 'https:' || /^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new Error(help);
  let addresses: Array<{ address: string; family: number }>;
  try { addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host, { all: true }); }
  catch { throw new Error('Set base_url to a server name that resolves'); }
  if (!addresses.length || addresses.some(a => privateAddress(a.address, a.family))) throw new Error(help);
}

abstract class MeteredModel implements ModelClient {
  #key: string;
  protected model: string;
  private inputRate: number;
  private outputRate: number;
  private cap: number;
  private budget: ModelBudget;
  private fetcher: typeof fetch;
  private timeout: number;
  protected abstract maxTokens: number;
  constructor(key: string, model: string, rates: [number, number], env: NodeJS.ProcessEnv, options: ModelOptions) {
    this.#key = key; this.model = model; [this.inputRate, this.outputRate] = rates;
    this.cap = rate(env, 'COST_CAP_USD', 0.10); this.budget = options.budget ?? processBudget;
    this.fetcher = options.fetch ?? fetch; this.timeout = options.timeoutMs ?? 30_000;
  }
  protected clean<T>(value: T): T {
    let text = redact(JSON.stringify(value));
    if (this.#key) text = text.split(this.#key).join('[redacted]').split(encodeURIComponent(this.#key)).join('[redacted]');
    return JSON.parse(text);
  }
  protected abstract url(): string;
  protected abstract headers(key: string): Record<string, string>;
  protected abstract body(request: ModelRequest): unknown;
  protected abstract usage(data: any): ModelReply['usage'] | undefined;
  protected abstract message(data: any): Message;
  async complete(request: ModelRequest): Promise<ModelReply> {
    const body = this.clean(this.body(request));
    const estimate = (estimatePromptTokens(body) * this.inputRate + this.maxTokens * this.outputRate) / 1e6;
    if (this.budget.stopped || this.budget.spent + this.budget.reserved + estimate > this.cap) {
      this.budget.stopped = true; throw new ModelFailure('cost cap reached');
    }
    this.budget.reserved += estimate;
    const start = performance.now(); let charge = estimate, usage: ModelReply['usage'] | undefined;
    try {
      let response: Response, data: any;
      try {
        response = await this.fetcher(this.url(), { method: 'POST', redirect: 'error',
          headers: { ...this.headers(this.#key), 'content-type': 'application/json' }, body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeout) });
        // The same deadline covers the response body as well as headers.
        data = await response.json();
      } catch (error) {
        throw new ModelFailure(error instanceof Error && /timeout|abort/i.test(error.name) ? 'model timeout' : 'model connection or JSON error');
      }
      usage = this.usage(data);
      if (usage) charge = (usage.prompt_tokens * this.inputRate + usage.completion_tokens * this.outputRate) / 1e6;
      if (!response.ok) throw new ModelFailure(`model HTTP ${response.status}`);
      if (!usage) throw new ModelFailure('model usage missing or malformed');
      return this.clean({ message: this.message(data), usage, cost_usd: charge, latency_ms: performance.now() - start });
    } catch (error) {
      throw new ModelFailure(error instanceof ModelFailure ? error.message : 'model response error', charge, performance.now() - start, usage);
    } finally {
      // Unknown usage is charged at the reserved upper bound; it never becomes a free retry.
      this.budget.reserved -= estimate; this.budget.spent += charge;
      if (this.budget.spent >= this.cap) this.budget.stopped = true;
    }
  }
}
function providerRates(env: NodeJS.ProcessEnv, provider: Provider): [number, number] {
  // Other providers fall back to the OpenAI rates the operator already set; a local server is free unless priced.
  const fallback = (side: 'INPUT' | 'OUTPUT') => provider === 'local' ? 0 : provider === 'openai' ? undefined :
    env[`OPENAI_${side}_USD_PER_M`] ? rate(env, `OPENAI_${side}_USD_PER_M`) : undefined;
  const prefix = RATE_PREFIX[provider];
  return [rate(env, `${prefix}_INPUT_USD_PER_M`, fallback('INPUT')), rate(env, `${prefix}_OUTPUT_USD_PER_M`, fallback('OUTPUT'))];
}

/** OpenAI Chat Completions and the OpenAI-compatible Gemini and local (Ollama, LM Studio, vLLM) endpoints. */
export class OpenAIModel extends MeteredModel {
  private provider: 'openai' | 'gemini' | 'local';
  private baseUrl: string;
  protected maxTokens: number;
  constructor(options: ModelOptions & { provider?: 'openai' | 'gemini' | 'local'; baseUrl?: string } = {}) {
    const env = options.env ?? process.env, provider = options.provider ?? 'openai';
    // Only the OpenAI CLI path reads a server key; Gemini and local keys always come from the request.
    const key = options.key ?? (provider === 'openai' ? env.OPENAI_API_KEY ?? '' : '');
    const model = options.model ?? (provider === 'openai' ? env.OPENAI_MODEL ?? '' : '');
    if (!key && provider === 'openai') throw new Error('Set OPENAI_API_KEY for --planner llm');
    if (!key && provider === 'gemini') throw new Error('Set a Gemini API key');
    if (!model.trim()) throw new Error(provider === 'openai' ? 'Set OPENAI_MODEL for --planner llm (API requests must supply model)' : `Set a ${PROVIDER_NAMES[provider]} model`);
    const baseUrl = provider === 'local' ? localBaseUrl(options.baseUrl) : '';
    super(key, model, providerRates(env, provider), env, options);
    this.provider = provider; this.baseUrl = baseUrl; this.maxTokens = provider === 'openai' ? MAX_COMPLETION_TOKENS : THINKING_MAX_TOKENS;
  }
  protected url() { return this.provider === 'local' ? `${this.baseUrl}/chat/completions` : ENDPOINTS[this.provider]; }
  protected headers(key: string): Record<string, string> { return key ? { authorization: `Bearer ${key}` } : {}; }
  protected body(request: ModelRequest) {
    const base = { model: this.model, messages: request.messages, tools: request.tools };
    if (this.provider === 'gemini') return { ...base, tool_choice: request.forceFinish ? 'required' : 'auto', max_tokens: this.maxTokens, reasoning_effort: 'low' };
    // Local servers differ in tool_choice support; 'auto' is the one they all accept.
    if (this.provider === 'local') return { ...base, tool_choice: 'auto', max_tokens: this.maxTokens };
    return { ...base, tool_choice: request.forceFinish ? { type: 'function', function: { name: 'finish' } } : 'auto',
      parallel_tool_calls: false, max_completion_tokens: MAX_COMPLETION_TOKENS,
      // gpt-5.6-luna accepts function tools in Chat Completions only with reasoning_effort 'none' (HTTP 400 otherwise, 2026-12-04);
      // GPT-4-era models reject the field.
      ...(/^(?:gpt-4|gpt-3\.5|chatgpt-4o)/.test(this.model) ? {} : { reasoning_effort: process.env.OPENAI_REASONING_EFFORT || 'none' }) };
  }
  protected usage(data: any) {
    return validUsage(data?.usage) ? { prompt_tokens: data.usage.prompt_tokens, completion_tokens: data.usage.completion_tokens } : undefined;
  }
  protected message(data: any): Message {
    const message = data?.choices?.[0]?.message;
    if (message?.role !== 'assistant') throw new ModelFailure('malformed model response');
    return { role: 'assistant', content: typeof message.content === 'string' ? message.content : null,
      ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) };
  }
}

const parseArguments = (text: string) => { try { const value = JSON.parse(text); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };
const textKey = (content: string | null) => `text:${content ?? ''}`;
/** Translate the planner's OpenAI-shaped history to a Messages API request. `raw` holds the exact assistant content
 * blocks (thinking included) this client received, so they go back unchanged, as the API requires. */
export function anthropicRequest(model: string, request: ModelRequest, maxTokens: number, raw = new Map<string, unknown[]>()) {
  const system = request.messages.filter(m => m.role === 'system').map(m => m.content ?? '').join('\n\n');
  const messages: Array<{ role: 'user' | 'assistant'; content: any[] }> = [];
  const user = (block: any) => {
    const last = messages.at(-1);
    if (last?.role !== 'user') { messages.push({ role: 'user', content: [block] }); return; }
    // tool_result blocks lead a user turn; later notes follow them.
    if (block.type === 'tool_result') last.content.splice(last.content.filter(b => b.type === 'tool_result').length, 0, block);
    else last.content.push(block);
  };
  for (const m of request.messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') { user({ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content ?? '' }); continue; }
    if (m.role === 'user') { user({ type: 'text', text: m.content || '(empty)' }); continue; }
    const kept = raw.get(m.tool_calls?.[0]?.id ?? textKey(m.content));
    const built = [...(m.content ? [{ type: 'text', text: m.content }] : []),
      ...(m.tool_calls ?? []).map(c => ({ type: 'tool_use', id: c.id, name: c.function.name, input: parseArguments(c.function.arguments) }))];
    messages.push({ role: 'assistant', content: kept ?? (built.length ? built : [{ type: 'text', text: '(no reply)' }]) });
  }
  // Recent Claude models reject forced tool_choice, so the forced finish is an instruction plus a one-call limit.
  if (request.forceFinish && messages.at(-1)?.role === 'user') messages.at(-1)!.content.push({ type: 'text', text: 'Tool budget reached: call finish now.' });
  return { model, max_tokens: maxTokens, system, messages,
    tools: request.tools.map(t => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })),
    tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    // Claude 5-generation models think by default; low effort keeps a routing turn short. Earlier models reject the field.
    ...(/^claude-(?:opus|sonnet|haiku|fable|mythos)-5/.test(model) ? { output_config: { effort: 'low' } } : {}) };
}

/** Anthropic Messages API (`POST /v1/messages`) with client tools. */
export class AnthropicModel extends MeteredModel {
  protected maxTokens = THINKING_MAX_TOKENS;
  private raw = new Map<string, unknown[]>();
  constructor(options: ModelOptions = {}) {
    const env = options.env ?? process.env, key = options.key ?? '', model = options.model ?? '';
    if (!key) throw new Error('Set an Anthropic API key');
    if (!model.trim()) throw new Error('Set an Anthropic model');
    super(key, model, providerRates(env, 'anthropic'), env, options);
  }
  protected url() { return ENDPOINTS.anthropic; }
  protected headers(key: string) { return { 'x-api-key': key, 'anthropic-version': '2023-06-01' }; }
  protected body(request: ModelRequest) { return anthropicRequest(this.model, request, this.maxTokens, this.raw); }
  protected usage(data: any) {
    const u = data?.usage, parts = [u?.input_tokens, u?.cache_creation_input_tokens ?? 0, u?.cache_read_input_tokens ?? 0, u?.output_tokens];
    if (!parts.every(n => Number.isSafeInteger(n) && n >= 0)) return undefined;
    return { prompt_tokens: parts[0] + parts[1] + parts[2], completion_tokens: parts[3] };
  }
  protected message(data: any): Message {
    if (data?.type !== 'message' || data.role !== 'assistant' || !Array.isArray(data.content)) throw new ModelFailure('malformed model response');
    if (data.stop_reason === 'refusal') throw new ModelFailure('model declined the request');
    const text = data.content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n');
    const calls = data.content.filter((b: any) => b?.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string')
      .map((b: any) => ({ id: b.id, type: 'function' as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
    const message: Message = { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) };
    const cleaned = this.clean(message);
    this.raw.set(cleaned.tool_calls?.[0]?.id ?? textKey(cleaned.content), data.content);
    return message;
  }
}

export type OwnModel = { provider?: unknown; key: string; model: unknown; baseUrl?: unknown; env?: NodeJS.ProcessEnv; fetch?: typeof fetch; budget?: ModelBudget };
/** A model client built only from request-supplied settings; never reads a server API key. */
export function ownModel(options: OwnModel): ModelClient {
  const provider = options.provider ?? 'openai';
  if (!PROVIDERS.includes(provider as Provider)) throw new Error('Use provider openai, anthropic, gemini or local');
  if (typeof options.model !== 'string' || !options.model.trim() || options.model.length > 200) throw new Error('Set model when using your own model key');
  const shared = { key: options.key, model: options.model.trim(), env: options.env, fetch: options.fetch, budget: options.budget };
  if (provider === 'anthropic') return new AnthropicModel(shared);
  if (provider !== 'local' && !options.key) throw new Error(`Set a ${PROVIDER_NAMES[provider as Provider]} API key`);
  return new OpenAIModel({ ...shared, provider: provider as 'openai' | 'gemini' | 'local', baseUrl: options.baseUrl as string });
}

type Recording = Record<string, ModelExchange[]>;
export class ReplayModel implements ModelClient {
  private records: Recording;
  private offsets = new Map<string, number>();
  private lengths = new Map<string, number>();
  constructor(records: Recording) { this.records = records; }
  async complete(request: ModelRequest): Promise<ModelReply> {
    const offset = this.offsets.get(request.event_id) ?? 0, previous = this.lengths.get(request.event_id) ?? 0;
    const exchange = this.records[request.event_id]?.[offset];
    const messages = request.messages.filter(m => m.role !== 'system');
    if (!exchange || JSON.stringify(exchange.messages) !== JSON.stringify(messages.slice(previous)) || exchange.force_finish !== Boolean(request.forceFinish)) {
      throw new ModelReplayError(`Model replay missing or mismatched for ${request.event_id}; record model exchanges first`);
    }
    this.offsets.set(request.event_id, offset + 1); this.lengths.set(request.event_id, messages.length);
    if (exchange.error) throw new ModelFailure(exchange.error, exchange.reply?.cost_usd, exchange.reply?.latency_ms, exchange.reply?.usage);
    if (!exchange.reply) throw new ModelReplayError('Malformed recorded model exchange');
    return structuredClone(exchange.reply);
  }
}
export async function plannerOptions(name = 'fixed', fixtures?: string, recordDir?: string, model?: ModelClient): Promise<PlannerOptions> {
  if (name !== 'fixed' && name !== 'llm') throw new Error('Use --planner fixed or llm');
  if (name === 'fixed') return { planner: 'fixed' };
  if (model) return { planner: 'llm', model, recordDir };
  if (!fixtures) return { planner: 'llm', model: new OpenAIModel(), recordDir };
  let records: Recording;
  try { records = JSON.parse(await readFile(join(fixtures, 'model.json'), 'utf8')); }
  catch { throw new ModelReplayError('No valid recorded model exchanges in fixtures/model.json; --planner llm requires offline model recordings'); }
  return { planner: 'llm', model: new ReplayModel(records) };
}
export async function recordModels(dir: string | undefined, rows: Array<{ model?: { event_id: string; exchanges: ModelExchange[] } }>) {
  if (!dir) return;
  let records: Recording = {};
  try { records = JSON.parse(await readFile(join(dir, 'model.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const row of rows) if (row.model) records[row.model.event_id] = row.model.exchanges;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'model.json'), redact(JSON.stringify(records, null, 2)) + '\n', { mode: 0o600 });
}
