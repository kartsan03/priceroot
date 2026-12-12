import { methodVersion } from './method.ts';
import type { Method } from './method.ts';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { EXCLUDED_MINTS, extractEvents, tradePrice } from './events.ts';
import type { Extraction } from './events.ts';
import { HttpClient, HttpError, responseEvidence, redact } from './http.ts';
import type { DataClient } from './http.ts';
import { FixtureClient, FixtureMiss } from './fixtures.ts';
import { seconds } from './types.ts';
import { median } from './causes.ts';
import { resolveTier } from './tiers.ts';
import { createDataTools } from './tools/index.ts';
import { validateOptions } from './run.ts';
import { envNumber } from './cli.ts';
import type { Event, Tier, Trace } from './types.ts';
import { OpenAIModel, plannerOptions, recordModels } from './llm.ts';
import type { ModelClient, PlannerOptions } from './llm.ts';
import { investigate, SYSTEM_PROMPT, V2_SYSTEM_PROMPT } from './loop.ts';
import { combineComparisons, comparePlanners, comparisonClients, comparisonMarkdown } from './compare.ts';

// Market truth = median of other trades within this many seconds of the held-out trade; the estimate never sees them.
export const MARKET_TRUTH_SECONDS = 2;

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), position = (sorted.length - 1) * p;
  const lo = Math.floor(position), hi = Math.ceil(position);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (position - lo);
}
export function summarize(rows: any[]) {
  const point = rows.filter(r => r.tier.result_type === 'point');
  const errors = (truth: string) => {
    const values = point.map(r => r[truth]).filter((n: any) => typeof n === 'number' && Number.isFinite(n));
    return { n: values.length, p50: percentile(values, 0.5), p90: percentile(values, 0.9) };
  };
  return { n: rows.length, priced: point.length, refused: rows.filter(r => r.tier.result_type === 'refusal').length,
    range_only: rows.filter(r => r.tier.result_type === 'range').length,
    own_fill: errors('own_fill_error_percent'), market: errors('market_error_percent') };
}
export function causeTable(rows: any[]) {
  return Object.fromEntries([...new Set<string>(rows.map(r => r.cause_class))].sort().map(cause => [cause, summarize(rows.filter(r => r.cause_class === cause))]));
}
export async function evaluate(extraction: Extraction, http: DataClient, wallet: string, maxEvents = 30,
  options: PlannerOptions & { comparePlanners?: boolean; method?: Method } = {}) {
  const method = methodVersion(options.method);
  const model = options.planner === 'llm' || options.comparePlanners ? options.model ?? new OpenAIModel() : undefined;
  const [fixedHttp, llmHttp] = options.comparePlanners ? comparisonClients(http) : [http, http];
  const listed = new Set(extraction.coins.map(c => c.platforms.solana).filter(Boolean));
  // The recorder capped the first 30 buys using any listed quote. Apply the requested
  // SOL/USDC/USDT filter *after* that cap in fixture mode; later trades were not recorded.
  const buys = extraction.trades.filter(r => !r.attributes.is_anomalous && Number(r.attributes.price_to_in_usd) > 0 &&
    (EXCLUDED_MINTS.has(r.attributes.from_token_address) || listed.has(r.attributes.from_token_address)) &&
    !EXCLUDED_MINTS.has(r.attributes.to_token_address) && !listed.has(r.attributes.to_token_address));
  const truth = (http.fixtureMode ? buys.slice(0, 30) : buys)
    .filter(r => EXCLUDED_MINTS.has(r.attributes.from_token_address)).slice(0, maxEvents);
  const results: any[] = [], fixedRows: any[] = [], llmRows: any[] = [], hidden = { ...extraction, trades: [] };
  for (const row of truth) {
    const a = row.attributes;
    const event: Event = { id: row.id, kind: 'swap', time: a.block_timestamp, mint: a.to_token_address,
      symbol: a.to_token_symbol || a.to_token_address, amount: String(a.to_token_amount), counterparty: a.pool_address || null, tx_hash: a.tx_hash };
    // Tiers see neither the held-out price, any wallet-trade rows, nor any trade within ±MARKET_TRUTH_SECONDS of the
    // event: those trades form the market truth, so the estimate must not use them. Identity/time/pool are legitimate inputs.
    const trace: Trace[] = [], client = options.planner === 'llm' ? llmHttp : fixedHttp;
    const before = client.calls;
    const blinded = createDataTools(client, wallet, event, hidden, trace, a.tx_hash, MARKET_TRUTH_SECONDS, method);
    const tools = createDataTools(http, wallet, event, hidden, [], a.tx_hash, 0, method);
    let tier, modelResult, memo;
    if (options.planner === 'llm') {
      const investigation = await investigate(event, [], blinded, trace, model!, { event_id: `eval:${wallet}:${event.id}`, skipExact: true, skipCounter: true });
      tier = investigation.tier; modelResult = investigation.model; memo = investigation.memo;
    } else tier = await resolveTier(event, [], blinded, { skipExact: true, skipCounter: true });
    const coingeckoCalls = client.calls - before;
    if (options.comparePlanners) {
      const otherHttp = options.planner === 'llm' ? fixedHttp : llmHttp, otherBefore = otherHttp.calls, otherTrace: Trace[] = [];
      const otherTools = createDataTools(otherHttp, wallet, event, hidden, otherTrace, a.tx_hash, MARKET_TRUTH_SECONDS, method);
      if (options.planner === 'llm') {
        llmRows.push({ event, tier, model: modelResult, coingecko_calls: coingeckoCalls });
        fixedRows.push({ event, tier: await resolveTier(event, [], otherTools, { skipExact: true, skipCounter: true }), coingecko_calls: otherHttp.calls - otherBefore });
      } else {
        fixedRows.push({ event, tier, coingecko_calls: coingeckoCalls });
        const other = await investigate(event, [], otherTools, otherTrace, model!, { event_id: `eval:${wallet}:${event.id}`, skipExact: true, skipCounter: true });
        llmRows.push({ event, ...other, trace: otherTrace, coingecko_calls: otherHttp.calls - otherBefore });
      }
    }
    // Counter-leg truth is fetched only after the estimate is sealed, through an unblinded tool view.
    let counterTruth: any = null;
    const truthMisses: string[] = [];
    if (method === 'v2') {
      try { counterTruth = await tools.counter_leg(); }
      catch (error) { if (error instanceof FixtureMiss) truthMisses.push(error.key); }
    }
    let neighbours: any;
    try { neighbours = await tools.trades_near(event.mint, event.time, 60); }
    catch (error) { if (error instanceof FixtureMiss) throw error; neighbours = { raw_rows: [], evidence: [], truth_unavailable: true }; }
    const near = neighbours.raw_rows.filter((r: any) => Math.abs(Date.parse(r.attributes.block_timestamp) - Date.parse(event.time)) <= MARKET_TRUTH_SECONDS * 1000)
      .map((r: any) => tradePrice(r, event.mint)?.price).filter((p: any) => p != null);
    const scale = trace.find(t => t.tool === 'scaled_amount_check')?.result;
    const multiplier = scale?.status === 'ok' ? scale.multiplier : 1;
    const divisor = method === 'v1' ? multiplier : multiplier === 1 && scale?.status === 'ok' ? 1 :
      neighbours.pool_units?.find((p: any) => p.pool === a.pool_address)?.divisor;
    const coingeckoFill = divisor ? Number(a.price_to_in_usd) / divisor : null;
    const own_fill = method === 'v1' ? coingeckoFill : counterTruth?.price_usd ?? null;
    const market = near.length >= 2 ? median(near) / (method === 'v1' ? multiplier : 1) : null;
    const price = tier.result_type === 'point' ? tier.price_usd : null;
    results.push({ wallet, event, tier, coingecko_calls: coingeckoCalls, fixture_misses: [...trace.flatMap(t => t.result?.fixture_miss ? [t.result.fixture_miss] : []), ...truthMisses], trace, ...(modelResult ? { model: modelResult, memo, trace } : {}), own_fill, market, market_trade_count: near.length,
      own_fill_evidence: method === 'v2' ? counterTruth?.evidence ?? [] : row.source_url ? [{ url: row.source_url, fetched_at: row.source_fetched_at }] : [],
      ...(method === 'v2' ? { own_fill_truth_source: 'counter_leg', own_fill_truth_unavailable: !counterTruth, coingecko_own_fill_proxy: coingeckoFill } : {}),
      market_evidence: neighbours.evidence, market_truth_unavailable: Boolean(neighbours.truth_unavailable),
      cause_class: ['pre_coverage', 'not_indexed', 'launch_window'].includes(tier.cause ?? '') ? tier.cause :
        tier.context.includes('pool_not_in_index') ? 'pool_not_in_index' : tier.context.includes('suspect_pool') ? 'suspect_pool' : tier.cause ?? 'normal',
      own_fill_error_percent: price !== null && own_fill !== null ? Math.abs(price - own_fill) / own_fill * 100 : null,
      market_error_percent: price !== null && market !== null ? Math.abs(price - market) / market * 100 : null });
  }
  await recordModels(options.recordDir, options.planner === 'llm' ? results : llmRows);
  return { wallet, method, own_fill_truth_source: method === 'v1' ? 'coingecko_wallet_trade' : 'counter_leg', estimate_excludes: ['exact_trade', 'counter_leg', 'trades within ±2 seconds'], extraction_complete: extraction.complete, recorded_heldout: http.fixtureMode ? Math.min(buys.length, 30) : null,
    excluded_quote_rows: http.fixtureMode ? buys.slice(0, 30).filter(r => !EXCLUDED_MINTS.has(r.attributes.from_token_address)).length : 0, ...summarize(results), per_cause: causeTable(results), results,
    ...(model ? { model_system_prompt: method === 'v1' ? SYSTEM_PROMPT : V2_SYSTEM_PROMPT } : {}), ...(options.comparePlanners ? { planner_comparison: comparePlanners(fixedRows, llmRows),
      ...(options.planner !== 'llm' ? { llm_results: llmRows } : {}) } : {}) };
}
export function markdownTable(groups: Record<string, ReturnType<typeof summarize>>) {
  const pct = (n: number | null) => n === null ? '—' : n.toFixed(2);
  return ['| Group | n | Priced | Refused | Range only | Own fill n | Own p50% | Own p90% | Market n | Market p50% | Market p90% |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(groups).map(([group, s]) => `| ${group} | ${s.n} | ${s.priced} | ${s.refused} | ${s.range_only} | ${s.own_fill.n} | ${pct(s.own_fill.p50)} | ${pct(s.own_fill.p90)} | ${s.market.n} | ${pct(s.market.p50)} | ${pct(s.market.p90)} |`)].join('\n');
}
// Deliberately naive: the token hour close without unit or market checks.
export async function naiveCandle(http: DataClient, event: Event, beforeOnly = false): Promise<Tier> {
  const at = seconds(event.time), path = `/onchain/networks/solana/tokens/${encodeURIComponent(event.mint)}/ohlcv/hour`;
  const hourStart = Math.floor(at / 3600) * 3600;
  const params = { before_timestamp: beforeOnly ? hourStart : at + 21601, limit: 48, currency: 'usd', include_inactive_source: 'true' };
  let data: any;
  try { data = await http.cg(path, params); } catch (error) { if (!(error instanceof HttpError && error.status === 404)) throw error; }
  const candle = data?.data?.attributes?.ohlcv_list?.find((c: any[]) => beforeOnly
    ? Number(c[0]) === hourStart - 3600 && Number.isFinite(Number(c[4])) && Number(c[4]) > 0
    : c[0] <= at && at < c[0] + 3600);
  const evidence = responseEvidence(http, path, params);
  return { tier: candle ? 'candle_range' : 'could_not_determine', result_type: candle ? 'point' : 'refusal', price_usd: candle ? Number(candle[4]) : null,
    confidence: 0, context: [], evidence, evidence_urls: evidence.map(e => e.url), reason: 'Naive token hour candle close.',
    ...(candle ? {} : { cause: 'thin_evidence' as const }) };
}
export function baselineSummary(rows: any[]) {
  const base = summarize(rows), point = rows.filter(r => r.tier.result_type === 'point');
  const falsePrices = (field: string) => {
    const values = point.map(r => r[field]).filter((n: any) => typeof n === 'number' && Number.isFinite(n));
    const count = values.filter((n: number) => n > 20).length;
    return { evaluated: values.length, false_prices: count, false_price_rate: values.length ? count / values.length : null };
  };
  return { ...base, refusal_rate: rows.length ? base.refused / rows.length : null,
    market: { ...base.market, ...falsePrices('market_error_percent') }, own_fill: { ...base.own_fill, ...falsePrices('own_fill_error_percent') },
    coingecko_calls_per_row: rows.length ? rows.reduce((n, r) => n + r.coingecko_calls, 0) / rows.length : null };
}
export function baselineMarkdown(groups: Record<string, ReturnType<typeof baselineSummary>>) {
  const n = (v: number | null) => v === null ? '—' : v.toFixed(2), pct = (v: number | null) => v === null ? '—' : n(v * 100);
  return ['| Arm / cause | Rows | Priced | Range | Refusal % | Market n | Error p50/p90 % | False price % | Own fill n | Error p50/p90 % | False price % | CG/row |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(groups).map(([name, s]) => `| ${name} | ${s.n} | ${s.priced} | ${s.range_only} | ${pct(s.refusal_rate)} | ${s.market.n} | ${n(s.market.p50)} / ${n(s.market.p90)} | ${pct(s.market.false_price_rate)} | ${s.own_fill.n} | ${n(s.own_fill.p50)} / ${n(s.own_fill.p90)} | ${pct(s.own_fill.false_price_rate)} | ${n(s.coingecko_calls_per_row)} |`)].join('\n');
}
export async function evaluateBaseline(extraction: Extraction, http: DataClient, wallet: string, maxEvents = 30) {
  const [v1Http, v2Http] = comparisonClients(http);
  const v1 = await evaluate(extraction, v1Http, wallet, maxEvents, { method: 'v1' });
  const v2 = await evaluate(extraction, v2Http, wallet, maxEvents, { method: 'v2' });
  const arms: Record<string, any[]> = { naive: [], v1: [], v2: [] };
  const misses = new Set<string>(v2.results.flatMap(r => r.fixture_misses));
  const v1ById = new Map(v1.results.map(r => [r.event.id, r]));
  for (const truth of v2.results) {
    let naive: Tier, fixtureMisses: string[] = []; const before = http.calls;
    try { naive = await naiveCandle(http, truth.event); }
    catch (error) {
      if (!(error instanceof FixtureMiss)) throw error;
      misses.add(error.key); fixtureMisses = [error.key];
      naive = { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, confidence: 0,
        cause: 'evidence_unavailable', context: [], evidence: [], evidence_urls: [], reason: 'Naive candle fixture missing.' };
    }
    const candidates = { naive: { tier: naive, coingecko_calls: http.calls - before, fixture_misses: fixtureMisses }, v1: v1ById.get(truth.event.id)!, v2: truth };
    for (const [arm, row] of Object.entries(candidates)) {
      const price = row.tier.result_type === 'point' ? row.tier.price_usd : null;
      arms[arm].push({ ...row, event: truth.event, wallet, cause_class: truth.cause_class, market: truth.market, own_fill: truth.own_fill,
        own_fill_truth_source: 'counter_leg', own_fill_evidence: truth.own_fill_evidence, own_fill_truth_unavailable: truth.own_fill === null,
        market_evidence: truth.market_evidence, market_trade_count: truth.market_trade_count, market_truth_unavailable: truth.market === null,
        market_error_percent: price !== null && truth.market !== null ? Math.abs(price / truth.market - 1) * 100 : null,
        own_fill_error_percent: price !== null && truth.own_fill !== null ? Math.abs(price / truth.own_fill - 1) * 100 : null });
    }
  }
  return { wallet, arms, fixture_misses: [...misses] };
}
export async function main(args = process.argv.slice(2), deps: { model?: ModelClient } = {}) {
  const { values } = parseArgs({ args, options: { baseline: { type: 'string' }, method: { type: 'string' }, wallets: { type: 'string' }, wallet: { type: 'string' }, fixtures: { type: 'string' }, record: { type: 'string' },
    from: { type: 'string' }, to: { type: 'string' }, out: { type: 'string' }, 'max-events': { type: 'string' }, planner: { type: 'string' }, 'compare-planners': { type: 'boolean' } } });
  const wallets = (values.wallets ?? values.wallet ?? '').split(','), maxEvents = Number(values['max-events'] ?? 30);
  if (values.fixtures && values.record) throw new Error('Use either --fixtures or --record');
  if (values.baseline && values.baseline !== 'naive') throw new Error('Use --baseline naive');
  const planner = values.baseline ? { planner: 'fixed' as const } : await plannerOptions(values['compare-planners'] ? 'llm' : values.planner, values.fixtures, values.record, deps.model);
  if (values.planner && !['fixed', 'llm'].includes(values.planner)) throw new Error('Use --planner fixed or llm');
  for (const wallet of wallets) validateOptions({ wallet, from: values.from ?? '', to: values.to ?? '', maxEvents });
  const http = values.fixtures ? new FixtureClient(values.fixtures) : new HttpClient({ callCap: envNumber('COINGECKO_CALL_CAP', 400), recordDir: values.record });
  const byWallet: any[] = [];
  for (const wallet of wallets) {
    const extraction = await extractEvents(http, wallet, values.from!, values.to!);
    byWallet.push(values.baseline ? await evaluateBaseline(extraction, http, wallet, maxEvents) : await evaluate(extraction, http, wallet, maxEvents, { ...planner, method: methodVersion(values.method), planner: values.planner === 'llm' ? 'llm' : 'fixed', comparePlanners: values['compare-planners'] }));
  }
  if (values.baseline) {
    const arms = Object.fromEntries(['naive', 'v1', 'v2'].map(arm => {
      const rows = byWallet.flatMap(w => w.arms[arm]);
      return [arm, { ...baselineSummary(rows), per_cause: Object.fromEntries([...new Set<string>(rows.map(r => r.cause_class))].sort().map(cause =>
        [cause, baselineSummary(rows.filter(r => r.cause_class === cause))])), results: rows }];
    }));
    const report = { baseline: 'naive', from: values.from, to: values.to,
      coingecko_call_basis: 'Tool requests including response-cache hits; extraction and truth requests excluded',
      truth: 'All arms share v2 market truth and counter-leg own-fill truth; truth requests and extraction excluded from CG/row. False-price denominator: priced rows with the respective truth. Cause classes shared from v2.',
      arms, fixture_misses: [...new Set(byWallet.flatMap(w => w.fixture_misses))], wallets: byWallet.map(w => w.wallet) };
    const groups = Object.fromEntries(Object.entries(arms).flatMap(([arm, s]) => [[arm, s], ...Object.entries(s.per_cause).map(([cause, metrics]) => [`${arm} / ${cause}`, metrics])]));
    const table = baselineMarkdown(groups);
    if (values.out) {
      await mkdir(values.out, { recursive: true });
      await writeFile(join(values.out, 'eval.json'), redact(JSON.stringify(report, null, 2)) + '\n');
      await writeFile(join(values.out, 'eval.md'), table + '\n');
    }
    console.log(table); return report;
  }
  const rows = byWallet.flatMap(w => w.results);
  const report = { mode: 'held-out; counter-leg own-fill truth in v2; exact_trade and counter_leg excluded from estimate; errors for point prices only',
    from: values.from, to: values.to, recorded_heldout_rows: values.fixtures ? byWallet.reduce((n, w) => n + (w.recorded_heldout ?? 0), 0) : null,
    excluded_quote_rows: byWallet.reduce((n, w) => n + w.excluded_quote_rows, 0), overall: summarize(rows), per_cause: causeTable(rows), wallets: byWallet, coingecko_calls: http.calls,
    ...(values['compare-planners'] ? { planner_comparison: combineComparisons(byWallet.map(w => w.planner_comparison!)) } : {}) };
  const groups = { overall: report.overall, ...report.per_cause,
    ...Object.fromEntries(byWallet.flatMap(w => [[`wallet ${w.wallet.slice(0, 8)}`, summarize(w.results)],
      ...Object.entries(w.per_cause).map(([cause, s]) => [`${w.wallet.slice(0, 8)} / ${cause}`, s])])) };
  const table = markdownTable(groups) + (report.planner_comparison ? '\n\n' + comparisonMarkdown(report.planner_comparison) : '');
  const json = redact(JSON.stringify(report, null, 2));
  if (values.out) {
    await mkdir(values.out, { recursive: true });
    await writeFile(join(values.out, 'eval.json'), json + '\n');
    await writeFile(join(values.out, 'eval.md'), table + '\n');
  } else console.log(json);
  console.log(table);
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(redact(error instanceof Error ? error.message : 'Evaluation failed')); process.exitCode = 1; });
}
