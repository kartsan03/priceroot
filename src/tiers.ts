import { resolveTierV2 } from './tiers_v2.ts';
import type { Method } from './method.ts';
import { tradePrice } from './events.ts';
import { finalCause, filterSuspect, launchAge, missingPools, preCoverage } from './causes.ts';
import type { DataTools } from './tools/index.ts';
import { TRADE_WINDOWS } from './tools/market.ts';
import { solscan } from './types.ts';
import type { Cause, Event, Evidence, RecordRow, Tier } from './types.ts';

export function exactTrade(event: Event, trades: RecordRow[]): Tier | null {
  const matches = trades.filter(t => t.attributes.tx_hash === event.tx_hash)
    .map(row => ({ row, quote: tradePrice(row, event.mint) })).filter(x => x.quote !== null);
  if (!matches.length) return null;
  const amount = matches.reduce((n, m) => n + m.quote!.amount, 0);
  const price = matches.reduce((n, m) => n + m.quote!.price * m.quote!.amount, 0) / amount;
  if (!(price > 0) || !Number.isFinite(price)) return null;
  const evidence = matches.filter(m => m.row.source_url && m.row.source_fetched_at)
    .map(m => ({ url: m.row.source_url!, fetched_at: m.row.source_fetched_at! }));
  return { tier: 'exact_trade', result_type: 'point', price_usd: price, confidence: 0.98, context: [], evidence,
    reason: `Priced at $${price}: CoinGecko wallet trade with the same transaction hash and mint.`,
    evidence_urls: [...new Set([solscan(event.tx_hash), ...matches.map(m => m.row.source_url).filter((u): u is string => !!u)])] };
}
// Confidence = 0.5 + 0.2*(count/5) + 0.2*(1-distance/halfWidth) + 0.1*(1-(spread-1)/0.5).
// It ranges from 0.62 to 1 for accepted evidence; it measures evidence strength, not a calibrated probability.
export function nearestConfidence(count: number, distance: number, half: number, spread: number) {
  return Math.min(1, Math.max(0, 0.5 + 0.2 * (count / 5) + 0.2 * (1 - distance / half) + 0.1 * (1 - (spread - 1) / 0.5)));
}
async function resolveTierV1(event: Event, trades: RecordRow[], tools: DataTools, options: { skipExact?: boolean } = {}): Promise<Tier> {
  const evidence: Evidence[] = event.source_url && event.source_fetched_at ? [{ url: event.source_url, fetched_at: event.source_fetched_at }] : [];
  const context: Cause[] = [];
  const finish = (tier: Partial<Tier> & Pick<Tier, 'tier' | 'price_usd' | 'reason' | 'result_type'>): Tier => {
    const sources = [...new Map([...evidence, ...(tier.evidence ?? [])].map(e => [e.url + e.fetched_at, e])).values()];
    return { confidence: 0, context: [...new Set(context)], ...tier, evidence: sources,
      evidence_urls: [...new Set([solscan(event.tx_hash), ...sources.map(e => e.url), ...(tier.evidence_urls ?? [])])] };
  };
  const refuse = (cause: Cause, reason: string, extra: Partial<Tier> = {}) => finish({ tier: 'could_not_determine', result_type: 'refusal', price_usd: null,
    cause, context: [...new Set(context.filter(c => c !== cause))], reason: `Could not determine: ${cause} (${reason}).`, ...extra });
  if (preCoverage(event)) return refuse('pre_coverage', 'event predates 2026-05-01 UTC coverage');
  const profile = await tools.token_profile(event.mint);
  evidence.push(...profile.evidence);
  // Info 404 supplies no candle history. The absolute coverage rule above still takes precedence.
  if (profile.status === 'not_indexed') return refuse('not_indexed', `token info returned HTTP 404${profile.lookalike_of.length ? '; same symbol as listed Solana coin(s): ' + profile.lookalike_of.map((c: any) => c.id).join(', ') + ', with different mints' : ''}`, { lookalike_of: profile.lookalike_of });
  const candle = await tools.price_at(event.mint, event.time);
  evidence.push(...candle.evidence);
  if (preCoverage(event, candle.candle_times)) return refuse('pre_coverage', 'event predates the earliest observed candle',
    { details: { earliest_observed_candle: Math.min(...candle.candle_times), coverage_is_sampled: true } });
  const age = launchAge(event, profile.pools);
  const walletRows = trades.filter(r => r.attributes.tx_hash === event.tx_hash && tradePrice(r, event.mint));
  const eventPools = event.kind === 'swap' && event.counterparty ? [{ id: event.id, attributes: { pool_address: event.counterparty } }] : [];
  if (missingPools(profile.pools, [...walletRows, ...eventPools]).length) context.push('pool_not_in_index');
  const exact = options.skipExact ? null : exactTrade(event, walletRows);
  if (age !== null) context.unshift('launch_window');
  if (age !== null && !exact) return refuse('launch_window', `event occurred ${age} s after the earliest indexed pool opened; exact trade required`,
    { details: { launch_age_seconds: age } });
  const dropped = new Set<string>();
  const checks: any[] = [];
  let observed = 0;
  for (const half of TRADE_WINDOWS) {
    const nearby = await tools.trades_near(event.mint, event.time, half);
    evidence.push(...nearby.evidence);
    observed = Math.max(observed, nearby.observed_count);
    if (missingPools(profile.pools, nearby.raw_rows).length) context.push('pool_not_in_index');
    nearby.dropped_pools.forEach((p: string) => dropped.add(p));
    const suspect = filterSuspect([...nearby.raw_rows, ...walletRows], event.mint);
    suspect.dropped.forEach(p => dropped.add(p));
    if (dropped.size) context.push('suspect_pool');
    if (exact) {
      const eligible = walletRows.filter(r => !dropped.has(r.attributes.pool_address));
      const safe = exactTrade(event, eligible);
      if (safe) return finish({ ...safe, context: [...new Set(context)] });
      if (age !== null) return refuse('launch_window', 'exact trade belongs to a suspect pool; no alternate tier allowed');
    }
    checks.push({ half_width_seconds: half, failed_checks: nearby.failed_checks, count: nearby.count });
    // Re-check after including the wallet's pool evidence. Never reintroduce a dropped pool.
    if (nearby.accepted && nearby.nearest.every((r: RecordRow) => !dropped.has(r.attributes.pool_address))) {
      const price = nearby.median_usd;
      return finish({ tier: 'nearest_trades', result_type: 'point', price_usd: price,
        confidence: nearestConfidence(nearby.count, nearby.max_offset_seconds, half, nearby.spread),
        reason: `Priced at $${price}: median of ${nearby.count} trades within ${nearby.max_offset_seconds} s (pools ${nearby.pools.join(', ') || 'unspecified'}, CoinGecko trades/range), own transaction excluded.`,
        details: { count: nearby.count, max_offset_seconds: nearby.max_offset_seconds, spread: nearby.spread, half_width_seconds: half,
          pools: nearby.pools, dropped_pools: [...dropped], sampled: nearby.sampled, checks } });
    }
  }
  if (candle.mid_usd !== null && !dropped.size) return finish({ tier: 'candle_range', result_type: 'range', price_usd: null,
    band: [candle.low, candle.high], mid_usd: candle.mid_usd, confidence: 0,
    reason: `Range $${candle.low}–$${candle.high} (mid $${candle.mid_usd}): ${candle.interval} candle containing the event at ${candle.candle_time}; no point price accepted.`,
    details: { interval: candle.interval, candle_time: candle.candle_time, checks, pool_provenance: candle.pool_provenance } });
  const cause = finalCause(profile.pools, observed, candle.mid_usd !== null);
  return refuse(cause, cause === 'no_market' ? 'no pools, trades in ±1800 s, or candle covering the event; zero is a flagged suggestion only' :
    `${checks.map(c => `±${c.half_width_seconds}s: ${c.failed_checks.join(', ') || 'suspect pool excluded'}`).join('; ')}${dropped.size ? '; candle sources cannot be separated from suspect pools' : ''}`,
    { ...(cause === 'no_market' ? { suggested_price_usd: 0 } : {}), details: { checks, dropped_pools: [...dropped] } });
}

export async function resolveTier(event: Event, trades: RecordRow[], tools: DataTools,
  options: { skipExact?: boolean; skipCounter?: boolean; method?: Method } = {}): Promise<Tier> {
  return (options.method ?? tools.method ?? 'v2') === 'v1' ? resolveTierV1(event, trades, tools, options) : resolveTierV2(event, trades, tools, options);
}
