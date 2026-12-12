import { FixtureMiss } from '../fixtures.ts';
import { responseEvidence } from '../http.ts';
import type { DataClient } from '../http.ts';
import type { Event, ListedCoin, RecordRow, Tier } from '../types.ts';
import { lookalikes } from '../causes.ts';
import { numberOrNull, seconds } from '../types.ts';
import { pools, trades_near } from './market.ts';
import { tradePrice } from '../events.ts';
import { address } from '../parse.ts';

export async function inactive_coin_lookup(http: DataClient, query: string) {
  const path = '/coins/list', params = { status: 'inactive', include_platform: 'true' };
  const coins = await http.cg(path, params, 86_400_000);
  if (!Array.isArray(coins)) throw new Error('Invalid inactive coin list');
  return { candidates: coins.filter(c => typeof c?.id === 'string' && c.id && typeof c.symbol === 'string' && address(c.platforms?.solana ?? '') &&
      (c.platforms.solana === query || c.symbol.toLowerCase() === query.toLowerCase())),
    evidence: responseEvidence(http, path, params) };
}
export async function resolve_ticker(http: DataClient, query: string, coins: ListedCoin[]) {
  const path = '/onchain/search/pools', params = { network: 'solana', query };
  const data = await http.cg(path, params);
  if (!Array.isArray(data?.data)) throw new Error('Invalid pool search');
  const candidates = new Map<string, any>();
  const add = (mint: string, symbol: string, pool?: string, reserve: number | null = null, volume: number | null = null, created?: string) => {
    if (!address(mint)) return;
    const listed = coins.some(c => c.platforms.solana === mint);
    const matches = listed ? [] : lookalikes(mint, symbol, coins);
    const previous = candidates.get(mint);
    const openings = [previous?.first_pool_created_at, created].filter(t => typeof t === 'string' && Number.isFinite(Date.parse(t)));
    candidates.set(mint, { mint, symbol, listed,
      lookalike: matches.length > 0, lookalike_of: matches.map(c => ({ id: c.id, mint: c.platforms.solana })),
      reserve_usd: previous?.pools?.includes(pool) ? previous.reserve_usd : reserve === null ? previous?.reserve_usd ?? null : (previous?.reserve_usd ?? 0) + reserve,
      volume_24h_usd: previous?.pools?.includes(pool) ? previous.volume_24h_usd : volume === null ? previous?.volume_24h_usd ?? null : (previous?.volume_24h_usd ?? 0) + volume,
      first_pool_created_at: openings.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null,
      match_result: null,
      pools: [...new Set([...(previous?.pools ?? []), ...(pool ? [pool] : [])])] });
  };
  for (const coin of coins) if (coin.platforms.solana && coin.symbol.toLowerCase() === query.toLowerCase()) add(coin.platforms.solana, coin.symbol);
  for (const row of data.data) {
    for (const side of ['base', 'quote']) {
      const id = row.relationships?.[`${side}_token`]?.data?.id, token = (data.included ?? []).find((r: any) => r.id === id);
      if (typeof id !== 'string' || !id.startsWith('solana_')) continue;
      const symbol = token?.attributes?.symbol ?? row.attributes?.name?.split(' / ')[side === 'base' ? 0 : 1] ?? '';
      // Pool search may match either leg; keep only the queried symbol/address.
      if (symbol.toLowerCase() === query.toLowerCase() || id.slice(7) === query) add(id.slice(7), symbol, row.attributes?.address ?? row.id?.replace(/^solana_/, ''), numberOrNull(row.attributes?.reserve_in_usd), numberOrNull(row.attributes?.volume_usd?.h24), row.attributes?.pool_created_at);
    }
  }
  const all = [...candidates.values()], acceptable = acceptableCandidates(all);
  return { query, candidates: all, acceptable_candidates: acceptable, mint: acceptable[0]?.mint ?? null, ambiguous: acceptable.length !== 1, evidence: responseEvidence(http, path, params) };
}
export function acceptableCandidates(candidates: any[]) {
  const unique = [...new Map(candidates.map(c => [c.mint, c])).values()];
  const matched = unique.filter(c => c.match_result?.status === 'matched' && c.match_result.trades?.length);
  if (matched.length) return matched.length === 1 ? matched : [];
  if (unique.length === 1) return unique[0].match_result?.reason === 'created_after_row' ? [] : unique;
  const listed = unique.filter(c => c.listed);
  if (listed.length !== 1 || listed[0].match_result?.reason === 'created_after_row') return [];
  const reserve = numberOrNull(listed[0].reserve_usd);
  return reserve !== null && reserve > 0 && unique.filter(c => c.mint !== listed[0].mint).every(c =>
    numberOrNull(c.reserve_usd) !== null && c.reserve_usd >= 0 && reserve >= 10 * c.reserve_usd) ? listed : [];
}
export async function match_row(http: DataClient, candidates: Array<{ mint: string; first_pool_created_at?: string | null }>, time: string, amount: string | number) {
  const at = seconds(time), target = Math.abs(Number(amount));
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 5 || candidates.some(c => !address(c.mint)) ||
    new Set(candidates.map(c => c.mint)).size !== candidates.length || !(target > 0) || !Number.isFinite(target)) throw new Error('Invalid row match input');
  const results: any[] = [], evidence = [];
  for (const candidate of candidates) {
    const mint = candidate.mint;
    if (Date.parse(candidate.first_pool_created_at ?? '') / 1000 > at) {
      results.push({ mint, status: 'skipped', reason: 'created_after_row', trades: [], evidence: [] }); continue;
    }
    let nearby;
    try { nearby = await trades_near(http, mint, time, undefined, 120, 0, undefined, 2); }
    catch (error) {
      results.push({ mint, status: 'skipped', reason: 'evidence_unavailable', trades: [], evidence: [],
        ...(error instanceof FixtureMiss ? { fixture_miss: error.key } : {}) }); continue;
    }
    const trades = nearby.raw_rows.flatMap((row: RecordRow) => {
      const a = row.attributes, leg = a.from_token_address === mint ? 'from' : a.to_token_address === mint ? 'to' : null;
      const quantity = leg ? numberOrNull(a[`${leg}_token_amount`]) : null;
      if (!quantity || quantity <= 0 || !a.tx_hash || Math.abs(quantity / target - 1) > 0.001 + 1e-12) return [];
      return [{ tx_hash: a.tx_hash, time: a.block_timestamp, amount: quantity, side: leg === 'from' ? 'sell' : 'buy',
        price_usd: tradePrice(row, mint)?.price ?? null, offset_seconds: seconds(a.block_timestamp) - at }];
    });
    evidence.push(...nearby.evidence);
    results.push({ mint, status: trades.length ? 'matched' : 'no_match', trades, sampled: nearby.sampled, evidence: nearby.evidence });
  }
  return { time, amount: target, half_width_seconds: 120, candidates: results, evidence };
}
// ±3% for point evidence; a candle range must actually contain the quote. Refusal is never inconsistent.
export function quoteVerdict(price: number, tier: Tier, source?: any) {
  if (!(price > 0) || !Number.isFinite(price)) throw new Error('Invalid quote price');
  const reference = tier.price_usd ?? tier.mid_usd ?? null, ratio = reference && reference > 0 ? price / reference : null;
  const consistent = tier.result_type === 'point' ? ratio !== null && Math.abs(ratio - 1) <= 0.03 + 1e-12 :
    tier.result_type === 'range' ? price >= tier.band![0] && price <= tier.band![1] : null;
  const multiplier = tier.details?.multiplier, perUI = reference ?? tier.details?.anchor?.price_usd ?? null;
  const unitRatio = perUI && perUI > 0 ? price / perUI : null;
  const scaled = multiplier && multiplier !== 1 && unitRatio !== null && Math.abs(unitRatio - 1) > 0.05 + 1e-12 &&
    [multiplier, 1 / multiplier].some(m => Math.abs(unitRatio / m - 1) <= 0.05 + 1e-12) ?
    { kind: 'scaled_unit', multiplier, per_ui_price_usd: perUI, ratio: unitRatio } : null;
  const quote_source = scaled ?? source ?? null;
  const verdict = consistent === null ? 'could_not_determine' : consistent ? 'consistent' : 'inconsistent';
  return { verdict, quoted_price_usd: price, ratio, quote_source,
    explanation: verdict === 'inconsistent' ? quote_source?.kind ?? null : null, tier };
}
async function quoteSource(http: DataClient, event: Event, price: number, tier: Tier, profile: () => Promise<any>, candles: () => Promise<any>, normalize?: (rows: RecordRow[]) => Promise<any>) {
  const initial = quoteVerdict(price, tier);
  if (initial.quote_source) return initial;
  const p = await profile(), full = p.pool_list_complete ? { pools: p.pools, evidence: p.evidence } : await pools(http, event.mint, 'v2', true);
  const close = (other: number) => other > 0 && Math.abs(price / other - 1) <= 0.03 + 1e-12;
  const match = full.pools.find((pool: any) => close(pool.price_usd));
  if (match) return quoteVerdict(price, tier, { kind: 'pool_price', pool_address: match.address, name: match.name,
    reserve_usd: match.reserve_usd, volume_24h_usd: match.volume_24h_usd,
    idle_high_reserve: match.reserve_usd >= 10_000 && match.volume_24h_usd !== null && match.volume_24h_usd < 100,
    price_usd: match.price_usd, price_time: match.fetched_at, time_gap_seconds: match.fetched_at ? Math.abs(seconds(match.fetched_at) - seconds(event.time)) : null,
    description: 'This is the pool current reported price at fetch time, not its historical event price.', evidence: full.evidence });
  const openings = full.pools.map((pool: any) => Date.parse(pool.created_at ?? '') / 1000).filter(Number.isFinite);
  if (openings.length) {
    const start = Math.min(...openings), launch = await trades_near(http, event.mint, new Date((start + 450) * 1000).toISOString(), undefined, 450, 0, normalize);
    const values = launch.raw_rows.filter((r: any) => seconds(r.attributes.block_timestamp) < start + 900)
      .map((r: any) => tradePrice(r, event.mint)?.price).filter((n: any) => n > 0);
    if (values.length && price >= Math.min(...values) && price <= Math.max(...values)) return quoteVerdict(price, tier,
      { kind: 'launch_window', low: Math.min(...values), high: Math.max(...values), start_time: start, trade_count: values.length, sampled: launch.sampled, evidence: launch.evidence });
  }
  const candle = await candles(), stale = (candle.closes ?? []).find((c: any) => seconds(event.time) - c.closed_at >= 86400 && close(c.price_usd));
  return quoteVerdict(price, tier, stale ? { kind: 'stale', ...stale, age_seconds: seconds(event.time) - stale.closed_at, evidence: candle.evidence } : null);
}

// An optional source lookup must not erase a verified price or turn a refusal into inconsistency.
export async function checkQuote(http: DataClient, event: Event, price: number, tier: Tier, profile: () => Promise<any>, candles: () => Promise<any>, normalize?: (rows: RecordRow[]) => Promise<any>) {
  const initial = quoteVerdict(price, tier);
  try { return await quoteSource(http, event, price, tier, profile, candles, normalize); }
  catch (error) {
    return error instanceof FixtureMiss ? { ...initial, source_fixture_misses: [error.key] } :
      { ...initial, source_unavailable: true };
  }
}
