import { methodVersion } from './method.ts';
import type { Method } from './method.ts';
import { quoteVerdict } from './tools/recovery.ts';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { envNumber } from './cli.ts';
import { CallCapError, HttpClient, NoApiKeyError, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { FixtureMiss } from './fixtures.ts';
import { preCoverage } from './causes.ts';
import { buildQuoteReceipt } from './receipt.ts';
import type { MultiplierSchedule } from './receipt.ts';
import { base58Decode } from './seal.ts';
import { resolveTier } from './tiers.ts';
import { createDataTools } from './tools/index.ts';
import { TOKEN_2022 } from './tools/forensics.ts';
import { solscan } from './types.ts';
import { parseSignature, PUBLIC_RPC } from './recover.ts';
import { createRecoverer, recordedCases } from '../api/recover.ts';
import { caseKoinlyCsv } from '../web/case.js';
import { memoText, verifySeal } from '../web/seal.js';
import type { Event, Tier, Trace } from './types.ts';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
export const priceTool = { name: 'defensible_price', title: 'Defensible price',
  description: 'Sourced USD point price, candle range, or named refusal for a Solana mint at a UTC time.',
  annotations: readOnly,
  inputSchema: { type: 'object', properties: { mint: { type: 'string', description: 'Solana base58 mint address' },
    time: { type: 'string', description: 'ISO UTC timestamp (Z or +00:00), or now' } }, required: ['mint', 'time'], additionalProperties: false } };
type Dependencies = { client?: () => DataClient; now?: () => number; method?: Method; excludeTx?: string;
  recover?: ReturnType<typeof createRecoverer>; runs?: URL; fetcher?: typeof fetch; rpcUrl?: () => string };
// One HTTP request (or one stdio line) shares this CoinGecko budget across every tool call in it, batches included.
export type CallBudget = { remaining: number };
export const callCap = () => envNumber('COINGECKO_CALL_CAP', 40);
class InvalidParams extends Error {}
function inputs(args: any, now: () => number) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !['mint', 'time'].includes(k))) throw new InvalidParams('Expected mint and time');
  if (typeof args.mint !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(args.mint) || base58Decode(args.mint).length !== 32) throw new InvalidParams('Invalid Solana mint');
  const time = args.time === 'now' ? new Date(now()).toISOString() : args.time;
  if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(time) ||
    !Number.isFinite(Date.parse(time)) || new Date(time).toISOString().slice(0, 19) !== time.slice(0, 19)) throw new InvalidParams('Use an ISO UTC timestamp (Z or +00:00), or now');
  return { mint: args.mint as string, time };
}
export async function defensiblePrice(args: unknown, deps: Dependencies = {}, budget?: CallBudget) {
  return priceAt(args, deps, [], undefined, budget);
}
async function priceAt(args: unknown, deps: Dependencies, trace: Trace[], mintScale?: { schedule?: MultiplierSchedule }, budget?: CallBudget) {
  const { mint, time } = inputs(args, deps.now ?? Date.now), cap = callCap();
  if (!Number.isInteger(cap)) throw new Error('Invalid COINGECKO_CALL_CAP');
  const source = deps.client?.() ?? new HttpClient({ callCap: cap,
    cacheDir: process.env.VERCEL ? join(tmpdir(), 'missing-price-cache') : 'data/cache' });
  let requests = 0;
  const http: DataClient = { get calls() { return requests; }, fixtureMode: source.fixtureMode, evidence: source.evidence,
    cg: async (path, params, ttl) => {
      if (requests >= cap || budget && budget.remaining <= 0) throw new CallCapError();
      requests++; if (budget) budget.remaining--;
      const data = await source.cg(path, params, ttl);
      // Freeze "now" at invocation, including when a response arrives a few seconds later.
      if ((args as any).time === 'now' && path.endsWith('/trades/range') && Array.isArray(data?.data)) {
        return { ...data, data: data.data.filter((r: any) => Date.parse(r.attributes?.block_timestamp) <= Date.parse(time)) };
      }
      return data;
    },
    rpc: async (signature, method) => {
      const data = await source.rpc(signature, method);
      if (mintScale && method === 'getAccountInfo' && signature === mint) {
        const account = data?.result?.value;
        const token2022 = account?.owner === TOKEN_2022 || account?.owner == null && account?.data?.program === 'spl-token-2022';
        const extensions = token2022 && account.data?.parsed?.info?.extensions;
        const state = Array.isArray(extensions) && extensions.find(ext => ext?.extension === 'scaledUiAmountConfig')?.state;
        const at = state?.newMultiplierEffectiveTimestamp;
        if (state?.newMultiplier != null && Number.isSafeInteger(at) && at > 0) {
          const millis = at * 1000;
          mintScale.schedule = millis <= Date.parse(time)
            ? { status: 'read', time: new Date(millis).toISOString() } : { status: 'after_query', time: null };
        }
      }
      return data;
    } };
  const event: Event = { id: `${mint}:${time}`, kind: 'receipt', mint, symbol: mint, time, amount: '1', counterparty: null, tx_hash: '' };
  let tier: Tier;
  try {
    const coins = preCoverage(event) ? [] : await http.cg('/coins/list', { include_platform: 'true' }, 86_400_000);
    if (!Array.isArray(coins) || coins.some(c => !c.id || !c.platforms)) throw new Error('Invalid CoinGecko coin list');
    const extraction = { events: [], trades: [], transfers: [], coins, complete: true, warnings: [], from: time, to: time };
    const tools = createDataTools(http, '', event, extraction, trace, deps.excludeTx, 0, methodVersion(deps.method));
    tier = await resolveTier(event, [], tools, { skipExact: true });
  } catch (error) {
    if (error instanceof FixtureMiss) throw error;
    const evidence = [...(http.evidence?.values() ?? [])];
    const noKey = error instanceof NoApiKeyError;
    tier = { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, confidence: 0,
      cause: noKey ? 'no_api_key' : 'evidence_unavailable', context: [], evidence, evidence_urls: evidence.map(e => e.url),
      reason: noKey
        ? 'Could not determine: no_api_key (This server has no CoinGecko key; the hosted site does).'
        : `Could not determine: evidence_unavailable (${error instanceof CallCapError ? 'CoinGecko call cap reached' : 'market evidence request failed'}).` };
  }
  // Mint/time calls have no wallet transaction to link to.
  tier.evidence_urls = tier.evidence_urls.filter(url => url !== solscan(''));
  return { mint, time, ...tier, narration: tier.reason };
}
export const quoteTool = { name: 'check_quote', title: 'Check a quote', annotations: readOnly,
  description: 'Check a quoted per-UI-unit USD price against deterministic evidence at a UTC time, with a SHA-256 receipt.',
  inputSchema: { type: 'object', additionalProperties: false, properties: { ...priceTool.inputSchema.properties,
    price_usd: { type: 'number', exclusiveMinimum: 0 } }, required: ['mint', 'time', 'price_usd'] } };
export async function checkQuote(args: any, deps: Dependencies = {}, budget?: CallBudget) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !['mint', 'time', 'price_usd'].includes(k)) ||
    typeof args.price_usd !== 'number' || !Number.isFinite(args.price_usd) || args.price_usd <= 0) throw new InvalidParams('Expected mint, time and positive price_usd');
  const now = (deps.now ?? Date.now)(), trace: Trace[] = [];
  const mintScale: { schedule?: MultiplierSchedule } = {};
  const price = await priceAt({ mint: args.mint, time: args.time }, { ...deps, now: () => now }, trace, mintScale, budget);
  const result = { mint: price.mint, time: price.time, ...quoteVerdict(args.price_usd, price) };
  return { ...result, receipt: buildQuoteReceipt(result, { now, method: deps.method, trace,
    multiplierSchedule: mintScale.schedule,
    redact }) };
}
// recover_swap: one pasted transaction, the same engine and recorded fallback as POST /api/recover.
export const recoverTool = { name: 'recover_swap', title: 'Recover a $0 swap', annotations: readOnly,
  description: 'Reads a mainnet Solana transaction (a swap or an incoming transfer) from its signature or a Solscan/Explorer link and prices it at its block time, from nearby trades or the swap\'s other leg (with any interpolation window stated), or returns a named refusal. Returns the evidence URLs, the CoinGecko call count, a SHA-256 receipt and a ready-to-import Koinly custom-price CSV. price_usd is per UI unit; quantity is the token amount in that same unit ({amount, unit: "UI", multiplier}: the unscaled balance change times a Token-2022 scaled-UI multiplier, null when the multiplier is unknown), so the row value is quantity.amount × price_usd; amount stays the unscaled balance change. Recorded sample transactions are replayed (mode: recorded, with a note saying why) when the server has no CoinGecko key or live Solana RPC/CoinGecko fails or is slow.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    signature: { type: 'string', description: 'Solana transaction signature (base58), or a solscan.io / explorer.solana.com transaction link' } }, required: ['signature'] } };
const outcome = (tier: any) => tier.result_type === 'refusal' ? 'refused' : tier.result_type === 'range' ? 'range' : 'priced';
export async function recoverSwap(args: any, deps: Dependencies = {}, budget?: CallBudget) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'signature')) throw new InvalidParams('Expected signature');
  const parsed = parseSignature(args.signature);
  if (!parsed.ok) throw new InvalidParams(parsed.error);
  if (budget && budget.remaining <= 0) return { signature: parsed.signature, error: 'CoinGecko call cap reached for this request; send it on its own.' };
  const out = await (deps.recover ?? defaultRecoverer())(parsed.signature, budget?.remaining);
  if (budget) budget.remaining = Math.max(0, budget.remaining - (out.body?.coingecko_calls ?? 0));
  if (out.status !== 200) {
    const samples = out.status === 503 ? [...(await recordedCases()).keys()] : [];
    return { signature: parsed.signature, error: out.body?.error ?? 'Recovery failed', ...(samples.length ? { recorded_signatures: samples } : {}) };
  }
  const r = out.body, t = r.tier;
  const koinly = t.result_type === 'point' && r.time ? caseKoinlyCsv(r.symbol ?? 'token', r.time, t.price_usd) : null;
  return { signature: r.signature, source: r.source, mode: r.source, ...(r.note ? { note: r.note } : {}), outcome: outcome(t), price_usd: t.price_usd, band: t.band, cause: t.cause, reason: t.reason,
    symbol: r.symbol, mint: r.mint, wallet: r.wallet, time: r.time, amount: r.amount, quantity: r.quantity ?? null, category: r.category, method: t.tier,
    evidence_urls: r.evidence.map((e: any) => e.url), coingecko_calls: r.coingecko_calls, sha256: r.sha256,
    koinly_csv: koinly, receipt: r };
}
let sharedRecoverer: ReturnType<typeof createRecoverer> | undefined;
const defaultRecoverer = () => sharedRecoverer ??= createRecoverer();

// verify_daily_proof: rehash a sealed daily pack here, read its memo back from Solana, and report the pooled benchmark.
export const proofTool = { name: 'verify_daily_proof', title: 'Verify the daily proof', annotations: readOnly,
  description: 'Audit a sealed daily proof pack: recompute its SHA-256 on the server, compare it with the hash in its Solana mainnet memo (read back over RPC), and report its priced/refused counts, the newest fresh-wallet run, and the pooled held-out benchmark against the hourly close. Benchmark counts are matched wallet-event rows, not transactions: held_out_rows, paired_rows and rows_more_than_20pct_off count rows, and transactions counts distinct signatures. The older held_out_trades, paired_trades and trades_more_than_20pct_off fields are deprecated aliases with the same row counts, kept for existing clients. verdict is verified only when the memo was read back from Solana and matches; unconfirmed means the file matches its catalog hash but Solana RPC did not answer (open solscan_url); mismatch means the file or memo differs.',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    day: { type: 'string', description: 'Data day YYYY-MM-DD; defaults to the newest sealed pack' } } } };
const runsDir = new URL('../web/runs/', import.meta.url);
const readRunsJson = async (runs: URL, name: string) => JSON.parse(await readFile(new URL(name, runs), 'utf8'));
async function readMemo(seal: any, computed: string, deps: Dependencies) {
  try {
    const response = await (deps.fetcher ?? fetch)(deps.rpcUrl?.() ?? (process.env.SOLANA_RPC_URL || PUBLIC_RPC), { method: 'POST',
      headers: { 'content-type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(4_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [seal.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }) });
    const data = response.ok ? await response.json() : null;
    if (!data?.result) return { checked: false, reason: 'Solana RPC did not return the transaction; open the Solscan link instead.' };
    return { checked: true, memo_matches: verifySeal(data, { ...seal, sha256: computed }) };
  } catch { return { checked: false, reason: 'Solana RPC unavailable; open the Solscan link instead.' }; }
}
export async function verifyDailyProof(args: any = {}, deps: Dependencies = {}) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'day') ||
    args.day !== undefined && (typeof args.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(args.day))) throw new InvalidParams('Expected an optional day as YYYY-MM-DD');
  const runs = deps.runs ?? runsDir;
  const days = (await readRunsJson(runs, 'daily.json')).filter((d: any) => /^[0-9a-f]{64}$/.test(d?.seal?.sha256 ?? ''))
    .sort((a: any, b: any) => b.day.localeCompare(a.day));
  const day = args.day ? days.find((d: any) => d.day === args.day) : days[0];
  if (!day) throw new InvalidParams(`No sealed pack for that day. Sealed days: ${days.map((d: any) => d.day).join(', ')}`);
  const seal = day.seal;
  if (!/^daily\/pack-\d{4}-\d{2}-\d{2}\.json$/.test(seal.file)) throw new Error('Unexpected pack path');
  const computed = createHash('sha256').update(await readFile(new URL(seal.file, runs))).digest('hex');
  const memoOk = seal.memo === memoText(seal.kind, seal.sha256), hashOk = computed === seal.sha256;
  const onchain = hashOk && memoOk ? await readMemo(seal, computed, deps) : { checked: false, reason: 'The file does not match its sealed hash.' };
  const sum = (key: string) => day.wallets.reduce((n: number, w: any) => n + (w[key] ?? 0), 0);
  const [priced, refused, investigated] = ['priced', 'refused', 'investigated'].map(sum);
  const fresh = (await readRunsJson(runs, 'fresh.json').catch(() => []))[0];
  const freshPaired = fresh ? (fresh.recovered_comparison?.paired_n ?? fresh.paired_n) : null;
  const pooled = (await readRunsJson(runs, 'eval_pooled.json').catch(() => null))?.pooled;
  const arm = (a: any) => a && { median_error: a.display.median, share_more_than_20pct_off: a.display.share_gt_20, rows_more_than_20pct_off: a.over_20, trades_more_than_20pct_off: a.over_20, median_95pct_interval: a.display.interval };
  return {
    // 'verified' needs the memo read back from Solana; a matching file with no RPC answer is only 'unconfirmed'.
    verdict: !hashOk || !memoOk || onchain.checked && !onchain.memo_matches ? 'mismatch' : onchain.checked ? 'verified' : 'unconfirmed',
    day: day.day, file: seal.file.split('/').pop(), download_path: `/runs/${seal.file}`,
    sha256_computed: computed, sha256_in_memo: seal.sha256, hash_matches: hashOk,
    memo: seal.memo, memo_signature: seal.signature, solscan_url: solscan(seal.signature), slot: seal.slot, sealed_at: seal.confirmed_at, fee_payer: seal.fee_payer,
    onchain,
    rows: { wallets: day.wallets.length, checked: investigated, priced, price_range: investigated - priced - refused, refused },
    latest_fresh_run: fresh ? { day: fresh.day, rule: fresh.rule, wallets: fresh.wallets_complete, paired_rows: freshPaired, paired_trades: freshPaired,
      median_error: `${fresh.display.paired_agent}`, hourly_close_median_error: `${fresh.display.paired_naive}`,
      wallet_list_seal: solscan(fresh.universe_seal), run_seal: solscan(fresh.run_seal) } : null,
    pooled_benchmark: pooled ? { held_out_rows: pooled.n, held_out_trades: pooled.n, wallets: pooled.wallets, transactions: pooled.transactions,
      priceroot: arm(pooled.agent), hourly_close: arm(pooled.naive),
      basis: 'Every sealed run, pooled row by row (matched wallet-event rows; never averaging medians); market price = median of other wallets’ trades within ±2 s, the wallet’s own transaction left out.' } : null,
    check_it_yourself: `Download ${seal.file.split('/').pop()}, run sha256sum on it, and compare with the memo on Solscan.`,
  };
}
const redactStrings = (_key: string, value: any) => typeof value === 'string' ? redact(value) : value;

// Tool text is serialized separately so envelope escaping cannot change redacted receipt strings.
export function serializeMcpResponse(response: any): string {
  if (Array.isArray(response)) return `[${response.map(serializeMcpResponse).join(',')}]`;
  const content = response.result?.content;
  return JSON.stringify(response, function (key, value) {
    return key === 'text' && content?.includes(this) ? value : redactStrings(key, value);
  });
}
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const DEFAULT_PROTOCOL = '2025-03-26';
export const TOOLS = [priceTool, quoteTool, recoverTool, proofTool];
const INSTRUCTIONS = 'PriceRoot prices Solana tokens at the exact second they moved, from CoinGecko and GeckoTerminal trades, or refuses and names the cause. Tools: defensible_price (mint + UTC time), check_quote (mint + time + quoted USD price, returns a SHA-256 receipt), recover_swap (a transaction signature, returns the price, evidence and a Koinly CSV row), verify_daily_proof (rehashes the newest sealed pack and reads its Solana memo).';
const failure = (id: any, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
export type CallContext = { budget?: CallBudget; ip?: string };
// The hosted endpoint shares the /api/recover allowance: six live recoveries a minute per address.
const RECOVERIES_PER_MINUTE = 6;
export function createMcpHandler(deps: Dependencies = {}) {
  const hits = new Map<string, number[]>();
  const limited = (ip: string | undefined) => {
    if (!ip) return false;
    const now = Date.now(), recent = (hits.get(ip) ?? []).filter(t => now - t < 60_000);
    if (hits.size > 5_000) hits.clear();
    if (recent.length >= RECOVERIES_PER_MINUTE) { hits.set(ip, recent); return true; }
    hits.set(ip, [...recent, now]); return false;
  };
  return async (message: any, context: CallContext = {}): Promise<any> => {
    const object = message && typeof message === 'object' && !Array.isArray(message);
    const id = object && (typeof message.id === 'string' || typeof message.id === 'number' && Number.isFinite(message.id) || message.id === null) ? message.id : null;
    if (!object || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      Object.hasOwn(message, 'id') && message.id !== id ||
      message.params !== undefined && (!message.params || typeof message.params !== 'object' || Array.isArray(message.params))) return failure(id, -32600, 'Invalid Request');
    if (!Object.hasOwn(message, 'id')) return null; // JSON-RPC notifications never receive a response.
    const budget = context.budget ?? { remaining: callCap() };
    let result: any;
    switch (message.method) {
      case 'initialize': {
        const asked = message.params?.protocolVersion;
        result = { protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : DEFAULT_PROTOCOL, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'priceroot', title: 'PriceRoot', version: '1.1.0' }, instructions: INSTRUCTIONS }; break;
      }
      case 'ping': result = {}; break;
      case 'tools/list': result = { tools: TOOLS }; break;
      case 'tools/call': {
        const name = message.params?.name, args = message.params?.arguments;
        if (!TOOLS.some(tool => tool.name === name)) return failure(id, -32602, 'Unknown tool');
        try {
          let text: string, isError = false;
          if (name === quoteTool.name) {
            const { receipt, ...quote } = await checkQuote(args, deps, budget);
            text = JSON.stringify({ ...JSON.parse(JSON.stringify(quote, redactStrings)), receipt });
          } else if (name === recoverTool.name) {
            const recovered: any = limited(context.ip) ? { error: 'Too many recoveries from this address; wait a minute.' } : await recoverSwap(args, deps, budget);
            isError = Boolean(recovered.error);
            text = JSON.stringify(recovered, redactStrings);
          } else if (name === proofTool.name) {
            text = JSON.stringify(await verifyDailyProof(args, deps), redactStrings);
          } else {
            text = JSON.stringify(await defensiblePrice(args, deps, budget), redactStrings);
          }
          result = { content: [{ type: 'text', text }], isError };
        } catch (error) {
          if (error instanceof InvalidParams) return failure(id, -32602, error.message);
          result = { content: [{ type: 'text', text: error instanceof FixtureMiss ? 'Recorded evidence is missing.' : 'Price tool failed; check server configuration.' }], isError: true };
        }
        break;
      }
      default: return failure(id, -32601, 'Method not found');
    }
    return { jsonrpc: '2.0', id, result };
  };
}
// One parsed message or a JSON-RPC batch, handled in order; a batch of notifications only gets no reply.
export const MAX_BATCH = 20;
export async function dispatch(message: any, handler: ReturnType<typeof createMcpHandler>, context: CallContext = {}) {
  if (!Array.isArray(message)) return handler(message, context);
  if (!message.length || message.length > MAX_BATCH) return failure(null, -32600, message.length ? `Batches are limited to ${MAX_BATCH} messages` : 'Invalid Request');
  const replies = [];
  for (const item of message) { const reply = await handler(item, context); if (reply !== null) replies.push(reply); }
  return replies.length ? replies : null;
}
export async function handleJson(text: string, handler: ReturnType<typeof createMcpHandler>, context: CallContext = {}) {
  let message: any;
  try { message = JSON.parse(text); } catch { return failure(null, -32700, 'Parse error'); }
  return dispatch(message, handler, context);
}
export async function serveStdio(deps: Dependencies = {}, input: Readable = process.stdin, output: Writable = process.stdout) {
  const handler = createMcpHandler(deps), lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const response = await handleJson(line, handler, { budget: { remaining: callCap() } });
    if (response !== null) output.write(serializeMcpResponse(response) + '\n');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  serveStdio().catch(() => { console.error('MCP transport failed'); process.exitCode = 1; });
}
