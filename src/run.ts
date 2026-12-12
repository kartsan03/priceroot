import { methodVersion } from './method.ts';
import type { Method } from './method.ts';
import { extractEvents, tradePrice } from './events.ts';
import type { Extraction } from './events.ts';
import { CallCapError, HttpClient } from './http.ts';
import type { DataClient } from './http.ts';
import { FixtureMiss } from './fixtures.ts';
import { ModelReplayError, OpenAIModel, recordModels } from './llm.ts';
import type { PlannerOptions } from './llm.ts';
import { investigate, SYSTEM_PROMPT, V2_SYSTEM_PROMPT } from './loop.ts';
import { exactTrade, resolveTier } from './tiers.ts';
import { createDataTools } from './tools/index.ts';
import type { Event, Investigation, Progress, Tier, Trace } from './types.ts';

export type RunOptions = { wallet: string; from: string; to: string; maxEvents?: number; method?: Method };
export type RunSummary = {
  wallet: string; from: string; to: string; extraction_complete: boolean; discovered: number;
  investigated: number; coingecko_calls: number; warnings: string[];
  remaining: Array<{ event: Event; reason: string }>;
  model_system_prompt?: string; method?: Method;
};
export type RunResult = { rows: Investigation[]; summary: RunSummary };
// Sizing only: observable market evidence can exist even when a price check fails.
export function indicativeUsd(row: Pick<Investigation, 'event' | 'tier' | 'trace'>): number | null {
  const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
  const price = [row.tier.result_type === 'point' ? row.tier.price_usd : null,
    ...row.trace.filter(t => t.tool === 'trades_near').map(t => t.result.median_usd / (t.result.price_unit === 'UI' ? 1 : row.trace.find(t => t.tool === 'scaled_amount_check')?.result.multiplier ?? 1)),
    ...row.trace.filter(t => t.tool === 'price_at').map(t => t.result.mid_usd === null ? null : t.result.mid_usd / (t.result.price_unit === 'UI' ? 1 : row.trace.find(t => t.tool === 'scaled_amount_check')?.result.multiplier ?? 1))].find(positive);
  const value = Number(row.event.amount) * (price ?? NaN);
  return Number.isFinite(value) ? value : null;
}
export function validateOptions(options: RunOptions) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(options.wallet)) throw new Error('Enter a Solana base58 wallet address (32–44 characters)');
  for (const date of [options.from, options.to]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new Error('Use valid UTC dates: YYYY-MM-DD');
  }
  if (options.from >= options.to) throw new Error('--from must precede --to (exclusive)');
  if (!Number.isInteger(options.maxEvents ?? 50) || (options.maxEvents ?? 50) < 1 || (options.maxEvents ?? 50) > 500) throw new Error('max-events must be an integer from 1 to 500');
}
export async function run(options: RunOptions, deps: { http?: DataClient; extraction?: Extraction; progress?: Progress } & PlannerOptions = {}): Promise<RunResult> {
  validateOptions(options);
  const method = methodVersion(options.method);
  const model = deps.planner === 'llm' ? deps.model ?? new OpenAIModel() : undefined;
  const progress = deps.progress ?? (() => {}), http = deps.http ?? new HttpClient();
  const extraction = deps.extraction ?? await extractEvents(http, options.wallet, options.from, options.to, progress);
  const estimates = new Map<string, number>();
  for (const t of extraction.trades) for (const mint of [t.attributes.from_token_address, t.attributes.to_token_address]) {
    const p = tradePrice(t, mint);
    if (p) estimates.set(mint, Math.max(estimates.get(mint) || 0, p.price));
  }
  const stake = (e: Event) => Number(e.amount) * (exactTrade(e, extraction.trades)?.price_usd ?? estimates.get(e.mint) ?? 0);
  const ordered = [...extraction.events].sort((a, b) => stake(b) - stake(a) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  const selected = ordered.slice(0, options.maxEvents ?? 50);
  const remaining = ordered.slice(selected.length).map(event => ({ event, reason: 'max-events limit; price not investigated' }));
  const rows: Investigation[] = [], warnings = [...extraction.warnings];
  if (ordered.some(e => !estimates.has(e.mint))) warnings.push('Some stakes are unknown. Selection uses observed wallet prices where available.');
  for (let i = 0; i < selected.length; i++) {
    const event = selected[i], trace: Trace[] = [], callsBefore = http.calls;
    const tools = createDataTools(http, options.wallet, event, extraction, trace, undefined, 0, method);
    let tier: Tier, narration: string | undefined, modelResult: Investigation['model'];
    const knownClassification = model ? await tools.tx_details(event.tx_hash) : undefined;
    try {
      if (model) {
        const result = await investigate(event, extraction.trades, tools, trace, model, { event_id: `run:${options.wallet}:${event.id}`, classification: knownClassification });
        tier = result.tier; narration = result.memo; modelResult = result.model;
      } else tier = await resolveTier(event, extraction.trades, tools);
    }
    catch (error) {
      if (error instanceof FixtureMiss || error instanceof ModelReplayError) throw error;
      if (error instanceof CallCapError) {
        remaining.push(...selected.slice(i).map(event => ({ event, reason: 'CoinGecko call cap; price not investigated' }))); break;
      }
      const evidence = trace.flatMap(t => t.result.evidence ?? []);
      tier = { tier: 'could_not_determine', result_type: 'refusal', price_usd: null, confidence: 0,
        cause: 'evidence_unavailable', context: [], evidence, evidence_urls: evidence.map(e => e.url),
        reason: 'Could not determine: evidence_unavailable (market evidence request failed).' };
    }
    const classification = await tools.tx_details(event.tx_hash);
    tier.evidence.push(...classification.evidence);
    tier.evidence_urls = [...new Set([...tier.evidence_urls, ...classification.source_urls])];
    const decision = { category: classification.category, price_usd: tier.price_usd, tier_used: tier.tier,
      confidence: tier.confidence, escalate: tier.result_type !== 'point' || classification.category === 'unknown',
      reason: narration ?? tier.reason, evidence_urls: [...new Set([...tier.evidence_urls, ...classification.source_urls])] };
    const row = { event, tier, decision, classification, trace, ...(method === 'v2' ? { wallet: options.wallet } : {}), coingecko_calls: http.calls - callsBefore,
      ...(modelResult ? { model: modelResult, memo: narration } : {}) };
    rows.push({ ...row, indicative_usd: indicativeUsd(row) });
    progress({ type: 'tier', event, tier: tier.tier, result_type: tier.result_type, price_usd: tier.price_usd, confidence: tier.confidence });
    progress({ type: 'decision', event, decision });
  }
  rows.sort((a, b) => Number(b.event.amount) * (b.tier.price_usd ?? 0) - Number(a.event.amount) * (a.tier.price_usd ?? 0) || a.event.id.localeCompare(b.event.id));
  await recordModels(deps.recordDir, rows);
  return { rows, summary: { wallet: options.wallet, from: options.from, to: options.to, extraction_complete: extraction.complete,
    method, discovered: extraction.events.length, investigated: rows.length, coingecko_calls: http.calls,
    warnings: [...new Set(warnings)], remaining, ...(model ? { model_system_prompt: method === 'v1' ? SYSTEM_PROMPT : V2_SYSTEM_PROMPT } : {}) } };
}
