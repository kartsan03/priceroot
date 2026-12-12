import { exactTrade, nearestConfidence } from './tiers.ts';
import { tradePrice } from './events.ts';
import { finalCause, filterSuspect, launchAge, missingPools, preCoverage } from './causes.ts';
import type { DataTools } from './tools/index.ts';
import { TRADE_WINDOWS } from './tools/market.ts';
import { solscan } from './types.ts';
import type { Cause, Event, Evidence, RecordRow, Tier } from './types.ts';

export async function resolveTierV2(event: Event, trades: RecordRow[], tools: DataTools, options: { skipExact?: boolean; skipCounter?: boolean; beforeOnly?: boolean } = {}): Promise<Tier> {
  const evidence: Evidence[] = event.source_url && event.source_fetched_at ? [{ url: event.source_url, fetched_at: event.source_fetched_at }] : [];
  const context: Cause[] = [];
  const scale = !event.tx_hash && preCoverage(event) ? { status: 'ok', multiplier: 1, evidence: [] } : await tools.scaled_amount_check();
  evidence.push(...(scale.evidence ?? []));
  if (scale.status === 'ok' && scale.multiplier !== 1) context.push('scaled_amount');
  const multiplier = scale.multiplier ?? 1, poolUnits = new Map<string, any>();
  let anchor: any = null;
  const rememberUnits = (value: any) => {
    for (const unit of value.pool_units ?? []) poolUnits.set(unit.pool, unit);
    if (value.unit_unresolved?.length) context.push('unit_unresolved');
    if (value.anchor) anchor = value.anchor;
    evidence.push(...(value.evidence ?? []));
  };
  const finish = (tier: Partial<Tier> & Pick<Tier, 'tier' | 'price_usd' | 'reason' | 'result_type'>): Tier => {
    const sources = [...new Map([...evidence, ...(tier.evidence ?? [])].map(e => [e.url + e.fetched_at, e])).values()];
    const result: Tier = { confidence: 0, ...tier, context: [...new Set([...context, ...(tier.context ?? [])])].filter(c => c !== tier.cause), evidence: sources,
      evidence_urls: [...new Set([...(event.tx_hash ? [solscan(event.tx_hash)] : []), ...sources.map(e => e.url), ...(tier.evidence_urls ?? [])])] };
    if (multiplier !== 1) {
      result.details = { ...result.details, multiplier, price_unit: 'UI', pool_units: [...poolUnits.values()], anchor };
      if (result.result_type !== 'refusal' && result.tier !== 'counter_leg') result.reason += ` Scaled_amount multiplier ${multiplier}; price per UI unit. ` +
        [...poolUnits.values()].map(u => `${u.pool}: ${u.unit === 'raw' ? 'per raw unit, divided by multiplier' : u.unit === 'UI' ? 'per UI unit, kept' : u.unit === 'indistinct' ? 'units within 3% at this multiplier, divided by multiplier' : 'unit_unresolved, dropped'}`).join('; ') + '.';
    }
    return result;
  };
  const refuse = (cause: Cause, reason: string, extra: Partial<Tier> = {}) => finish({ tier: 'could_not_determine', result_type: 'refusal', price_usd: null,
    cause, context: [...new Set(context.filter(c => c !== cause))], reason: `Could not determine: ${cause} (${reason}).`, ...extra });
  if (scale.status !== 'ok') return refuse('evidence_unavailable', 'scaled amount could not be verified');
  // Own fills remain usable before onchain coverage and during launch windows.
  let walletRows = trades.filter(r => r.attributes.tx_hash === event.tx_hash && tradePrice(r, event.mint));
  if (multiplier !== 1 && walletRows.length) {
    const normalized = tools.normalize_prices ? await tools.normalize_prices(walletRows) : { rows: [] };
    walletRows = normalized.rows; rememberUnits(normalized);
  }
  const exact = options.skipExact ? null : exactTrade(event, walletRows);
  let counter: Tier | null = null;
  if (!exact && !options.skipCounter) counter = await tools.counter_leg();
  if (counter) return finish(counter);
  if (exact) {
    const near = await tools.trades_near(event.mint, event.time, 60);
    rememberUnits(near);
    const suspect = filterSuspect([...near.raw_rows, ...walletRows], event.mint);
    if (suspect.dropped.length) context.push('suspect_pool');
    const safe = exactTrade(event, walletRows.filter(r => !suspect.dropped.includes(r.attributes.pool_address)));
    if (safe) {
      if (!preCoverage(event)) {
        const p = await tools.token_profile(event.mint); evidence.push(...p.evidence);
        if (p.status === 'indexed') {
          if (!p.pool_list_complete) context.push('pool_list_incomplete');
          else if (missingPools(p.pools, walletRows).length) context.push('pool_not_in_index');
          if (launchAge(event, p.pools) !== null) context.unshift('launch_window');
        }
      }
      return finish({ ...safe, context: [...new Set(context)] });
    }
    if (!options.skipCounter) counter = await tools.counter_leg();
    if (counter) return finish(counter);
  }
  if (preCoverage(event)) return refuse('pre_coverage', 'event predates 2026-05-01 UTC coverage');
  const profile = await tools.token_profile(event.mint);
  evidence.push(...profile.evidence);
  // Info 404 supplies no candle history. The absolute coverage rule above still takes precedence.
  if (profile.status === 'not_indexed') return refuse('not_indexed', `token info returned HTTP 404${profile.lookalike_of.length ? '; same symbol as listed Solana coin(s): ' + profile.lookalike_of.map((c: any) => c.id).join(', ') + ', with different mints' : ''}`, { lookalike_of: profile.lookalike_of });
  if (!profile.pool_list_complete) context.push('pool_list_incomplete');
  const candle = options.beforeOnly ? { evidence: [], candle_times: [], mid_usd: null } : await tools.price_at(event.mint, event.time);
  evidence.push(...candle.evidence);
  if (preCoverage(event, candle.candle_times)) return refuse('pre_coverage', 'event predates the earliest observed candle',
    { details: { earliest_observed_candle: Math.min(...candle.candle_times), coverage_is_sampled: true } });
  const age = launchAge(event, profile.pools);
  const eventPools = event.kind === 'swap' && event.counterparty ? [{ id: event.id, attributes: { pool_address: event.counterparty } }] : [];
  if (profile.pool_list_complete && missingPools(profile.pools, [...walletRows, ...eventPools]).length) context.push('pool_not_in_index');
  if (age !== null) context.unshift('launch_window');
  if (age !== null) return refuse('launch_window', `event occurred ${age} s after the earliest indexed pool opened; own fill required`,
    { details: { launch_age_seconds: age } });
  const dropped = new Set<string>();
  const checks: any[] = [];
  let observed = 0;
  for (const half of TRADE_WINDOWS) {
    const nearby = options.beforeOnly ? await tools.trades_near(event.mint, event.time, half, true) : await tools.trades_near(event.mint, event.time, half);
    rememberUnits(nearby);
    observed = Math.max(observed, nearby.observed_count);
    if (profile.pool_list_complete && missingPools(profile.pools, nearby.raw_rows).length) context.push('pool_not_in_index');
    nearby.dropped_pools.forEach((p: string) => dropped.add(p));
    const suspect = filterSuspect([...nearby.raw_rows, ...walletRows], event.mint);
    suspect.dropped.forEach(p => dropped.add(p));
    if (dropped.size) context.push('suspect_pool');
    checks.push({ half_width_seconds: half, failed_checks: nearby.failed_checks, count: nearby.count });
    // Re-check after including the wallet's pool evidence. Never reintroduce a dropped pool.
    if ((multiplier === 1 || nearby.price_unit === 'UI') && nearby.accepted && nearby.nearest.every((r: RecordRow) => !dropped.has(r.attributes.pool_address))) {
      const price = nearby.median_usd;
      return finish({ tier: 'nearest_trades', result_type: 'point', price_usd: price,
        confidence: nearestConfidence(nearby.count, nearby.max_offset_seconds, half, nearby.spread),
        reason: `Priced at $${price}: median of ${nearby.count} trades within ${nearby.max_offset_seconds} s (pools ${nearby.pools.join(', ') || 'unspecified'}, CoinGecko trades/range), own transaction excluded.`,
        details: { count: nearby.count, max_offset_seconds: nearby.max_offset_seconds, spread: nearby.spread, half_width_seconds: half,
          pools: nearby.pools, dropped_pools: [...dropped], sampled: nearby.sampled, checks } });
    }
  }
  if (multiplier === 1 && candle.mid_usd !== null && !dropped.size) return finish({ tier: 'candle_range', result_type: 'range', price_usd: null,
    band: [candle.low, candle.high], mid_usd: candle.mid_usd, confidence: 0,
    reason: `Range $${candle.low}–$${candle.high} (mid $${candle.mid_usd}): ${candle.interval} candle containing the event at ${candle.candle_time}; no point price accepted.`,
    details: { interval: candle.interval, candle_time: candle.candle_time, checks, pool_provenance: candle.pool_provenance } });
  if (multiplier !== 1) return refuse('scaled_unit_ambiguous', 'no accepted trades from pools with resolved units; token candles mix units', { details: { checks } });
  const cause = profile.pool_list_complete ? finalCause(profile.pools, observed, candle.mid_usd !== null) : 'thin_evidence';
  return refuse(cause, cause === 'no_market' ? 'no pools, trades in ±1800 s, or candle covering the event; zero is a flagged suggestion only' :
    `${checks.map(c => `±${c.half_width_seconds}s: ${c.failed_checks.join(', ') || 'suspect pool excluded'}`).join('; ')}${dropped.size ? '; candle sources cannot be separated from suspect pools' : ''}`,
    { ...(cause === 'no_market' ? { suggested_price_usd: 0 } : {}), details: { checks, dropped_pools: [...dropped], stale: candle.stale, latest_observed_candle: candle.latest_observed_candle } });
}

